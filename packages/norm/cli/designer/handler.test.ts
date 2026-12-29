/**
 * @fileoverview Tests for {@link createDesignerHandler} called directly:
 * the Host check (which a real client cannot spoof), unknown routes and
 * methods, malformed bodies, a body streamed past the limit, unread bodies
 * drained, and a 500.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { makeTempDir, removeDir, writeFile } from '@tundralibs/compat/file';
import {
  createDesignerHandler,
  EMPTY_DESIGN,
  MAX_BODY_BYTES,
} from './handler.ts';

const PORT = 4321;
const TOKEN = 'a'.repeat(64);

async function withHandler(
  fn: (
    call: (
      method: string,
      path: string,
      init?: { body?: BodyInit; headers?: Record<string, string> },
    ) => Promise<Response>,
    dir: string,
  ) => Promise<void>,
  file = 'norm.design.json',
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'norm-design-handler-' });
  const handler = createDesignerHandler({
    path: `${dir}/${file}`,
    token: TOKEN,
    port: () => PORT,
    uiKit: new Map(),
  });
  try {
    await fn((method, path, init = {}) =>
      handler(
        new Request(`http://127.0.0.1:${PORT}${path}`, {
          method,
          body: init.body,
          headers: {
            host: `127.0.0.1:${PORT}`,
            'x-norm-design-token': TOKEN,
            ...init.headers,
          },
          ...(init.body instanceof ReadableStream ? { duplex: 'half' } : {}),
        } as RequestInit),
      ), dir);
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

const statusOf = async (res: Promise<Response>): Promise<number> => {
  const r = await res;
  await r.body?.cancel();
  return r.status;
};

/** A finite body of `chunks` 64 KB chunks that records how far it was read. */
function countingBody(chunks: number) {
  const chunk = new Uint8Array(64 * 1024);
  const seen = { pulled: 0, done: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (seen.pulled === chunks) {
        seen.done = true;
        return controller.close();
      }
      seen.pulled++;
      controller.enqueue(chunk);
    },
  });
  return { body, seen, bytes: chunks * chunk.byteLength };
}

const settled = async (seen: { done: boolean }): Promise<void> => {
  for (let i = 0; i < 200 && !seen.done; i++) {
    await new Promise((r) => setTimeout(r, 1));
  }
};

describe('createDesignerHandler', () => {
  it('refuses any Host but 127.0.0.1 or localhost on its own port', async () => {
    await withHandler(async (call) => {
      for (
        const host of [
          'evil.example',
          `evil.example:${PORT}`,
          `127.0.0.1:${PORT + 1}`,
          '127.0.0.1',
          `[::1]:${PORT}`,
        ]
      ) {
        asserts.assertEquals(
          [host, await statusOf(call('GET', '/', { headers: { host } }))],
          [host, 403],
        );
      }
      asserts.assertEquals(
        await statusOf(
          call('GET', '/', { headers: { host: `localhost:${PORT}` } }),
        ),
        200,
      );
      asserts.assertEquals(await statusOf(call('GET', '/')), 200);
    });
  });

  it('answers 404 to unknown paths and 405 to wrong methods', async () => {
    await withHandler(async (call) => {
      asserts.assertEquals(await statusOf(call('GET', '/api/files')), 404);
      asserts.assertEquals(await statusOf(call('GET', '/nope.js')), 404);
      asserts.assertEquals(await statusOf(call('GET', '/toString')), 404);
      asserts.assertEquals(await statusOf(call('GET', '/index.html')), 404);
      asserts.assertEquals(await statusOf(call('GET', '/ui/ui.css')), 404);
      asserts.assertEquals(await statusOf(call('DELETE', '/api/design')), 405);
      asserts.assertEquals(await statusOf(call('GET', '/api/check')), 405);
      asserts.assertEquals(await statusOf(call('POST', '/')), 405);
    });
  });

  it('answers 428 to a save without If-Match and 400 to a body that is not { design }', async () => {
    await withHandler(async (call) => {
      asserts.assertEquals(
        await statusOf(call('PUT', '/api/design', { body: '{"design":{}}' })),
        428,
      );
      asserts.assertEquals(
        await statusOf(call('POST', '/api/check', { body: 'not json' })),
        400,
      );
      asserts.assertEquals(
        await statusOf(call('POST', '/api/check', { body: '[1]' })),
        400,
      );
    });
  });

  it('reads to the end and drops every body it answers without reading', async () => {
    await withHandler(async (call) => {
      const cases: [string, string, Record<string, string>, number][] = [
        ['POST', '/api/check', { 'x-norm-design-token': 'b'.repeat(64) }, 403],
        ['POST', '/api/check', { host: 'evil.test' }, 403],
        ['POST', '/api/nothing', {}, 404],
        ['POST', '/api/catalogue', {}, 405],
        ['POST', '/norm.css', {}, 404],
        ['POST', '/', {}, 405],
      ];
      for (const [method, path, headers, status] of cases) {
        const { body, seen } = countingBody(40);
        asserts.assertEquals(
          await statusOf(call(method, path, { body, headers })),
          status,
        );
        await settled(seen);
        asserts.assert(seen.done, `${method} ${path} → ${status} drained`);
      }
      const { body, seen, bytes } = countingBody(100);
      asserts.assertEquals(
        await statusOf(call('PUT', '/api/design', {
          body,
          headers: {
            'if-match': 'x',
            'content-length': String(bytes),
          },
        })),
        413,
        'declared over the limit',
      );
      await settled(seen);
      asserts.assert(seen.done, 'a declared-too-large body is drained');
    });
  });

  it('answers 413 to a body streamed past the limit, then drains the rest', async () => {
    await withHandler(async (call) => {
      const { body, seen } = countingBody(4 * MAX_BODY_BYTES / (64 * 1024));
      asserts.assertEquals(
        await statusOf(call('POST', '/api/check', { body })),
        413,
      );
      await settled(seen);
      asserts.assert(seen.done);
    });
  });

  it('opens an empty file as the empty design, with the etag of its bytes', async () => {
    await withHandler(async (call, dir) => {
      await writeFile(
        `${dir}/norm.design.json`,
        new TextEncoder().encode(' \n'),
      );
      const body = await (await call('GET', '/api/design')).json();
      asserts.assertEquals(body.design, EMPTY_DESIGN);
      asserts.assertEquals(body.file, 'norm.design.json');
      asserts.assertNotEquals(body.etag, 'missing');
    });
  });

  it('opens a file that is not UTF-8 as text with the problem, rewriting nothing', async () => {
    await withHandler(async (call, dir) => {
      const bytes = new Uint8Array([0x7b, 0xc3, 0x28, 0x7d]);
      await writeFile(`${dir}/norm.design.json`, bytes);
      const body = await (await call('GET', '/api/design')).json();
      asserts.assertEquals(body.design, undefined);
      asserts.assertEquals(body.text, '{\uFFFD(}');
      asserts.assertEquals(
        body.issues[0].message,
        'the file is not valid UTF-8',
      );
    });
  });

  it('answers 500 with a short message and no stack when the file cannot be read', async () => {
    await withHandler(async (call) => {
      const res = await call('GET', '/api/design');
      const body = await res.json();
      asserts.assertEquals(res.status, 500);
      asserts.assertMatch(body.error, /^the designer failed: /);
      asserts.assert(!String(body.error).includes('    at '));
    }, '.');
  });
});
