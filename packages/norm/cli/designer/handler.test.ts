/**
 * @fileoverview Tests for {@link createDesignerHandler} called directly:
 * the Host check (which a real client cannot spoof), unknown routes and
 * methods, malformed bodies, a body streamed past the limit, and a 500.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { createDesignerHandler, MAX_BODY_BYTES } from './handler.ts';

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

  it('stops reading a body streamed past the limit with 413', async () => {
    await withHandler(async (call) => {
      const chunk = new Uint8Array(1024 * 1024);
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > MAX_BODY_BYTES) return controller.close();
          sent += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      asserts.assertEquals(
        await statusOf(call('POST', '/api/check', { body })),
        413,
      );
      asserts.assert(sent <= MAX_BODY_BYTES + chunk.byteLength);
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
