/**
 * @fileoverview What a registration accepts: lists of paths, groups, and the
 * mistakes refused at once.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { param } from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { client } from '../testing/mod.ts';
import type {
  RapidHTTPMiddleware,
  RapidLayoutData,
  RapidMiddleware,
} from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';
import { buildOpenApi } from './buildOpenApi.ts';

const boot = () =>
  Application.initialize({
    name: 'registration',
    mode: 'PRODUCTION',
    logger: { handlers: [] },
    server: { requireResponse: false, api: { prefix: '/api' } },
  });

const ok = () => ({ content: 'ok' });

const refused = (call: () => unknown, message: string) => {
  const error = asserts.assertThrows(call, RapidError, message);
  asserts.assertEquals(error.code, 'RAPID_CONFIG');
};

describe('several paths for one route', () => {
  it('serves each, with its own operationId', async () => {
    const app = await boot();
    app.get(['/people', '/:org:/people', '/'], {
      openapi: { operationId: 'list' },
    }, (ctx) => ({ content: ctx.params['org'] ?? 'all' }));
    const http = client(app);
    asserts.assertEquals((await http.get('/people')).text, 'all');
    asserts.assertEquals((await http.get('/acme/people')).text, 'acme');
    asserts.assertEquals(
      app.routes.map(({ path, openapi }) => [path, openapi?.operationId]),
      [
        ['/people', 'list_people'],
        ['/:org:/people', 'list_org_people'],
        ['/', 'list_root'],
      ],
    );
  });

  it('keeps the operationId of a single path as written', async () => {
    const app = await boot();
    app.get(['/people'], { openapi: { operationId: 'list' } }, ok);
    asserts.assertEquals(app.routes[0]!.openapi?.operationId, 'list');
  });

  it('registers none of them when one is wrong', async () => {
    const app = await boot();
    refused(() => app.get([], ok), 'path list is empty');
    refused(() => app.get(['/a', '/a'], ok), "'/a' is listed twice");
    refused(() => app.get(['/a', 'b'], ok), "start with '/'");
    asserts.assertEquals(app.routes, []);
  });
});

describe('group()', () => {
  it('adds its prefix, options and middleware to each route', async () => {
    const app = await boot();
    app.auth({
      authenticate: () => undefined,
      authorize: (_ctx, access) => access === 'staff',
    });
    const seen: string[] = [];
    const note = (name: string): RapidHTTPMiddleware => async (_ctx, next) => {
      seen.push(name);
      await next();
    };
    app.group(
      '/admin',
      {
        access: 'staff',
        version: 'v1',
        openapi: { tags: ['Admin'], security: ['bearerAuth'] },
      },
      note('group'),
    )
      .get(
        '/users/:id:',
        {
          bind: [param('id')],
          openapi: { tags: ['Users'], summary: 'One user' },
        },
        note('route'),
        (id) => ({ content: id }),
      )
      .delete('/users', { access: 'owner', openapi: { security: [] } }, ok);
    const [get, remove] = app.routes;
    asserts.assertEquals(get!.path, '/admin/users/:id:');
    asserts.assertEquals([get!.access, get!.version], ['staff', 'v1']);
    asserts.assertEquals(get!.openapi?.tags, ['Admin', 'Users']);
    asserts.assertEquals(get!.openapi?.security, ['bearerAuth']);
    asserts.assertEquals(get!.openapi?.summary, 'One user');
    asserts.assertEquals(remove!.openapi?.security, []);
    asserts.assertEquals(remove!.openapi?.tags, ['Admin']);

    const http = client(app);
    const headers = { 'x-api-version': 'v1' };
    asserts.assertEquals(
      (await http.get('/admin/users/7', { headers })).text,
      '7',
    );
    asserts.assertEquals(seen, ['group', 'route']);
    asserts.assertEquals(
      (await http.delete('/admin/users', { headers })).status,
      401,
    );
  });

  it('has every verb, and takes a list of prefixes', async () => {
    const app = await boot();
    app.group(['', '/:org:']).get('/x', ok).post('/x', ok).put('/x', ok)
      .patch('/x', ok).delete('/x', ok);
    asserts.assertEquals(
      app.routes.map(({ method, path }) => `${method} ${path}`),
      ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].flatMap((verb) => [
        `${verb} /x`,
        `${verb} /:org:/x`,
      ]),
    );
  });

  it('gives its layout to templated routes only', async () => {
    const app = await boot();
    const layout = template<RapidLayoutData>(({ body }) => html`${body}`);
    const page = template(() => html`x`);
    app.group('', { layout }).get('/data', ok).get(
      '/page',
      { template: page },
      ok,
    ).get('/bare', { template: page, layout: false }, ok);
    asserts.assertEquals(app.routes.map((r) => r.template?.layout), [
      undefined,
      layout,
      false,
    ]);
  });

  it('stays guarded when a route passes access: undefined', async () => {
    const app = await boot();
    app.group('/admin', { access: 'staff' }).get(
      '/x',
      { access: undefined } as never,
      ok,
    );
    asserts.assertEquals(app.routes[0]!.access, 'staff');
  });

  it('joins a prefix that ends in a slash', async () => {
    const app = await boot();
    app.group('/v1/').get('/users', ok);
    asserts.assertEquals(app.routes[0]!.path, '/v1/users');
    asserts.assertEquals((await client(app).get('/v1/users')).status, 200);
  });

  it("records its own path for '/' and for an empty path", async () => {
    const app = await boot();
    app.group('/orgs').get('/', ok).post('', ok);
    app.group('').get('/', ok);
    app.group('/').put('/', ok);
    asserts.assertEquals(app.routes.map((r) => r.path), [
      '/orgs',
      '/orgs',
      '/',
      '/',
    ]);
    const http = client(app);
    asserts.assertEquals((await http.get('/orgs')).status, 200);
    asserts.assertEquals((await http.get('/orgs/')).status, 200);
    refused(() => app.group('/x').get(['', '/'], ok), "'/x' is listed twice");
  });

  it('refuses a path without its slash, naming the prefix', async () => {
    const app = await boot();
    refused(
      () => app.group(['', '/admin']).get('users', ok),
      "route path 'users' must start with '/' to join the prefix '/admin'",
    );
    refused(() => app.group('').get('', ok), "must start with '/'");
    asserts.assertEquals(app.routes, []);
  });

  it('refuses a bad prefix and a middleware nobody called', async () => {
    const app = await boot();
    refused(() => app.group('admin'), "prefix 'admin'");
    refused(() => app.group([]), 'prefix list is empty');
    refused(() => app.group('/a', {} as never, 'x' as never), 'middleware[0]');
  });
});

describe('the middleware of a group', () => {
  it('runs inside the app chain and before the route, and a guard short-circuits', async () => {
    const app = await boot();
    const order: string[] = [];
    const tag = (label: string): RapidMiddleware => (_ctx, next) => {
      order.push(label);
      return next();
    };
    const handler = () => {
      order.push('handler');
      return { content: 'ok' };
    };
    app.use(tag('app'));
    app.group('/admin', tag('group'))
      .get('/a', tag('route'), handler)
      .get('/deny', (ctx) => {
        order.push('deny');
        ctx.response = { status: 403, content: { denied: true } };
        return Promise.resolve();
      }, handler)
      .get('/plain', handler);
    const http = client(app);
    const run = async (path: string) => {
      order.length = 0;
      const { status } = await http.get(path);
      return [status, ...order];
    };
    asserts.assertEquals(await run('/admin/a'), [
      200,
      'app',
      'group',
      'route',
      'handler',
    ]);
    asserts.assertEquals(await run('/admin/deny'), [
      403,
      'app',
      'group',
      'deny',
    ]);
    asserts.assertEquals(await run('/admin/plain'), [
      200,
      'app',
      'group',
      'handler',
    ]);
    // The entries carry the chains: the boot checks and tooling read them.
    asserts.assertEquals(app.routes.map((r) => r.middlewares.length), [
      2,
      2,
      1,
    ]);
  });
});

describe('a chain with something that is not a function', () => {
  it('is refused where it is registered', async () => {
    const app = await boot();
    refused(
      () => app.get('/x', ok as never, 5 as never, ok),
      'GET /x middleware[1] is not a function',
    );
    refused(
      () => app.socket('x', undefined as never, ok),
      "socket 'x' middleware[0]",
    );
    refused(() => app.get('/x', { version: 'v1' } as never), 'handler');
  });
});

describe('access and middleware on several paths', () => {
  /** An app whose callers hold nothing, and a middleware that notes its path. */
  const guarded = async () => {
    const app = await boot();
    app.auth({ authenticate: () => undefined, authorize: () => false });
    const seen: string[] = [];
    const note: RapidHTTPMiddleware = async (ctx, next) => {
      seen.push(ctx.path);
      await next();
    };
    return { app, seen, note, http: client(app) };
  };

  it('guards every path of a list, and every prefix of a group', async () => {
    const { app, http } = await guarded();
    app.get(['/a', '/b', '/c'], { access: 'staff' }, ok);
    app.group(['/x', '/y', '/z'], { access: 'staff' }).get('/own', ok);
    for (const path of ['/a', '/b', '/c', '/x/own', '/y/own', '/z/own']) {
      asserts.assertEquals((await http.get(path)).status, 401, path);
    }
  });

  it('runs the middleware on every path of a list, and under every prefix of a group', async () => {
    const { app, seen, note, http } = await guarded();
    app.get(['/a', '/b', '/c'], note, ok);
    app.group(['/x', '/y', '/z'], note).get('/own', ok);
    const paths = ['/a', '/b', '/c', '/x/own', '/y/own', '/z/own'];
    for (const path of paths) {
      asserts.assertEquals((await http.get(path)).status, 200, path);
    }
    asserts.assertEquals(seen, paths);
  });
});

describe('the options of a registration', () => {
  it('a blank access is refused on a route and on a socket command', async () => {
    const app = await boot();
    for (const access of ['', '  ']) {
      refused(() => app.get('/x', { access }, ok), 'GET /x access must be');
      refused(
        () => app.socket('x', { access }, ok),
        "socket 'x' access must be",
      );
    }
    asserts.assertEquals([app.routes, app.socketCommands], [[], []]);
  });

  it('response wins over openapi.response in the document', async () => {
    const app = await boot();
    app.post('/x', {
      response: { status: 201, body: 'text' },
      openapi: { response: { status: 202, body: 'text' } },
    }, () => ({ status: 201, content: 'made' }));
    const doc = buildOpenApi(app.routes, {}) as {
      paths: Record<string, Record<string, { responses: object }>>;
    };
    const documented = Object.keys(doc.paths['/x']!['post']!.responses);
    asserts.assertEquals(
      [documented.includes('201'), documented.includes('202')],
      [true, false],
    );
  });
});
