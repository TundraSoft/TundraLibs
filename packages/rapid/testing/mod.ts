/**
 * @fileoverview `@tundralibs/rapid/testing` — the test helpers. Re-exports
 * compat/test's lifecycle so a test file imports everything from here, and
 * adds `client()` (drive routes through `app.fetch`, no port) and `view()`
 * (a view bag for template tests).
 *
 * @example
 * ```ts ignore
 * import { afterAll, beforeAll, client, describe, it, view } from '@tundralibs/rapid/testing';
 * ```
 * @module
 */

import type { Application } from '../Application.ts';
import type { RapidView } from '../types/mod.ts';

export {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  test,
} from '@tundralibs/compat/test';

/**
 * A parsed response: `status`, `headers`, the auto-decoded `body` (typed
 * by the call's generic, `unknown` by default) and the raw `text`.
 */
export type TestResponse<B = unknown> = {
  status: number;
  headers: Headers;
  body: B;
  /** The raw response body — the page an HTML route rendered. */
  text: string;
};

/** Per-call options for a {@link client} request. */
export type ClientOptions = {
  /** JSON-serialised as the body; sets `content-type: application/json` unless `headers` names one. */
  body?: unknown;
  /** Request headers — explicit entries win over the defaults (a cookie goes here: `{ cookie: 'sid=…' }`). */
  headers?: Record<string, string>;
  /** Query-string pairs appended to `path`. */
  query?: Record<string, string>;
  /**
   * Send the request as a SWAP — sets the app's RESOLVED swap header
   * (`app.ui({ swapHeader })` or the `rapid-swap` default), so tests of
   * the fragment/page/JSON matrix never hardcode a header name that a
   * later htmx config would silently miss.
   */
  swap?: boolean;
  /**
   * The hostname the request addresses (default `rapid.test`) — for
   * `server.api.hosts` tests: `client(app).get('/users', { host:
   * 'api.rapid.test' })`. An absolute `path` overrides it.
   * @default 'rapid.test'
   */
  host?: string;
};

/** Options of the {@link client} itself. */
export type TestClientOptions = {
  /**
   * Keep cookies between this client's calls: every reply's `set-cookie` is
   * remembered and sent back to the paths it names (RFC 6265 path match). A
   * `Max-Age` of zero or less, or a past `Expires`, removes the cookie;
   * expiry is read only when the cookie arrives. `Domain`, `Secure`,
   * `SameSite` and `HttpOnly` are ignored — the client talks to one app
   * in-process. A call with its own `cookie` header sends that one as given.
   * @default false
   */
  cookies?: boolean;
};

type ClientMethod = <B = unknown>(
  path: string,
  options?: ClientOptions,
) => Promise<TestResponse<B>>;

/**
 * A frozen {@link RapidView} for template unit tests — the same shape
 * `buildView` hands real renders (`render(MyTemplate.render(data,
 * view()))`), with sane defaults so the pairing test never hand-builds
 * the bag. Overrides (and projection extras) merge over the defaults.
 */
export function view(
  overrides: Partial<RapidView> & Record<string, unknown> = {},
): RapidView {
  return Object.freeze({
    requestId: 'test-request',
    runtimePath: '/__rapid/ui.js',
    path: '/',
    asset: (p: string): string => p, // the no-map default: pass-through
    ...overrides,
    // Frozen even when OVERRIDDEN — buildView deep-freezes query, so a
    // template mutating it must fail here, not first in production.
    query: Object.freeze({ ...overrides.query }) as Readonly<
      Record<string, string>
    >,
  });
}

type JarCookie = { name: string; value: string; path: string };

/** RFC 6265 §5.1.4 path-match. */
const pathMatches = (path: string, cookiePath: string): boolean =>
  path === cookiePath ||
  (path.startsWith(cookiePath) &&
    (cookiePath.endsWith('/') || path[cookiePath.length] === '/'));

/** Keep, replace or remove the cookie one `set-cookie` line describes. */
function learn(
  jar: Map<string, JarCookie>,
  line: string,
  requestPath: string,
): void {
  const [pair = '', ...attributes] = line.split(';');
  const eq = pair.indexOf('=');
  const name = pair.slice(0, eq).trim();
  if (eq < 0 || name === '') return;
  // The default path is the "directory" of the request path (§5.1.4).
  let path = requestPath.slice(0, requestPath.lastIndexOf('/')) || '/';
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const attribute of attributes) {
    const [key = '', ...rest] = attribute.split('=');
    const value = rest.join('=').trim();
    switch (key.trim().toLowerCase()) {
      case 'path':
        if (value.startsWith('/')) path = value;
        break;
      case 'max-age':
        if (/^-?\d+$/.test(value)) maxAge = Number(value);
        break;
      case 'expires':
        expires = Date.parse(value);
        break;
    }
  }
  const key = `${name};${path}`; // neither part can hold a `;`
  // `Max-Age` wins over `Expires`; an unparsable date compares false.
  const expired = maxAge !== undefined
    ? maxAge <= 0
    : expires !== undefined && expires <= Date.now();
  if (expired) jar.delete(key);
  else jar.set(key, { name, value: pair.slice(eq + 1).trim(), path });
}

/**
 * A route client over `app.fetch` — no port, JSON in/out, parsed responses.
 * An empty body typed as JSON gives an `undefined` body.
 *
 * `cookies` on the returned object is a frozen `name -> value` snapshot of
 * what the client holds, with values as the server sent them; of two cookies
 * with one name, the one with the longer path. Without
 * `{ cookies: true }` it is `{}`.
 */
export function client(
  app: Application,
  clientOptions: TestClientOptions = {},
):
  & Record<'get' | 'post' | 'put' | 'patch' | 'delete', ClientMethod>
  & { readonly cookies: Readonly<Record<string, string>> } {
  const jar = new Map<string, JarCookie>();
  // Longest path first, the order a browser sends them in.
  const held = (): JarCookie[] =>
    [...jar.values()].sort((a, b) => b.path.length - a.path.length);
  const call = (method: string): ClientMethod =>
  async <B>(
    path: string,
    options: ClientOptions = {},
  ): Promise<TestResponse<B>> => {
    const url = new URL(path, `http://${options.host ?? 'rapid.test'}`);
    for (const [k, v] of Object.entries(options.query ?? {})) {
      url.searchParams.set(k, v);
    }
    const init: RequestInit = { method };
    // A `Headers` instance: case-insensitive, so an explicit `Content-Type`
    // wins over the JSON default instead of being appended beside it.
    const headers = new Headers(options.headers);
    const swapHeader = app.uiOptions?.swapHeader ?? 'rapid-swap';
    if (options.swap === true && !headers.has(swapHeader)) {
      headers.set(swapHeader, '1');
    }
    if (options.body !== undefined) {
      init.body = JSON.stringify(options.body);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
    if (!headers.has('cookie')) {
      const cookie = held()
        .filter((c) => pathMatches(url.pathname, c.path))
        .map((c) => `${c.name}=${c.value}`)
        .join('; ');
      if (cookie !== '') headers.set('cookie', cookie);
    }
    init.headers = headers;
    const res = await app.fetch(new Request(url, init));
    if (clientOptions.cookies === true) {
      for (const line of res.headers.getSetCookie()) {
        learn(jar, line, url.pathname);
      }
    }
    const ct = res.headers.get('content-type') ?? '';
    const text = await res.text();
    const body = !ct.includes('json')
      ? text
      : text === ''
      ? undefined
      : JSON.parse(text);
    return { status: res.status, headers: res.headers, body, text };
  };
  return {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: call('DELETE'),
    get cookies() {
      return Object.freeze(
        Object.fromEntries(held().reverse().map((c) => [c.name, c.value])),
      );
    },
  };
}
