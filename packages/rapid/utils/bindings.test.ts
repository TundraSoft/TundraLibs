/**
 * @fileoverview `bind` on routes: the arguments a handler gets, the checks at
 * registration, and the check on what it returns.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import { Client } from '@tundralibs/rpc';
import { Application } from '../Application.ts';
import { connection, header, param, payload, query } from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { client } from '../testing/mod.ts';
import { memoryStore } from './memoryStore.ts';

const boot = () =>
  Application.initialize({
    name: 'bound',
    mode: 'PRODUCTION',
    logger: { handlers: [] },
    server: { requireResponse: false },
  });

const Count = Guardian.object({ count: Guardian.number() });

const configError = (call: () => unknown, message: string) => {
  const error = asserts.assertThrows(call, RapidError, message);
  asserts.assertEquals(error.code, 'RAPID_CONFIG');
};

describe('bind on a route', () => {
  it('hands the handler its arguments, typed, after the middleware', async () => {
    const app = await boot();
    const seen: string[] = [];
    app.post(
      '/x/:id:',
      { bind: [param('id'), payload(Count)] },
      async (_ctx, next) => {
        seen.push('middleware');
        await next();
      },
      (id, { count }) => {
        const typed: [string, number] = [id, count];
        return { status: 201, content: { typed } };
      },
    );
    const { status, body } = await client(app).post('/x/a1', {
      body: { count: '2' },
    });
    asserts.assertEquals([status, body], [201, { typed: ['a1', 2] }]);
    asserts.assertEquals(seen, ['middleware']);
  });

  it('is on every verb and on route()', async () => {
    const app = await boot();
    const answer = (id: string) => ({ content: { id } });
    app.get('/a/:id:', { bind: [param('id')] }, answer)
      .post('/a/:id:', { bind: [param('id')] }, answer)
      .put('/a/:id:', { bind: [param('id')] }, answer)
      .patch('/a/:id:', { bind: [param('id')] }, answer)
      .delete('/a/:id:', { bind: [param('id')] }, answer)
      .route('GET', '/b/:id:', { bind: [param('id')] }, answer);
    const http = client(app);
    for (const verb of ['get', 'post', 'put', 'patch', 'delete'] as const) {
      asserts.assertEquals((await http[verb]('/a/1')).body, { id: '1' }, verb);
    }
    asserts.assertEquals((await http.get('/b/2')).body, { id: '2' });
  });

  it('answers a refused argument with 400 and does not run the handler', async () => {
    const app = await boot();
    let ran = false;
    app.post('/x', { bind: [payload(Count)] }, () => {
      ran = true;
      return { content: '' };
    });
    const { status } = await client(app).post('/x', { body: { count: 'no' } });
    asserts.assertEquals([status, ran], [400, false]);
  });

  it('still hands a handler without bind the context', async () => {
    const app = await boot();
    app.get('/ctx', { version: 'v1' }, (ctx) => ({ content: ctx.method }));
    app.get('/plain', (ctx) => ({ content: ctx.method }));
    asserts.assertEquals((await client(app).get('/plain')).text, 'GET');
  });

  it('checks the handler against bind at compile time', async () => {
    const app = await boot();
    // @ts-expect-error -- `param` binds a string
    app.get('/n/:id:', { bind: [param('id')] }, (id: number) => ({
      content: { id },
    }));
  });

  it('refuses connection(), a bind that is no list, and an unkeyed cache', async () => {
    const app = await boot();
    app.cache(memoryStore());
    configError(
      () => app.get('/x', { bind: [connection()] }, () => ({ content: '' })),
      'connection()',
    );
    configError(
      () =>
        app.get('/x', { bind: param('id') as never }, () => ({ content: '' })),
      'array of binders',
    );
    configError(
      () =>
        app.get(
          '/x',
          { bind: [query()], cache: { seconds: 5 } },
          () => ({ content: '' }),
        ),
      'cache.key',
    );
  });
});

describe('bind on a socket command', () => {
  it('hands the handler values from the frame and the connection', async () => {
    const app = await Application.initialize({
      name: 'bound-socket',
      logger: { handlers: [] },
      server: { port: 0 },
    });
    const seen: string[] = [];
    app.socket(
      'say',
      { bind: [param('room'), payload(Count), connection(), header('host')] },
      async (_ctx, next) => {
        seen.push('middleware');
        await next();
      },
      (room, { count }, { query }, host) => ({
        content: { room, count, token: query['token'], host },
      }),
    );
    await app.start();
    const ws = new Client({
      url: `ws://localhost:${app.port}/ws?token=abc`,
      reconnect: { enabled: false },
    });
    try {
      await ws.connect();
      asserts.assertEquals(
        await ws.command<unknown>('say', { room: 'a', count: '2' }),
        { room: 'a', count: 2, token: 'abc', host: `localhost:${app.port}` },
      );
      asserts.assertEquals(seen, ['middleware']);
      const refused = await asserts.assertRejects(() =>
        ws.command('say', { room: 'a', count: 'no' })
      );
      asserts.assertStringIncludes(
        String(refused),
        'RAPID_VALIDATION_FAILED',
      );
    } finally {
      await ws.close();
      await app.stop();
    }
  });

  it('refuses a bind that is no list', async () => {
    const app = await boot();
    configError(
      () =>
        app.socket(
          'x',
          { bind: param('id') as never },
          () => ({ content: '' }),
        ),
      'array of binders',
    );
  });
});

describe('a bound param() that the path lacks', () => {
  it('is refused at registration', async () => {
    const app = await boot();
    configError(
      () =>
        app.get('/x/:id:', { bind: [param('idd')] }, (id) => ({ content: id })),
      "GET /x/:id:: param('idd') is not in '/x/:id:'",
    );
  });

  it('may be missing from some of the paths, and may be in the prefix', async () => {
    const app = await boot();
    app.group('/orgs/:org:').get(
      ['/items', '/items/:id:'],
      { bind: [param('org'), param('id')] },
      (org, id: string | undefined) => ({ content: { org, id: id ?? 'all' } }),
    );
    const http = client(app);
    asserts.assertEquals((await http.get('/orgs/a/items')).body, {
      org: 'a',
      id: 'all',
    });
    asserts.assertEquals((await http.get('/orgs/a/items/7')).body, {
      org: 'a',
      id: '7',
    });
  });
});

describe('a handler that returns something other than a reply', () => {
  it('is a RAPID_RESPONSE_INVALID, sync, async, cached and bound', async () => {
    const app = await boot();
    app.cache(memoryStore());
    // An object without `content`, which the types refuse.
    const row = (() => ({ id: 1 })) as never;
    const later = (() => Promise.resolve({ id: 1 })) as never;
    app.get('/now', row)
      .get('/later', later)
      .get('/cached', { cache: { seconds: 5 } }, later)
      .get('/bound', { bind: [] }, row);
    const http = client(app);
    for (const path of ['/now', '/later', '/cached', '/bound']) {
      const { status, body } = await http.get<{ code: string }>(path);
      asserts.assertEquals(
        [status, body.code],
        [500, 'RAPID_RESPONSE_INVALID'],
        path,
      );
    }
  });
});
