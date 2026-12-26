/**
 * @fileoverview HTTPTransport — a reply that cannot be sent, and what
 * `app.onError` puts in place of a failed one.
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Application } from '../Application.ts';
import { html, template } from '../ui/mod.ts';

const make = (mode: 'DEVELOPMENT' | 'PRODUCTION' = 'PRODUCTION') =>
  Application.initialize({
    name: 'reply-errors',
    mode,
    server: {
      port: 0,
      hostname: '127.0.0.1',
      metrics: true,
      requireResponse: false,
    },
    logger: { handlers: [] },
  });

const get = (app: Awaited<ReturnType<typeof make>>, path: string) =>
  app.fetch(new Request(`http://localhost${path}`));

const counted = (app: Awaited<ReturnType<typeof make>>, path: string) =>
  String(app.meter!.collect('PROMETHEUS'))
    .split('\n')
    .filter((line) =>
      line.startsWith('rapid_requests_total{') && line.includes(`GET ${path}"`)
    );

describe('rapid.HTTPTransport: a reply that cannot be serialised', () => {
  it('runs onError once and counts the request as 5xx', async () => {
    const app = await make();
    const seen: string[] = [];
    app.onError((error) => {
      seen.push(error.code);
    });
    app.get('/big', () => ({ content: { n: 1n } }));

    const res = await get(app, '/big');
    const body = await res.json();

    asserts.assertEquals(res.status, 500);
    asserts.assertEquals(body.code, 'RAPID_RESPONSE_INVALID');
    asserts.assertEquals(seen, ['RAPID_RESPONSE_INVALID']);
    const lines = counted(app, '/big');
    asserts.assertEquals(lines.length, 1);
    asserts.assertStringIncludes(lines[0]!, 'status="5xx"');
  });

  it('applies an onError override to it', async () => {
    const app = await make();
    app.onError(() => ({ status: 503, content: { sorry: true } }));
    app.get('/big', () => ({ content: { n: 1n } }));

    const res = await get(app, '/big');

    asserts.assertEquals(res.status, 503);
    asserts.assertEquals(await res.json(), { sorry: true });
  });

  it('an override that cannot be serialised leaves the original error reply', async () => {
    const app = await make();
    let calls = 0;
    app.onError(() => {
      calls++;
      return { status: 418, content: { n: 1n } };
    });
    app.get('/x', () => {
      throw new Error('boom');
    });

    const res = await get(app, '/x');

    asserts.assertEquals(res.status, 500);
    asserts.assertEquals((await res.json()).code, 'RAPID_UNHANDLED');
    asserts.assertEquals(calls, 1);
    asserts.assertStringIncludes(counted(app, '/x')[0]!, 'status="5xx"');
  });
});

describe('rapid.HTTPTransport: a header value HTTP cannot carry', () => {
  const bad = ['a\r\nx-injected: 1', '日本'];

  it('is a 500 RAPID_RESPONSE_INVALID, never a rejection', async () => {
    const app = await make('DEVELOPMENT');
    const seen: string[] = [];
    app.onError((error) => {
      seen.push(error.code);
    });
    app.get('/reply/:i:', (ctx) => ({
      content: 'ok',
      headers: { 'x-name': bad[Number(ctx.params['i'])]! },
    }));
    app.get('/signed', () => ({
      content: 'ok',
      headers: { 'x-name': bad[0]!, 'set-cookie': 'a=1' },
    }));
    app.get('/set', (ctx) => {
      ctx.setHeader('x-name', bad[1]!);
      return { content: 'ok' };
    });

    for (const path of ['/reply/0', '/reply/1', '/signed', '/set']) {
      const res = await get(app, path);
      const body = await res.json();
      asserts.assertEquals(res.status, 500, path);
      asserts.assertEquals(body.code, 'RAPID_RESPONSE_INVALID', path);
      asserts.assertStringIncludes(body.message, 'x-name');
      asserts.assertEquals(res.headers.get('x-name'), null);
      asserts.assertEquals(res.headers.get('x-injected'), null);
    }
    asserts.assertEquals(seen, Array(4).fill('RAPID_RESPONSE_INVALID'));
    asserts.assertStringIncludes(counted(app, '/set')[0]!, 'status="5xx"');
  });

  it('on a templated route is the same 500, and onError may replace it', async () => {
    const app = await make();
    app.onError(() => ({ status: 503, content: { sorry: true } }));
    app.get(
      '/page',
      { template: { render: template(() => html`x`, 'Page') } },
      () => ({ content: {}, headers: { 'x-name': bad[0]! } }),
    );

    const res = await get(app, '/page');

    asserts.assertEquals(res.status, 503);
    asserts.assertEquals(await res.json(), { sorry: true });
  });
});
