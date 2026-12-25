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
import type { RapidHTTPMiddleware, RapidLayoutData } from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';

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

  it('refuses a bad prefix and a middleware nobody called', async () => {
    const app = await boot();
    refused(() => app.group('admin'), "prefix 'admin'");
    refused(() => app.group([]), 'prefix list is empty');
    refused(() => app.group('/a', {} as never, 'x' as never), 'middleware[0]');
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
