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
import {
  auth,
  clientAddress,
  connection,
  cookie,
  header,
  paging,
  param,
  payload,
  query,
  state,
} from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import { client } from '../testing/mod.ts';
import type { RapidBinder, RapidSurfacePayload } from '../types/mod.ts';
import { extractBind } from './bindings.ts';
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
      // param() without a validator is typed string, and a frame carries JSON.
      const notText = await asserts.assertRejects(() =>
        ws.command('say', { room: { $gt: '' }, count: '2' })
      );
      asserts.assertStringIncludes(String(notText), 'RAPID_VALIDATION_FAILED');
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

describe('payload(Schema, { unknown })', () => {
  const Note = {
    parse: (v: unknown) => v as { title: string },
    toOpenAPI: () => ({
      type: 'object',
      properties: { title: { type: 'string' } },
    }),
  };

  it("per surface: the page form's extra keys are dropped, the API's are rejected by name", async () => {
    const app = await Application.initialize({
      name: 'payload-unknown',
      server: { port: 0, api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    app.post('/notes', {
      bind: [payload(Note, { unknown: { api: 'reject', ui: 'drop' } })],
    }, (content) => ({ content, status: 201 }));
    const ui = await app.fetch(
      new Request('http://app/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'title=hi&_csrf=t&extra=1',
      }),
    );
    asserts.assertEquals(ui.status, 201);
    asserts.assertEquals(await ui.json(), { title: 'hi' });
    const api = await app.fetch(
      new Request('http://app/api/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'hi', _csrf: 't', extra: 1 }),
      }),
    );
    asserts.assertEquals(api.status, 400);
    const error = await api.json();
    asserts.assertEquals(error.code, 'RAPID_VALIDATION_FAILED');
    asserts.assertEquals(error.details.fields, {
      _csrf: 'Unknown property',
      extra: 'Unknown property',
    });
    const clean = await app.fetch(
      new Request('http://app/api/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: 'hi' }),
      }),
    );
    asserts.assertEquals(clean.status, 201);
    await clean.body?.cancel();
    await app.stop();
  });

  it('drops from a copy — ctx.payload keeps every key; off-HTTP an unknown key is rejected', async () => {
    const body = { title: 'hi', extra: 1 };
    const http = {
      type: 'HTTP',
      surface: 'ui',
      payload: Promise.resolve(body),
    };
    const dropped = await extractBind(
      payload(Note, { unknown: 'drop' }),
      http as never,
    );
    asserts.assertEquals(dropped, { title: 'hi' });
    asserts.assertEquals(body, { title: 'hi', extra: 1 });
    const socket = { type: 'SOCKET', payload: body };
    const error = await asserts.assertRejects(
      () =>
        extractBind(
          payload(Note, { unknown: { api: 'drop', ui: 'drop' } }),
          socket as never,
        ),
      RapidError,
    );
    asserts.assertEquals(error.code, 'RAPID_VALIDATION_FAILED');
  });

  it('a schema that cannot list its keys, or an unknown policy, is a RAPID_CONFIG', () => {
    asserts.assertThrows(
      () => payload({ parse: (v: unknown) => v }, { unknown: 'drop' }),
      RapidError,
      'needs a schema that lists its keys',
    );
    asserts.assertThrows(
      () =>
        payload(Note, {
          unknown: { api: 'reject' } as unknown as {
            api: 'reject';
            ui: 'drop';
          },
        }),
      RapidError,
      "takes 'drop', 'reject'",
    );
  });
});

describe('payload(Schema, { parse })', () => {
  const Group = Guardian.object({
    name: Guardian.string(),
    perms: Guardian.array(Guardian.string()).optional(),
  });

  it('parses on the API and hands the page its raw body, after unknown keys are handled', async () => {
    const app = await Application.initialize({
      name: 'payload-parse',
      server: { port: 0, api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    app.post('/groups', {
      bind: [
        payload(Group, {
          parse: { api: true, ui: false },
          unknown: { api: 'reject', ui: 'drop' },
        }),
      ],
    }, (content) => ({ content, status: 201 }));
    const post = (path: string, type: string, body: string) =>
      app.fetch(
        new Request(`http://app${path}`, {
          method: 'POST',
          headers: { 'content-type': type },
          body,
        }),
      );
    // One ticked checkbox arrives as a string, not a list.
    const page = await post(
      '/groups',
      'application/x-www-form-urlencoded',
      'name=Ops&perms=Links:VIEW&_csrf=t',
    );
    asserts.assertEquals(page.status, 201);
    asserts.assertEquals(await page.json(), {
      surface: 'ui',
      body: { name: 'Ops', perms: 'Links:VIEW' },
    });
    const refused = await post(
      '/api/groups',
      'application/json',
      JSON.stringify({ name: 'Ops', perms: 'Links:VIEW' }),
    );
    asserts.assertEquals(refused.status, 400);
    const error = await refused.json();
    asserts.assertEquals(error.code, 'RAPID_VALIDATION_FAILED');
    asserts.assertEquals(Object.keys(error.details.fields), ['perms']);
    const api = await post(
      '/api/groups',
      'application/json',
      JSON.stringify({ name: 'Ops', perms: ['Links:VIEW'] }),
    );
    asserts.assertEquals(api.status, 201);
    asserts.assertEquals(await api.json(), {
      surface: 'api',
      body: { name: 'Ops', perms: ['Links:VIEW'] },
    });
    await app.stop();
  });

  it('a socket frame counts as api; each surface parses only when marked', async () => {
    const strict = {
      parse: (): never => {
        throw new Error('parsed');
      },
    };
    const frame = { title: 'hi' };
    const socket = { type: 'SOCKET', payload: frame };
    asserts.assertEquals(
      await extractBind(
        payload(strict, { parse: { api: false, ui: true } }),
        socket as never,
      ),
      { surface: 'api', body: frame },
    );
    const page = { type: 'HTTP', surface: 'ui', payload: frame };
    await asserts.assertRejects(
      () =>
        extractBind(
          payload(strict, { parse: { api: false, ui: true } }),
          page as never,
        ),
      Error,
      'parsed',
    );
  });

  it('types the body per surface, and refuses a parse that is not { api, ui } of booleans', () => {
    const Note = { parse: (v: unknown) => v as { title: string } };
    const bound = payload(Note, { parse: { api: true, ui: false } });
    type Bound = typeof bound extends RapidBinder<infer V> ? V : never;
    const title = (v: Bound) => v.surface === 'api' ? v.body.title : '';
    // @ts-expect-error the page's body is raw, not the schema's type
    const _typed: RapidSurfacePayload<{ title: string }, { title: string }> =
      {} as Bound;
    asserts.assertEquals(title({ surface: 'api', body: { title: 'x' } }), 'x');
    asserts.assertThrows(
      () => payload(Note, { parse: { api: true } as never }),
      RapidError,
      'takes { api, ui } of booleans',
    );
  });
});

describe('a validator on a binder, through a route', () => {
  /** A route per source, each binding it through `validate`. */
  const bootWith = async (validate: (value: unknown) => unknown) => {
    const app = await boot();
    app.auth({
      authenticate: () => ({ user: 'ann' }),
      authorize: () => true,
    });
    app.use(async (ctx, next) => {
      (ctx.state as Record<string, unknown>)['tenant'] = 'acme';
      await next();
    });
    const ran: string[] = [];
    const binders: Record<string, RapidBinder<unknown>> = {
      header: header('x-trace', validate),
      cookie: cookie('theme', validate),
      auth: auth(validate),
      state: state('tenant', validate),
      query: query(validate),
      payload: payload(validate),
    };
    for (const [source, binder] of Object.entries(binders)) {
      app.post(`/${source}`, { bind: [binder] }, (value) => {
        ran.push(source);
        return { content: { value } };
      });
    }
    const ask = (source: string) =>
      client(app).post(`/${source}?q=1`, {
        headers: { 'x-trace': 't-1', cookie: 'theme=dark' },
        body: { n: 1 },
      });
    return { ask, ran };
  };
  const RAW: Record<string, unknown> = {
    header: 't-1',
    cookie: 'dark',
    auth: { user: 'ann' },
    state: 'acme',
    query: { filters: { q: { $eq: '1' } }, sorting: [] },
    payload: { n: 1 },
  };

  it('hands the handler what the validator made of the raw value', async () => {
    const { ask } = await bootWith((value) => ({ checked: value }));
    for (const [source, raw] of Object.entries(RAW)) {
      const { status, body } = await ask(source);
      asserts.assertEquals(
        [status, body],
        [200, { value: { checked: raw } }],
        source,
      );
    }
  });

  it('answers 400 and does not run the handler when the validator refuses', async () => {
    const { ask, ran } = await bootWith(() => {
      throw new RapidError('RAPID_VALIDATION_FAILED');
    });
    for (const source of Object.keys(RAW)) {
      asserts.assertEquals((await ask(source)).status, 400, source);
    }
    asserts.assertEquals(ran, []);
  });
});

describe('payload(Schema, options) — an async schema and an array body', () => {
  it('awaits an async schema under { parse }, its value and its refusal', async () => {
    const app = await boot();
    const Later = {
      parse: async (value: unknown) => {
        await Promise.resolve();
        if ((value as { bad?: boolean }).bad) {
          throw new RapidError('RAPID_VALIDATION_FAILED');
        }
        return { checked: true };
      },
    };
    app.post(
      '/x',
      { bind: [payload(Later, { parse: { api: true, ui: true } })] },
      ({ body }) => ({ content: { body } }),
    );
    const http = client(app);
    asserts.assertEquals((await http.post('/x', { body: {} })).body, {
      body: { checked: true },
    });
    asserts.assertEquals(
      (await http.post('/x', { body: { bad: true } })).status,
      400,
    );
  });

  it('leaves an array body to the schema, whatever the unknown-keys policy', async () => {
    const Note = Guardian.object({ title: Guardian.string().optional() });
    for (const unknown of ['drop', 'reject'] as const) {
      const app = await boot();
      app.post('/x', { bind: [payload(Note, { unknown })] }, (note) => ({
        content: { note },
      }));
      const { status, body } = await client(app).post<
        { details?: { fields: Record<string, string> } }
      >('/x', { body: ['a'] });
      asserts.assertEquals(status, 400, unknown);
      // The schema's own error on the body, not one per array index.
      asserts.assertEquals(
        Object.keys(body.details!.fields),
        ['(root)'],
        unknown,
      );
    }
  });
});

describe('what a bound handler gets and may answer', () => {
  it('clientAddress() is the address the host reports', async () => {
    const app = await boot();
    app.get('/x', { bind: [clientAddress()] }, (address) => ({
      content: { address },
    }));
    const res = await app.fetch(new Request('http://app/x'), {
      remoteAddress: '8.8.8.8',
    });
    asserts.assertEquals(await res.json(), { address: '8.8.8.8' });
  });

  it('content: null is a RAPID_RESPONSE_INVALID', async () => {
    const app = await boot();
    app.get('/x', { bind: [] }, (() => ({ content: null })) as never);
    const { status, body } = await client(app).get<{ code: string }>('/x');
    asserts.assertEquals([status, body.code], [500, 'RAPID_RESPONSE_INVALID']);
  });

  it('a socket command binds auth(), state() and paging()', async () => {
    const app = await Application.initialize({
      name: 'bound-socket-context',
      logger: { handlers: [] },
      server: { port: 0 },
    });
    app.auth({
      authenticate: (ctx) => ({ via: ctx.type }),
      authorize: () => true,
    });
    app.use(async (ctx, next) => {
      (ctx.state as Record<string, unknown>)['tenant'] = 'acme';
      await next();
    });
    app.socket(
      'list',
      { bind: [auth(), state('tenant'), paging()] },
      (identity, tenant, { page, size }) => ({
        content: { identity, tenant, page, size },
      }),
    );
    await withSocket(app, async (call) => {
      asserts.assertEquals(await call('list', { page: 3, limit: 5 }), {
        ok: true,
        content: {
          identity: { via: 'SOCKET' },
          tenant: 'acme',
          page: 3,
          size: 5,
        },
      });
    });
  });

  it('is checked against the types where it is registered', async () => {
    const app = await boot();
    // @ts-expect-error -- a bound handler answers a reply, not a string
    app.get('/a/:id:', { bind: [param('id')] }, (id) => id);
    // @ts-expect-error -- `param` binds a string, in a group too
    app.group('/g').get('/b/:id:', { bind: [param('id')] }, (id: number) => ({
      content: { id },
    }));
  });
});
