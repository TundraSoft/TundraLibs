/**
 * @fileoverview mountModule — a transport-invoked RapidModule method is the
 * PARENT of the invocations it makes (the request's identity reaches a
 * nested `@Use` guard), and a RapidModule cannot be mounted without its
 * runtime.
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Guardian } from '@tundralibs/guardian';
import { Application } from '../Application.ts';
import {
  GET,
  JOB,
  Module,
  param,
  payload,
  POST,
  SOCKET,
} from '../decorators/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidBinder,
  RapidContextResponse,
  RapidHTTPMiddleware,
  RapidMiddleware,
  RapidSurfacePayload,
} from '../types/mod.ts';
import {
  RapidModule,
  type RapidModuleInvokeMiddleware,
  Use,
} from '../modules/mod.ts';
import { extractBind } from './mountModule.ts';

const EVENTS = {};

describe('rapid.utils.mountModule', () => {
  it('a method stacking two verbs on one path gets the verb in its operationId; a single-decoration multi-path method keeps its path-only id', async () => {
    @Module('Items', { prefix: '/items' })
    class Items {
      @GET('/x')
      @POST('/x')
      handle(): RapidContextResponse {
        return { content: {} };
      }
      @GET(['/a', '/b'])
      alias(): RapidContextResponse {
        return { content: {} };
      }
    }
    const app = await Application.initialize({
      name: 'x-verb',
      server: { port: 0 },
    });
    app.module(new Items());
    const ids = app.routes.map((r) =>
      `${r.method} ${r.path} ${r.openapi?.operationId}`
    ).sort();
    asserts.assertEquals(ids, [
      'GET /items/a Items_alias_items_a',
      'GET /items/b Items_alias_items_b',
      'GET /items/x Items_handle_get_items_x',
      'POST /items/x Items_handle_post_items_x',
    ]);
    // OpenAPI requires document-wide uniqueness — no two may collide.
    const only = app.routes.map((r) => r.openapi?.operationId);
    asserts.assertEquals(new Set(only).size, only.length);
  });

  it('a prefix ending in a slash records the path the server actually serves', async () => {
    @Module('A', { prefix: '/api/' })
    class A {
      @GET('/users')
      list(): RapidContextResponse {
        return { content: [] };
      }
    }
    const app = await Application.initialize({
      name: 'x-slash',
      server: { port: 0 },
    });
    app.module(new A());
    asserts.assertEquals(app.routes.map((r) => r.path), ['/api/users']);
    const res = await app.fetch(new Request('http://x/api/users'));
    asserts.assertEquals(res.status, 200);
  });

  it('a collection answers as a bare array, and the paging key becomes headers — page/size from the resolved window, total only when counted', async () => {
    @Module('Posts', { prefix: '/posts' })
    class Posts {
      @GET('/')
      list(): RapidContextResponse {
        // Only what the handler alone knows.
        return { content: [{ id: 'a' }, { id: 'b' }], paging: { total: 137 } };
      }
      @GET('/uncounted')
      uncounted(): RapidContextResponse {
        return { content: [], paging: {} };
      }
      @GET('/plain')
      plain(): RapidContextResponse {
        return { content: [{ id: 'a' }] };
      }
    }
    const app = await Application.initialize({
      name: 'x-paging',
      server: { port: 0 },
    });
    app.module(new Posts());

    const res = await app.fetch(
      new Request('http://x/posts/?page=2&limit=25'),
    );
    // The BODY is the collection — no envelope around it.
    asserts.assertEquals(await res.json(), [{ id: 'a' }, { id: 'b' }]);
    asserts.assertEquals(res.headers.get('x-page-number'), '2');
    asserts.assertEquals(res.headers.get('x-page-size'), '25');
    asserts.assertEquals(res.headers.get('x-total-rows'), '137');

    // No count → no total header at all. Absent is a different fact from
    // zero, so it must not be reported as 0.
    const none = await app.fetch(new Request('http://x/posts/uncounted'));
    asserts.assertEquals(none.headers.get('x-total-rows'), null);
    asserts.assertEquals(none.headers.get('x-page-number'), '1');

    // No paging key → none of the three headers.
    const plain = await app.fetch(new Request('http://x/posts/plain'));
    asserts.assertEquals(plain.headers.get('x-page-number'), null);
    asserts.assertEquals(plain.headers.get('x-page-size'), null);
  });

  it('an explicit page/size in the reply overrides the request window', async () => {
    @Module('Posts', { prefix: '/posts' })
    class Posts {
      @GET('/')
      list(): RapidContextResponse {
        // The handler clamped to the last real page.
        return { content: [], paging: { page: 3, size: 5, total: 11 } };
      }
    }
    const app = await Application.initialize({
      name: 'x-paging-override',
      server: { port: 0 },
    });
    app.module(new Posts());
    const res = await app.fetch(new Request('http://x/posts/?page=99'));
    asserts.assertEquals(res.headers.get('x-page-number'), '3');
    asserts.assertEquals(res.headers.get('x-page-size'), '5');
    asserts.assertEquals(res.headers.get('x-total-rows'), '11');
  });

  it('the configured header names are the ones written, and an illegal name fails at boot', async () => {
    @Module('Posts', { prefix: '/posts' })
    class Posts {
      @GET('/')
      list(): RapidContextResponse {
        return { content: [], paging: { total: 4 } };
      }
    }
    const app = await Application.initialize({
      name: 'x-paging-names',
      server: {
        port: 0,
        paging: {
          pageHeader: 'x-pg',
          sizeHeader: 'x-sz',
          totalHeader: 'x-tot',
        },
      },
    });
    app.module(new Posts());
    const res = await app.fetch(new Request('http://x/posts/'));
    asserts.assertEquals(res.headers.get('x-tot'), '4');
    asserts.assertEquals(res.headers.get('x-pg'), '1');
    asserts.assertEquals(res.headers.get('x-total-rows'), null);

    await asserts.assertRejects(
      () =>
        Application.initialize({
          name: 'x-bad-header',
          server: { port: 0, paging: { totalHeader: 'not a header' } },
        }),
      RapidError,
      'must be a valid HTTP header name',
    );
  });

  it('prefixes × paths: one declaration mounts the whole cross product, and every operationId stays unique', async () => {
    @Module('Users', { prefix: ['', '/:orgCode:'] })
    class Users {
      @GET('/users')
      list(): RapidContextResponse {
        return { content: { scope: 'list' } };
      }
      @GET(['/users/:id:', '/u/:id:'], { bind: [param('id')] })
      one(id: string): RapidContextResponse {
        return { content: { id } };
      }
    }
    const app = await Application.initialize({
      name: 'x-multi',
      server: { port: 0 },
    });
    app.module(new Users());

    asserts.assertEquals(
      app.routes.map((r) => `${r.method} ${r.path}`).sort(),
      [
        'GET /:orgCode:/u/:id:',
        'GET /:orgCode:/users',
        'GET /:orgCode:/users/:id:',
        'GET /u/:id:',
        'GET /users',
        'GET /users/:id:',
      ],
    );

    // OpenAPI requires operationId to be unique across the document; one
    // method serving six paths must not repeat one id six times.
    const ids = app.routes.map((r) => r.openapi?.operationId);
    asserts.assertEquals(ids.filter((id) => id === undefined).length, 0);
    asserts.assertEquals(new Set(ids).size, ids.length);
    asserts.assert(
      ids.includes('Users_list_orgCode_users'),
      `expected a path-derived id, got ${JSON.stringify(ids)}`,
    );

    // Both shapes actually serve, with the tenant param present only on
    // the prefixed one.
    const plain = await app.fetch(new Request('http://x/users/7'));
    asserts.assertEquals(await plain.json(), { id: '7' });
    const scoped = await app.fetch(new Request('http://x/acme/u/7'));
    asserts.assertEquals(await scoped.json(), { id: '7' });
  });

  it('a SINGLE-path route keeps its plain operationId — disambiguation applies only when a method serves several', async () => {
    @Module('Solo', { prefix: '/solo' })
    class Solo {
      @GET('/one')
      one(): RapidContextResponse {
        return { content: {} };
      }
    }
    const app = await Application.initialize({
      name: 'x-solo',
      server: { port: 0 },
    });
    app.module(new Solo());
    asserts.assertEquals(app.routes[0]?.openapi?.operationId, 'Solo_one');
  });

  it('this.invoke() from a route method inherits the request identity — an auth-aware @Use guard sees ctx.auth', async () => {
    let seen: { auth?: Record<string, unknown>; requestId: string } | undefined;
    const observe: RapidModuleInvokeMiddleware = (ctx, next) => {
      seen = { auth: ctx.auth, requestId: ctx.requestId };
      return next();
    };
    class Orders extends RapidModule<typeof EVENTS> {
      readonly name = 'Orders';
      readonly namespace = 'shop';
      protected readonly events = EVENTS;
      @Use(observe)
      create(n: number) {
        return { id: n };
      }
    }
    class Shop extends RapidModule<typeof EVENTS> {
      readonly name = 'Shop';
      readonly namespace = 'shop';
      protected readonly events = EVENTS;
      @GET('/buy')
      async buy() {
        const out = await this.invoke(Orders, 'create', [1]);
        return { content: { status: out.status } };
      }
    }
    const app = await Application.initialize({
      name: 'invoke-seed',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.auth({
      authenticate: () => ({ role: 'admin' }),
      authorize: () => true,
    });
    await app.modules({ modules: [{ Orders, Shop }] });
    const res = await app.fetch(
      new Request('http://app/buy', { headers: { 'x-request-id': 'req-7' } }),
    );
    asserts.assertEquals(await res.json(), { status: 200 });
    asserts.assertEquals(seen, { auth: { role: 'admin' }, requestId: 'req-7' });
    await app.stop();
  });

  it('app.module(new RapidModuleSubclass()) is a loud config error — the runtime that hosts @On/log/emit is missing', async () => {
    class Lone extends RapidModule<typeof EVENTS> {
      readonly name = 'Lone';
      readonly namespace = 'x';
      protected readonly events = EVENTS;
      @GET('/lone')
      get() {
        return { content: 'x' };
      }
    }
    const app = await Application.initialize({
      name: 'lone',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    asserts.assertThrows(
      () => app.module(new Lone()),
      RapidError,
      'app.modules()',
    );
    await app.stop();
  });
});

describe('rapid.utils.mountModule — binders off HTTP', () => {
  it('param() without a validator rejects a non-string on a JOB (typed string, delivered JSON otherwise)', async () => {
    class Jobs extends RapidModule<typeof EVENTS> {
      readonly name = 'Jobs';
      readonly namespace = 'ops';
      protected readonly events = EVENTS;
      @JOB('j', '0 6 * * *', { bind: [param('id')] })
      run(id: string) {
        return { content: { len: id.length } };
      }
    }
    const app = await Application.initialize({
      name: 'param-job',
      server: { enabled: false },
      logger: { handlers: [] },
    });
    await app.modules({ modules: [{ Jobs }] });
    const ok = await app.triggerJob('ops.j', { id: 'abc' });
    asserts.assertEquals(ok.status, 200);
    const bad = await app.triggerJob('ops.j', { id: { $gt: '' } });
    asserts.assertEquals(bad.status, 400);
    asserts.assertEquals(
      (bad.content as Record<string, unknown>).code,
      'RAPID_VALIDATION_FAILED',
    );
    await app.stop();
  });
});

describe('rapid.utils.mountModule — payload(Schema, { unknown })', () => {
  const Note = {
    parse: (v: unknown) => v as { title: string },
    toOpenAPI: () => ({
      type: 'object',
      properties: { title: { type: 'string' } },
    }),
  };

  it("per surface: the page form's extra keys are dropped, the API's are rejected by name", async () => {
    @Module('Notes', { prefix: '/notes' })
    class Notes {
      @POST('/', {
        bind: [payload(Note, { unknown: { api: 'reject', ui: 'drop' } })],
      })
      create(body: { title: string }): RapidContextResponse {
        return { content: body, status: 201 };
      }
    }
    const app = await Application.initialize({
      name: 'payload-unknown',
      server: { port: 0, api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    app.module(new Notes());
    const ui = await app.fetch(
      new Request('http://app/notes/', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: 'title=hi&_csrf=t&extra=1',
      }),
    );
    asserts.assertEquals(ui.status, 201);
    asserts.assertEquals(await ui.json(), { title: 'hi' });
    const api = await app.fetch(
      new Request('http://app/api/notes/', {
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
      new Request('http://app/api/notes/', {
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

describe('rapid.utils.mountModule — payload(Schema, { parse })', () => {
  const Group = Guardian.object({
    name: Guardian.string(),
    perms: Guardian.array(Guardian.string()).optional(),
  });
  type GroupBody = { name: string; perms?: string[] };

  it('parses on the API and hands the page its raw body, after unknown keys are handled', async () => {
    @Module('Groups', { prefix: '/groups' })
    class Groups {
      @POST('/', {
        bind: [
          payload(Group, {
            parse: { api: true, ui: false },
            unknown: { api: 'reject', ui: 'drop' },
          }),
        ],
      })
      create(
        input: RapidSurfacePayload<GroupBody, unknown>,
      ): RapidContextResponse {
        return { content: input, status: 201 };
      }
    }
    const app = await Application.initialize({
      name: 'payload-parse',
      server: { port: 0, api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    app.module(new Groups());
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
      '/groups/',
      'application/x-www-form-urlencoded',
      'name=Ops&perms=Links:VIEW&_csrf=t',
    );
    asserts.assertEquals(page.status, 201);
    asserts.assertEquals(await page.json(), {
      surface: 'ui',
      body: { name: 'Ops', perms: 'Links:VIEW' },
    });
    const refused = await post(
      '/api/groups/',
      'application/json',
      JSON.stringify({ name: 'Ops', perms: 'Links:VIEW' }),
    );
    asserts.assertEquals(refused.status, 400);
    const error = await refused.json();
    asserts.assertEquals(error.code, 'RAPID_VALIDATION_FAILED');
    asserts.assertEquals(Object.keys(error.details.fields), ['perms']);
    const api = await post(
      '/api/groups/',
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
    const typed: RapidSurfacePayload<{ title: string }, { title: string }> =
      {} as Bound;
    asserts.assertEquals(title({ surface: 'api', body: { title: 'x' } }), 'x');
    asserts.assert(typed);
    asserts.assertThrows(
      () => payload(Note, { parse: { api: true } as never }),
      RapidError,
      'takes { api, ui } of booleans',
    );
  });
});

describe('rapid.utils.mountModule.middleware', () => {
  const make = () =>
    Application.initialize({
      name: 'route-mw',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });

  it('@Module middleware runs before @GET middleware, both inside the app onion; a guard short-circuits', async () => {
    const order: string[] = [];
    const tag = (label: string): RapidMiddleware => (_ctx, next) => {
      order.push(label);
      return next();
    };
    const deny: RapidHTTPMiddleware = (ctx, _next): Promise<void> => {
      order.push('deny');
      ctx.response = { status: 403, content: { denied: true } };
      return Promise.resolve();
    };
    @Module('Admin', { prefix: '/admin', middleware: [tag('module')] })
    class Admin {
      @GET('/a', { middleware: [tag('route')] })
      a(): RapidContextResponse {
        order.push('handler');
        return { content: { ok: true } };
      }
      @GET('/deny', { middleware: [deny] })
      denied(): RapidContextResponse {
        order.push('handler');
        return { content: { ok: true } };
      }
      @GET('/plain')
      plain(): RapidContextResponse {
        order.push('handler');
        return { content: { ok: true } };
      }
    }
    const app = await make();
    app.use(tag('app'));
    app.module(new Admin());
    const ok = await app.fetch(new Request('http://app/admin/a'));
    asserts.assertEquals(ok.status, 200);
    await ok.body?.cancel();
    asserts.assertEquals(order, ['app', 'module', 'route', 'handler']);

    order.length = 0;
    const denied = await app.fetch(new Request('http://app/admin/deny'));
    asserts.assertEquals(denied.status, 403);
    asserts.assertEquals(await denied.json(), { denied: true });
    asserts.assertEquals(order, ['app', 'module', 'deny']);

    order.length = 0;
    await (await app.fetch(new Request('http://app/admin/plain'))).body
      ?.cancel();
    asserts.assertEquals(order, ['app', 'module', 'handler']);
    // The route entries carry the chains — the SHARE-mode boot check and
    // tooling read them there.
    const entry = app.routes.find((r) => r.path === '/admin/a');
    asserts.assertEquals(entry?.middlewares.length, 2);
    asserts.assertEquals(
      app.routes.find((r) => r.path === '/admin/plain')?.middlewares.length,
      1,
    );
    await app.stop();
  });

  it('@SOCKET middleware is registered after the module chain; @JOB takes none', async () => {
    const noop: RapidMiddleware = (_ctx, next) => next();
    @Module('Ops', { namespace: 'ops', middleware: [noop] })
    class Ops {
      @SOCKET('ping', { middleware: [noop, noop] })
      ping(): RapidContextResponse {
        return { content: 'pong' };
      }
      @JOB('tick', '* * * * *')
      tick(): RapidContextResponse {
        return { content: 'tock' };
      }
    }
    const app = await make();
    app.module(new Ops());
    const command = app.socketCommands.find((c) => c.command === 'ops.ping');
    asserts.assertEquals(command?.middlewares.length, 3);
    asserts.assert(app.jobs.some((j) => j.name === 'ops.tick'));
    await app.stop();
  });

  it('a non-function middleware entry is RAPID_CONFIG at decoration time, naming the decorator and index', () => {
    const bad = ['nope'] as never;
    const atRoute = asserts.assertThrows(
      () => {
        class X {
          @GET('/x', { middleware: bad })
          x(): RapidContextResponse {
            return { content: 'x' };
          }
        }
        return X;
      },
      RapidError,
      '@GET middleware[0] is not a function',
    );
    asserts.assertEquals(atRoute.code, 'RAPID_CONFIG');
    asserts.assertThrows(
      () => {
        @Module('Y', { middleware: bad })
        class Y {
          @GET('/y')
          y(): RapidContextResponse {
            return { content: 'x' };
          }
        }
        return Y;
      },
      RapidError,
      '@Module middleware[0]',
    );
    asserts.assertThrows(
      () => {
        class Z {
          @SOCKET('z', { middleware: bad })
          z(): RapidContextResponse {
            return { content: 'x' };
          }
        }
        return Z;
      },
      RapidError,
      '@SOCKET middleware[0]',
    );
  });
});
