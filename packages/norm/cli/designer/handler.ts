/**
 * @fileoverview The designer's request handler: the Host, token and
 * Origin checks, the page and kit files, and the JSON API over the one
 * design file given at launch.
 * @module
 */
import {
  checkDesign,
  type Design,
  type DesignIssue,
  generateModels,
  parseDesign,
} from '../../design/mod.ts';
import { basename } from '@tundralibs/compat/path';
import { designerCatalogue } from './catalogue.ts';
import { CLIENT_FILES } from './clientFiles.ts';
import { readDesignFile, writeDesignFile } from './designFile.ts';
import type { LoadedUiKitFile } from './uiKit.ts';

/** The largest request body the API reads. */
export const MAX_BODY_BYTES = 5 * 1024 * 1024;

/** The design a missing or empty file opens as. */
export const EMPTY_DESIGN: Design = { format: 1, name: 'App', entities: [] };

/** The header the page sends its token in. */
export const TOKEN_HEADER = 'x-norm-design-token';

/** The page's Content-Security-Policy. */
export const PAGE_CSP =
  "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; " +
  "form-action 'self'";

/** What the handler serves from. */
export type DesignerHandlerOptions = {
  /** The design file: the only file read or written. */
  readonly path: string;
  /** The per-launch token every API request carries. */
  readonly token: string;
  /** The bound port, read per request (known once the server listens). */
  readonly port: () => number;
  /** The kit files by name; empty until loaded. */
  readonly uiKit: ReadonlyMap<string, LoadedUiKitFile>;
};

const CONTENT_TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
};

const BASE_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

/** Route → allowed methods; a known path asked with another is a 405. */
const API_ROUTES: Record<string, readonly string[]> = {
  '/api/catalogue': ['GET'],
  '/api/design': ['GET', 'PUT'],
  '/api/check': ['POST'],
  '/api/preview': ['POST'],
};

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      'content-type': 'application/json; charset=utf-8',
    },
  });

const failure = (status: number, message: string): Response =>
  json(status, { error: message });

/** Compare without stopping at the first difference. */
function sameToken(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  }
  return diff === 0;
}

/**
 * Read the rest of a body that was not read, and drop it. A refused body
 * is drained, never cancelled: compat's Node server keeps pushing request
 * data into the body stream without backpressure, so an unread body is
 * held in memory, and a push into a cancelled one throws an uncaught
 * error that ends the process. The response does not wait for this.
 */
export function discardBody(request: Request): void {
  const body = request.body;
  if (body === null || body.locked) return;
  const reader = body.getReader();
  (async () => {
    while (!(await reader.read()).done) { /* dropped */ }
  })().catch(() => {});
}

/**
 * The body as JSON, read up to {@link MAX_BODY_BYTES}. A refusal is
 * thrown as the response that answers it; the reader is released so
 * {@link discardBody} can drain the rest.
 */
async function readJson(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) {
    throw failure(413, 'the body is larger than 5 MB');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader !== undefined) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      reader.releaseLock();
      throw failure(413, 'the body is larger than 5 MB');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw failure(400, 'the body is not valid JSON');
  }
}

/** The `design` of a `{ design }` body. */
async function bodyDesign(request: Request): Promise<unknown> {
  const body = await readJson(request);
  if (typeof body !== 'object' || body === null || !('design' in body)) {
    throw failure(400, 'the body must be { "design": … }');
  }
  return body.design;
}

/** Parse issues, then (when it parsed) norm's check issues. */
function issuesOf(input: unknown): {
  design?: Design;
  issues: DesignIssue[];
} {
  const parsed = parseDesign(input);
  if (parsed.design === undefined) return { issues: parsed.issues };
  return {
    design: parsed.design,
    issues: [...parsed.issues, ...checkDesign(parsed.design)],
  };
}

/**
 * Build the designer's handler. Every response is `no-store`; no CORS
 * header is ever sent.
 */
export function createDesignerHandler(
  options: DesignerHandlerOptions,
): (request: Request) => Promise<Response> {
  // Saves run one at a time, so the etag check and the write cannot
  // interleave with another save.
  let saving: Promise<unknown> = Promise.resolve();

  const getDesign = async (): Promise<Response> => {
    const file = await readDesignFile(options.path);
    const about = { file: basename(options.path), etag: file.etag };
    if (file.text === undefined || file.text.trim() === '') {
      return json(200, { design: EMPTY_DESIGN, issues: [], ...about });
    }
    if (file.utf8 === false) {
      return json(200, {
        text: file.text,
        issues: [{
          path: '',
          message: 'the file is not valid UTF-8',
          severity: 'error',
        }],
        ...about,
      });
    }
    let input: unknown;
    try {
      input = JSON.parse(file.text);
    } catch (e) {
      return json(200, {
        text: file.text,
        issues: [{
          path: '',
          message: `the file is not valid JSON: ${(e as Error).message}`,
          severity: 'error',
        }],
        ...about,
      });
    }
    const { design, issues } = issuesOf(input);
    return json(
      200,
      design === undefined
        ? { text: file.text, issues, ...about }
        : { design, issues, ...about },
    );
  };

  const putDesign = async (request: Request): Promise<Response> => {
    const ifMatch = request.headers.get('if-match');
    if (ifMatch === null) {
      return failure(428, 'a save needs If-Match with the etag last seen');
    }
    const input = await bodyDesign(request);
    const parsed = parseDesign(input);
    if (parsed.design === undefined) {
      return json(422, { issues: parsed.issues });
    }
    const design = parsed.design;
    const run = saving.then(async () => {
      const current = await readDesignFile(options.path);
      if (current.etag !== ifMatch.replace(/^"|"$/g, '')) {
        return json(409, {
          error: 'the file changed on disk since it was loaded',
          etag: current.etag,
        });
      }
      const etag = await writeDesignFile(options.path, design);
      return json(200, {
        etag,
        issues: [...parsed.issues, ...checkDesign(design)],
      });
    });
    saving = run.catch(() => {});
    return await run;
  };

  const api = async (
    request: Request,
    route: string,
  ): Promise<Response> => {
    if (route === '/api/catalogue') return json(200, designerCatalogue());
    if (route === '/api/design') {
      return request.method === 'GET' ? getDesign() : putDesign(request);
    }
    const { design, issues } = issuesOf(await bodyDesign(request));
    if (route === '/api/check') return json(200, { issues });
    if (design === undefined) return json(422, { issues });
    return json(200, generateModels(design));
  };

  return async (request: Request): Promise<Response> => {
    const response = await answer(request);
    discardBody(request);
    return response;
  };

  async function answer(request: Request): Promise<Response> {
    try {
      const port = options.port();
      const host = request.headers.get('host');
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) {
        return failure(403, 'unexpected Host header');
      }
      const { pathname } = new URL(request.url);
      const method = request.method;

      if (pathname.startsWith('/api/')) {
        const token = request.headers.get(TOKEN_HEADER) ?? '';
        const origin = request.headers.get('origin');
        if (
          !sameToken(token, options.token) ||
          (origin !== null && origin !== `http://${host}`)
        ) {
          return failure(403, 'missing or wrong token, or a foreign Origin');
        }
        const methods = API_ROUTES[pathname];
        if (methods === undefined) return failure(404, 'not found');
        if (!methods.includes(method)) {
          return failure(405, `use ${methods.join(' or ')}`);
        }
        return await api(request, pathname);
      }

      const kit = pathname.startsWith('/ui/')
        ? options.uiKit.get(pathname.slice(4))
        : undefined;
      const file = pathname === '/'
        ? 'index.html'
        : pathname !== '/index.html' &&
            Object.hasOwn(CLIENT_FILES, pathname.slice(1))
        ? pathname.slice(1)
        : undefined;
      if (kit === undefined && file === undefined) {
        return failure(404, 'not found');
      }
      if (method !== 'GET') return failure(405, 'use GET');
      if (kit !== undefined) {
        return new Response(kit.body as BodyInit, {
          headers: { ...BASE_HEADERS, 'content-type': kit.contentType },
        });
      }
      const ext = file!.slice(file!.lastIndexOf('.') + 1);
      return new Response(CLIENT_FILES[file!], {
        headers: {
          ...BASE_HEADERS,
          'content-type': CONTENT_TYPES[ext] ?? 'text/plain; charset=utf-8',
          ...(file === 'index.html'
            ? { 'content-security-policy': PAGE_CSP }
            : {}),
        },
      });
    } catch (e) {
      if (e instanceof Response) return e;
      return failure(
        500,
        `the designer failed: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
