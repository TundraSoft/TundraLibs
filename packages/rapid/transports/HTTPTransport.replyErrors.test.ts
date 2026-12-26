/**
 * @fileoverview HTTPTransport — a reply that cannot be sent, and what
 * `app.onError` puts in place of a failed one.
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Application } from '../Application.ts';
import { param } from '../binders/mod.ts';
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

  it('whitespace at the ends is trimmed, not refused, and a long run of spaces costs no time', async () => {
    const app = await make();
    app.get('/outer', () => ({
      content: 'ok',
      headers: { 'x-name': '\t ok \r\n' },
    }));
    app.get('/long', () => ({
      content: 'ok',
      headers: { 'x-name': `a\n${' '.repeat(60_000)}x` },
    }));

    const outer = await get(app, '/outer');
    asserts.assertEquals(outer.status, 200);
    asserts.assertEquals(outer.headers.get('x-name'), 'ok');

    const started = performance.now();
    asserts.assertEquals((await get(app, '/long')).status, 500);
    asserts.assert(performance.now() - started < 500);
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

describe('rapid.HTTPTransport: what app.onError puts in place of a reply', () => {
  const described = {
    'content-type': 'text/html; charset=utf-8',
    'content-encoding': 'gzip',
    'content-length': '12',
    etag: '"old"',
    'last-modified': 'Thu, 01 Jan 2026 00:00:00 GMT',
    'cache-control': 'public, max-age=600',
    expires: 'Thu, 01 Jan 2027 00:00:00 GMT',
  };

  const failing = async () => {
    const app = await make();
    app.get('/x', async (_ctx, next) => {
      await next();
      throw new Error('after the reply');
    }, () => ({ content: '<p>ok</p>', headers: described }));
    return app;
  };

  const assertDescribes = (res: Response, type: string) => {
    asserts.assertEquals(res.headers.get('content-type'), type);
    for (const name of Object.keys(described).slice(1)) {
      asserts.assertEquals(res.headers.get(name), null, name);
    }
  };

  it('drops the headers that described the failed reply', async () => {
    const app = await failing();
    app.onError(() => ({ status: 503, content: { sorry: true } }));

    const res = await get(app, '/x');

    asserts.assertEquals(res.status, 503);
    assertDescribes(res, 'application/json');
    asserts.assertEquals(await res.json(), { sorry: true });
  });

  it('keeps the ones the override sets', async () => {
    const app = await failing();
    app.onError(() => ({
      content: 'sorry',
      headers: { 'content-type': 'text/x-sorry', 'cache-control': 'no-store' },
    }));

    const res = await get(app, '/x');

    // No status on the override: the error's own, never the reply's 200.
    asserts.assertEquals(res.status, 500);
    asserts.assertEquals(res.headers.get('content-type'), 'text/x-sorry');
    asserts.assertEquals(res.headers.get('cache-control'), 'no-store');
    asserts.assertEquals(res.headers.get('etag'), null);
    await res.body?.cancel();
  });

  it('drops them from the default envelope too', async () => {
    const res = await get(await failing(), '/x');

    assertDescribes(res, 'application/json');
    await res.body?.cancel();
  });

  it('awaits an async hook', async () => {
    const app = await failing();
    app.onError(async () => {
      await Promise.resolve();
      return { status: 503, content: { later: true } };
    });

    const res = await get(app, '/x');

    asserts.assertEquals(res.status, 503);
    asserts.assertEquals(await res.json(), { later: true });
    asserts.assertStringIncludes(counted(app, '/x')[0]!, 'status="5xx"');
  });

  it('takes a redirect with no content', async () => {
    const app = await failing();
    app.onError(() => ({ redirect: '/login' }) as never);

    const res = await get(app, '/x');

    asserts.assertEquals(res.status, 302);
    asserts.assertEquals(res.headers.get('location'), '/login');
    asserts.assertEquals(await res.text(), '');
  });

  it('refuses a redirect that would leave the origin', async () => {
    const app = await failing();
    app.onError(() => ({ redirect: '//evil.example' }) as never);

    const res = await get(app, '/x');

    asserts.assertEquals(res.status, 500);
    asserts.assertEquals(res.headers.get('location'), null);
    asserts.assertEquals((await res.json()).code, 'RAPID_UNHANDLED');
  });

  it('ignores an override that is not an error reply', async () => {
    const wrong: unknown[] = [
      'sorry',
      { status: 503 },
      { content: null },
      { content: 42 },
      { content: 'x', status: 204 },
      { content: 'x', headers: { 'x-name': 'a\r\nb' } },
      Promise.reject(new Error('hook rejected')),
    ];
    for (const override of wrong) {
      if (override instanceof Promise) override.catch(() => {});
      const app = await failing();
      app.onError(() => override as never);

      const res = await get(app, '/x');

      asserts.assertEquals(res.status, 500);
      asserts.assertEquals((await res.json()).code, 'RAPID_UNHANDLED');
    }
  });
});

describe('rapid.HTTPTransport: a handler that returns null', () => {
  for (const mode of ['PRODUCTION', 'DEVELOPMENT'] as const) {
    it(`is a handler that returned nothing, in ${mode}`, async () => {
      const app = await make(mode);
      app.get('/null', () => null as unknown as void);
      app.get('/later', () => Promise.resolve(null as unknown as void));

      for (const path of ['/null', '/later']) {
        const res = await get(app, path);
        asserts.assertEquals(res.status, 204, path);
      }
    });
  }
});

describe('rapid.HTTPTransport: content a transport cannot send', () => {
  const content: unknown[] = [42, true, 1n, Symbol('s'), () => 1, null];

  it('is a 500 RAPID_RESPONSE_INVALID from either kind of handler', async () => {
    const app = await make();
    app.get('/ctx/:i:', (ctx) => ({
      content: content[Number(ctx.params['i'])] as string,
    }));
    app.get('/bound/:i:', { bind: [param('i')] }, (i) => ({
      content: content[Number(i)] as string,
    }));

    for (const kind of ['ctx', 'bound']) {
      for (let i = 0; i < content.length; i++) {
        const res = await get(app, `/${kind}/${i}`);
        const label = `${kind} ${String(content[i])}`;
        asserts.assertEquals(res.status, 500, label);
        asserts.assertEquals(
          (await res.json()).code,
          'RAPID_RESPONSE_INVALID',
          label,
        );
      }
    }
  });
});
