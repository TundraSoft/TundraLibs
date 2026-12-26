/**
 * @fileoverview The ready-made endpoints + the metrics recording behind
 * them + the OpenAPI assembler — over app.fetch.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import {
  docs,
  DocsAuth,
  DocsReference,
  health,
  metrics,
  openapi,
  type OpenApiSecuritySchemes,
  type OpenApiServer,
  ready,
} from './mod.ts';
import { mountedDocumentOptions } from './openapi.ts';
import { header, payload } from '../binders/mod.ts';
import type { RapidRouteOptions } from '../types/mod.ts';
import { assertSecuritySchemes, buildOpenApi } from '../utils/mod.ts';
import { html, render, template } from '../ui/mod.ts';
import { RapidError } from '../errors/mod.ts';

const make = (metricsOn = false) =>
  Application.initialize({
    name: 'endpoints-test',
    mode: 'DEVELOPMENT',
    server: {
      port: 0,
      hostname: '127.0.0.1',
      metrics: metricsOn,
      requireResponse: false,
    },
    logger: { handlers: [] },
    uploads: { path: '/tmp/rapid-endpoints-test' },
  });

describe('rapid.endpoints', () => {
  it('metrics(): 503 when off; Prometheus text once server.metrics records traffic', async () => {
    const off = await make(false);
    off.get('/metrics', metrics());
    asserts.assertEquals(
      (await off.fetch(new Request('http://app/metrics'))).status,
      503,
    );
    await off.stop();

    const on = await make(true);
    on.get('/hello', () => ({ content: 'hi' }));
    on.get('/metrics', metrics());
    await on.fetch(new Request('http://app/hello')); // record one request
    const r = await on.fetch(new Request('http://app/metrics'));
    asserts.assertEquals(r.status, 200);
    asserts.assertStringIncludes(
      r.headers.get('content-type') ?? '',
      'text/plain',
    );
    const body = await r.text();
    asserts.assertStringIncludes(body, 'rapid_requests_total');
    asserts.assertStringIncludes(body, 'transport="HTTP"');
    await on.stop();
  });

  it('metrics({ format: json }) returns the JSON collection', async () => {
    const app = await make(true);
    app.get('/x', () => ({ content: 'x' }));
    app.get('/metrics', metrics({ format: 'json' }));
    await app.fetch(new Request('http://app/x'));
    const body = await (await app.fetch(new Request('http://app/metrics')))
      .json();
    asserts.assert(typeof body === 'object' && body !== null);
    await app.stop();
  });

  it('ready(): 200 ready; 503 unhealthy when the check throws; 503 draining once stop() began', async () => {
    const app = await make();
    app.get('/readyz', ready());
    app.get(
      '/readyz-db',
      ready({
        check: () => {
          throw new Error('db down');
        },
      }),
    );
    const ok = await (await app.fetch(new Request('http://app/readyz')))
      .json();
    asserts.assertEquals(ok, { status: 'ready', instance: app.instanceId });
    const bad = await app.fetch(new Request('http://app/readyz-db'));
    asserts.assertEquals(bad.status, 503);
    asserts.assertEquals(await bad.json(), { status: 'unhealthy' });
    asserts.assertEquals(app.stopping, false);
    const stopping = app.stop();
    asserts.assertEquals(app.stopping, true);
    const draining = await app.fetch(new Request('http://app/readyz'));
    asserts.assertEquals(draining.status, 503);
    asserts.assertEquals(await draining.json(), { status: 'draining' });
    await stopping;
    asserts.assertEquals(app.stopping, false);
  });

  it('health(): 200 ok with the instance id; 503 when the check throws', async () => {
    const app = await make();
    app.get('/healthz', health());
    app.get(
      '/ready',
      health({
        check: () => {
          throw new Error('db down');
        },
      }),
    );
    const ok = await (await app.fetch(new Request('http://app/healthz')))
      .json();
    asserts.assertEquals(ok.status, 'ok');
    asserts.assertEquals(ok.instance, app.instanceId);
    const bad = await app.fetch(new Request('http://app/ready'));
    asserts.assertEquals(bad.status, 503);
    const badBody = await bad.json();
    asserts.assertEquals(badBody.status, 'unhealthy');
    // The check's error message must NOT leak to the client (it can carry
    // DSNs/hostnames/creds); it is logged server-side instead.
    asserts.assertEquals(badBody.reason, undefined);
    await app.stop();
  });

  it('buildOpenApi assembles paths, converts params, refs the error envelope', () => {
    const doc = buildOpenApi([
      {
        method: 'GET',
        path: '/posts/:id:',
        middlewares: [],
        handler: () => ({}),
        version: 'v1',
        openapi: { description: 'One post' },
      },
      {
        method: 'POST',
        path: '/posts',
        middlewares: [],
        handler: () => ({}),
        openapi: { binds: [{ source: 'payload' }] },
      },
    ] as never, { info: { title: 'Blog', version: '2.0.0' } });
    asserts.assertEquals(doc.openapi, '3.0.3');
    asserts.assertEquals((doc.info as { title: string }).title, 'Blog');
    const paths = doc.paths as Record<
      string,
      Record<string, { description?: string; parameters?: unknown[] }>
    >;
    asserts.assert('/posts/{id}' in paths); // :id: → {id}
    // `description` is the long-form field; `summary` is its own option.
    asserts.assertEquals(paths['/posts/{id}']!.get!.description, 'One post');
    asserts.assert(
      (paths['/posts/{id}']!.get!.parameters as { name: string }[]).some((p) =>
        p.name === 'id'
      ),
    );
    asserts.assert('requestBody' in (paths['/posts']!.post as object)); // payload bind
    const schemas =
      (doc.components as { schemas: Record<string, unknown> }).schemas;
    asserts.assert('RapidError' in schemas);
  });

  it('a param(name, Schema) binder documents the path parameter with its toOpenAPI()', () => {
    const Code = {
      parse: (v: unknown) => v,
      toOpenAPI: () => ({ type: 'string', pattern: '^[A-Z]+$' }),
    };
    const doc = buildOpenApi([
      {
        method: 'GET',
        path: '/orgs/:code:/items/:id:',
        middlewares: [],
        handler: () => ({}),
        openapi: { binds: [{ source: 'param', name: 'code', schema: Code }] },
      },
    ] as never, {});
    const params = (doc.paths as Record<
      string,
      Record<string, { parameters: { name: string; schema: unknown }[] }>
    >)[
      '/orgs/{code}/items/{id}'
    ]!.get!.parameters;
    asserts.assertEquals(params.find((p) => p.name === 'code')!.schema, {
      type: 'string',
      pattern: '^[A-Z]+$',
    });
    asserts.assertEquals(params.find((p) => p.name === 'id')!.schema, {
      type: 'string',
    });
  });

  it('openapi() endpoint serves the doc; expose gates by mode', async () => {
    const app = await make();
    app.get('/posts', () => ({ content: { rows: [] } }));
    app.get(
      '/openapi.json',
      openapi({ servers: [{ url: 'https://api.example.com' }] }),
    );
    app.get('/hidden.json', openapi({ expose: 'PRODUCTION' })); // app is DEVELOPMENT by default
    const doc = await (await app.fetch(new Request('http://app/openapi.json')))
      .json();
    asserts.assertEquals(doc.openapi, '3.0.3');
    asserts.assert('/posts' in doc.paths);
    asserts.assertEquals(doc.servers[0].url, 'https://api.example.com');
    const hidden = await app.fetch(new Request('http://app/hidden.json'));
    asserts.assertEquals(hidden.status, 404);
    const body = await hidden.json();
    asserts.assertEquals(body.code, 'RAPID_NOT_FOUND');
    asserts.assertEquals(typeof body.requestId, 'string');
    await app.stop();
  });

  it("filter: 'access' cuts the document per viewer through the auth binding; a function filter decides itself; the cached document is never modified", async () => {
    const app = await make();
    app.auth({
      authenticate: (ctx) =>
        ctx.type === 'HTTP' && ctx.headers.get('x-user') !== null
          ? { role: ctx.headers.get('x-user') }
          : undefined,
      authorize: (ctx, access) =>
        access === 'signed-in'
          ? ctx.auth !== undefined
          : (ctx.auth as { role?: string } | undefined)?.role === access,
    });
    app.get('/open', () => ({ content: {} }));
    app.get('/mine', { access: 'signed-in' }, () => ({ content: {} }));
    app.get('/admin', { access: 'admin' }, () => ({ content: {} }));
    app.post('/admin', { access: 'admin' }, () => ({ content: {} }));
    app.get('/openapi.json', openapi({ expose: 'ALL', filter: 'access' }));
    app.get(
      '/reads.json',
      openapi({ expose: 'ALL', filter: (op) => op.method === 'GET' }),
    );
    const pathsFor = async (path: string, user?: string) => {
      const doc = await (await app.fetch(
        new Request(`http://app${path}`, {
          headers: user === undefined ? {} : { 'x-user': user },
        }),
      )).json();
      return Object.entries(doc.paths as Record<string, object>).map((
        [p, item],
      ) => `${p}:${Object.keys(item).sort().join(',')}`).sort();
    };
    // The admin first, so the full document sits in the cache before
    // the anonymous cut is taken from it.
    asserts.assertEquals(await pathsFor('/openapi.json', 'admin'), [
      '/admin:get,post',
      '/mine:get',
      '/open:get',
      '/openapi.json:get',
      '/reads.json:get',
    ]);
    asserts.assertEquals(await pathsFor('/openapi.json'), [
      '/open:get',
      '/openapi.json:get',
      '/reads.json:get',
    ]);
    asserts.assertEquals(await pathsFor('/openapi.json', 'member'), [
      '/mine:get',
      '/open:get',
      '/openapi.json:get',
      '/reads.json:get',
    ]);
    asserts.assertEquals(await pathsFor('/openapi.json', 'admin'), [
      '/admin:get,post',
      '/mine:get',
      '/open:get',
      '/openapi.json:get',
      '/reads.json:get',
    ]);
    asserts.assertEquals(
      (await pathsFor('/reads.json')).find((p) => p.startsWith('/admin')),
      '/admin:get',
    );
    await app.stop();

    const unbound = await make();
    unbound.get('/x', () => ({ content: {} }));
    unbound.get('/openapi.json', openapi({ filter: 'access' }));
    const res = await unbound.fetch(new Request('http://app/openapi.json'));
    asserts.assertEquals(res.status, 500);
    asserts.assertEquals((await res.json()).code, 'RAPID_CONFIG');
    await unbound.stop();
  });

  it('filter: drops the tags, tag groups and composed parts only hidden operations used', async () => {
    const app = await make();
    app.auth({
      authenticate: () => undefined,
      authorize: () => false,
    });
    const reply = () => ({ content: {} });
    app.group('/shop', {
      openapi: {
        module: { name: 'shop', namespace: 'public', description: 'Shop' },
      },
    }).get('/items', reply);
    app.group('/fraud', {
      openapi: {
        module: { name: 'fraud', namespace: 'internal', description: 'Secret' },
      },
    }).get('/:id:', { access: 'admin' }, reply);
    app.get('/audit', {
      access: 'admin',
      openapi: { tags: ['audit'], module: { namespace: 'public' } },
    }, reply);
    app.get('/page/:id:', {
      compose: { items: '/shop/items', fraud: '/fraud/:id:' },
      openapi: { tags: [] },
    }, reply);
    app.get('/only/:id:', {
      compose: { fraud: { route: '/fraud/:id:' } },
      openapi: { tags: [] },
    }, reply);
    app.get('/openapi.json', openapi({ expose: 'ALL', filter: 'access' }));
    app.get('/all.json', openapi({ expose: 'ALL' }));
    const read = async (path: string) =>
      await (await app.fetch(new Request(`http://app${path}`))).json();
    try {
      const doc = await read('/openapi.json');
      asserts.assertEquals(doc.tags, [{ name: 'shop', description: 'Shop' }]);
      asserts.assertEquals(doc['x-tagGroups'], [
        { name: 'public', tags: ['shop'] },
      ]);
      asserts.assertEquals(doc.paths['/page/{id}'].get['x-compose'], {
        items: { route: '/shop/items' },
      });
      asserts.assertEquals('x-compose' in doc.paths['/only/{id}'].get, false);
      // The shared cached document keeps everything.
      const all = await read('/all.json');
      asserts.assertEquals(all.tags.length, 3);
      asserts.assertEquals(
        Object.keys(all.paths['/page/{id}'].get['x-compose']),
        ['items', 'fraud'],
      );
    } finally {
      await app.stop();
    }
  });

  it('documents inputs from `bind` alone — an authored openapi.binds is overwritten', async () => {
    const app = await make();
    const authored: RapidRouteOptions['openapi'] = {
      // @ts-expect-error: `binds` is not part of the public option
      binds: [header('x-ghost'), payload()],
    };
    const reply = () => ({ content: {} });
    app.post('/plain', { openapi: authored }, reply);
    app.group('/group', { openapi: authored })
      .get('/bound', { bind: [header('x-real')] }, reply);
    app.get('/openapi.json', openapi({ expose: 'ALL' }));
    try {
      const doc = await (await app.fetch(
        new Request('http://app/openapi.json'),
      )).json();
      const plain = doc.paths['/plain'].post;
      asserts.assertEquals(plain.parameters, undefined);
      asserts.assertEquals(plain.requestBody, undefined);
      asserts.assertEquals(
        doc.paths['/group/bound'].get.parameters.map((
          p: { name: string },
        ) => p.name),
        ['x-real'],
      );
    } finally {
      await app.stop();
    }
  });

  it('openapi(): ?version filters per version, plain serves all, cache-hit is byte-identical', async () => {
    const app = await make();
    app.route('GET', '/v1/thing', { version: 'v1' }, () => ({ content: {} }));
    app.route('GET', '/v2/thing', { version: 'v2' }, () => ({ content: {} }));
    app.get('/openapi.json', openapi());
    const get = (q = '') =>
      app.fetch(new Request(`http://app/openapi.json${q}`));

    const v2 = await (await get('?version=v2')).json();
    asserts.assertEquals(v2.openapi, '3.0.3');
    asserts.assert('/v2/thing' in v2.paths, 'v2 route present');
    asserts.assert(!('/v1/thing' in v2.paths), 'v1 route filtered out');

    // Second identical request hits the per-version cache — same bytes.
    const v2Again = await (await get('?version=v2')).text();
    asserts.assertEquals(JSON.stringify(v2), v2Again);

    const v1 = await (await get('?version=v1')).json();
    asserts.assertEquals(v1.openapi, '3.0.3');
    asserts.assert('/v1/thing' in v1.paths, 'v1 route present');
    asserts.assert(!('/v2/thing' in v1.paths), 'v2 route filtered out');

    const all = await (await get()).json();
    asserts.assertEquals(all.openapi, '3.0.3');
    asserts.assert('/v1/thing' in all.paths && '/v2/thing' in all.paths);

    // An unknown version must not crash and still yields a valid doc.
    const unknown = await get('?version=nope');
    asserts.assertEquals(unknown.status, 200);
    asserts.assertEquals((await unknown.json()).openapi, '3.0.3');
    await app.stop();
  });
});

describe('rapid.endpoints.securitySchemes', () => {
  const valid: OpenApiSecuritySchemes = {
    bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    basic: { type: 'http', scheme: 'basic' },
    apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    oauth: {
      type: 'oauth2',
      flows: {
        authorizationCode: {
          authorizationUrl: 'https://idp.example.com/authorize',
          tokenUrl: 'https://idp.example.com/token',
          scopes: { read: 'Read' },
        },
      },
    },
    oidc: {
      type: 'openIdConnect',
      openIdConnectUrl:
        'https://idp.example.com/.well-known/openid-configuration',
    },
  };

  it('accepts every spec kind and merges them over bearerAuth in the document', () => {
    assertSecuritySchemes(valid);
    const doc = buildOpenApi([], { securitySchemes: valid }) as {
      components: { securitySchemes: Record<string, unknown> };
    };
    asserts.assertEquals(
      Object.keys(doc.components.securitySchemes).sort(),
      ['apiKey', 'basic', 'bearerAuth', 'oauth', 'oidc'],
    );
  });

  it('rejects a bad key, an unknown type, and each kind missing its required field (RAPID_CONFIG)', async () => {
    const bad: [string, unknown][] = [
      ['bad key', { 'my key': { type: 'http', scheme: 'bearer' } }],
      ['unknown type', { x: { type: 'mutual-tls' } }],
      ['http without scheme', { x: { type: 'http' } }],
      ['apiKey without name', { x: { type: 'apiKey', in: 'header' } }],
      ['apiKey bad in', { x: { type: 'apiKey', in: 'body', name: 'k' } }],
      ['oauth2 no flows', { x: { type: 'oauth2', flows: {} } }],
      ['oauth2 unknown flow', {
        x: { type: 'oauth2', flows: { device: { scopes: {} } } },
      }],
      ['oauth2 missing tokenUrl', {
        x: { type: 'oauth2', flows: { password: { scopes: {} } } },
      }],
      ['oauth2 bad url', {
        x: {
          type: 'oauth2',
          flows: { implicit: { authorizationUrl: 'nope', scopes: {} } },
        },
      }],
      ['oidc bad url', { x: { type: 'openIdConnect', openIdConnectUrl: '/' } }],
    ];
    for (const [label, schemes] of bad) {
      const error = asserts.assertThrows(
        () => openapi({ securitySchemes: schemes as OpenApiSecuritySchemes }),
        RapidError,
        undefined,
        label,
      );
      asserts.assertEquals(error.code, 'RAPID_CONFIG', label);
      asserts.assertStringIncludes(error.message, 'openapi()', label);
    }
    const app = await make();
    const viaDocs = asserts.assertThrows(
      () =>
        docs(app, {
          securitySchemes: {
            x: { type: 'http' },
          } as unknown as OpenApiSecuritySchemes,
        }),
      RapidError,
    );
    asserts.assertStringIncludes(viaDocs.message, 'docs()');
    await app.stop();
  });
});

describe('rapid.endpoints.docs', () => {
  const secured = async (extra: Record<string, unknown> = {}) => {
    const app = await Application.initialize({
      name: 'docs-test',
      mode: 'DEVELOPMENT',
      server: { port: 0, hostname: '127.0.0.1', requireResponse: false },
      logger: { handlers: [] },
      ...extra,
    });
    app.route(
      'GET',
      '/posts/:id:',
      {
        openapi: {
          summary: 'One post',
          security: ['bearerAuth'],
          tags: ['Posts'],
        },
      },
      () => ({ content: {} }),
    );
    app.post('/posts', () => ({ content: {} }));
    return app;
  };
  const page = async (
    app: Application,
    path = '/docs',
  ): Promise<
    { status: number; body: string; flat: string; type: string }
  > => {
    const r = await app.fetch(new Request(`http://app${path}`));
    const body = await r.text();
    return {
      status: r.status,
      body,
      // The formatter breaks long tags across lines — compare collapsed.
      flat: body.replace(/\s+/g, ' '),
      type: r.headers.get('content-type') ?? '',
    };
  };

  it('default: a standalone HTML reference — nav, tagged operations, params, badges, schema anchors; no try-it', async () => {
    const app = await secured();
    docs(app, { spec: '/openapi.json' });
    const { status, body, flat, type } = await page(app);
    asserts.assertEquals(status, 200);
    asserts.assertStringIncludes(type, 'text/html');
    asserts.assert(body.startsWith('<!doctype html>'), 'full document');
    asserts.assertStringIncludes(flat, '<title>docs-test API</title>');
    asserts.assertStringIncludes(flat, 'id="tag-posts"');
    asserts.assertStringIncludes(flat, 'id="op-get-posts-id"');
    asserts.assertStringIncludes(flat, '<code>/posts/{id}</code>');
    asserts.assertStringIncludes(flat, 'One post');
    asserts.assertStringIncludes(flat, 'docs-secured">bearerAuth<');
    asserts.assertStringIncludes(flat, 'href="#schema-rapiderror"');
    asserts.assertStringIncludes(flat, 'id="schema-rapiderror"');
    asserts.assertStringIncludes(flat, 'href="/openapi.json"');
    asserts.assert(!flat.includes('data-path="/docs"'), 'not self-listed');
    asserts.assert(!body.includes('data-docs-try'), 'try-it is opt-in');
    asserts.assert(!body.includes('/__rapid/docs.js'));
    // The script route is not registered when try-it is off.
    asserts.assertEquals(
      (await app.fetch(new Request('http://app/__rapid/docs.js'))).status,
      404,
    );
    await app.stop();
  });

  it('try-it sends a stored credential to a secured and to an undeclared operation, never to a public one', async () => {
    const app = await secured();
    app.route(
      'GET',
      '/open',
      { openapi: { security: [] } },
      () => ({ content: {} }),
    );
    docs(app, { tryIt: true });
    const { flat } = await page(app);
    const form = (path: string): string =>
      flat.match(new RegExp(`<form[^>]*data-path="${path}"[^>]*>`))?.[0] ?? '';
    asserts.assertStringIncludes(form('/open'), ' data-public');
    asserts.assertEquals(form('/posts').includes('data-public'), false);
    asserts.assertEquals(form('/posts/{id}').includes('data-public'), false);

    // Run the served script against the least DOM its submit path reads.
    const source = await (await app.fetch(
      new Request('http://app/__rapid/docs.js'),
    )).text();
    class HTMLFormElement {}
    const listeners: Record<string, ((e: unknown) => unknown)[]> = {};
    const bearer = {
      dataset: { docsCredential: 'bearerAuth', docsType: 'http' },
    };
    const sent: (string | null)[] = [];
    new Function(
      'window',
      'document',
      'sessionStorage',
      'location',
      'fetch',
      'HTMLFormElement',
      source,
    )(
      {},
      {
        body: { dataset: {} },
        cookie: '',
        addEventListener: (type: string, fn: (e: unknown) => unknown) =>
          (listeners[type] ??= []).push(fn),
        querySelectorAll: () => [bearer],
        querySelector: () => bearer,
      },
      { getItem: () => JSON.stringify({ bearerAuth: 't0k' }) },
      { origin: 'http://app', href: 'http://app/docs' },
      (_url: URL, init: { headers: Headers }) => {
        sent.push(init.headers.get('authorization'));
        return Promise.resolve(new Response('{}'));
      },
      HTMLFormElement,
    );
    const submit = async (attributes: Record<string, string>) => {
      const target = Object.assign(new HTMLFormElement(), {
        hasAttribute: (name: string) => name in attributes,
        dataset: { path: '/x', security: attributes['data-security'] ?? '' },
        querySelector: () => null,
        querySelectorAll: () => [],
      });
      for (const fn of listeners.submit ?? []) {
        await fn({ target, preventDefault: () => {} });
      }
    };
    await submit({ 'data-docs-try': '', 'data-security': 'bearerAuth' });
    await submit({ 'data-docs-try': '' });
    await submit({ 'data-docs-try': '', 'data-public': '' });
    asserts.assertEquals(sent, ['Bearer t0k', 'Bearer t0k', null]);
    await app.stop();
  });

  it('tryIt: credential box per scheme + login form, per-operation forms, and the rapid-served script', async () => {
    const app = await secured();
    docs(app, {
      tryIt: { login: { path: '/login', fields: ['email', 'password'] } },
      securitySchemes: {
        basic: { type: 'http', scheme: 'basic' },
        key: { type: 'apiKey', in: 'query', name: 'api_key' },
        oidc: {
          type: 'openIdConnect',
          openIdConnectUrl: 'https://idp.example.com/.well-known/oidc',
        },
      },
    });
    const { body, flat } = await page(app);
    asserts.assertStringIncludes(flat, 'data-docs-auth');
    asserts.assertStringIncludes(
      flat,
      'data-docs-login="/login" data-docs-login-fields="email,password"',
    );
    asserts.assertStringIncludes(flat, 'data-docs-credential="bearerAuth"');
    asserts.assertStringIncludes(flat, 'data-docs-part="user"');
    asserts.assertStringIncludes(
      flat,
      'data-docs-in="query" data-docs-name="api_key"',
    );
    asserts.assertStringIncludes(
      flat,
      'https://idp.example.com/.well-known/oidc',
    );
    asserts.assertStringIncludes(
      flat,
      'data-method="GET" data-path="/posts/{id}" data-security="bearerAuth"',
    );
    asserts.assertStringIncludes(
      flat,
      'data-docs-param="id" data-docs-in="path"',
    );
    asserts.assertStringIncludes(flat, '<script src="/__rapid/docs.js" defer>');

    const script = await app.fetch(new Request('http://app/__rapid/docs.js'));
    asserts.assertEquals(script.status, 200);
    asserts.assertStringIncludes(
      script.headers.get('content-type') ?? '',
      'text/javascript',
    );
    asserts.assertEquals(
      script.headers.get('x-content-type-options'),
      'nosniff',
    );
    const etag = script.headers.get('etag') ?? '';
    asserts.assert(etag.length > 0);
    const source = await script.text();
    new Function(source); // parses
    asserts.assertStringIncludes(source, 'rapid.docs.credentials');
    asserts.assertStringIncludes(source, 'setCredential');
    const again = await app.fetch(
      new Request('http://app/__rapid/docs.js', {
        headers: { 'if-none-match': etag },
      }),
    );
    asserts.assertEquals(again.status, 304);
    await again.body?.cancel();
    await app.stop();
  });

  it("filter: 'access' on the page lists only what the viewer may call", async () => {
    const app = await secured();
    app.auth({
      authenticate: (ctx) =>
        ctx.type === 'HTTP' && ctx.headers.get('x-user') === 'admin'
          ? { admin: true }
          : undefined,
      authorize: (ctx) => ctx.auth !== undefined,
    });
    app.get('/admin/stats', { access: 'admin' }, () => ({ content: {} }));
    docs(app, { filter: 'access' });
    const anonymous = (await page(app)).flat;
    asserts.assertStringIncludes(anonymous, 'id="op-get-posts-id"');
    asserts.assertEquals(anonymous.includes('op-get-admin-stats'), false);
    const r = await app.fetch(
      new Request('http://app/docs', { headers: { 'x-user': 'admin' } }),
    );
    asserts.assertStringIncludes(
      (await r.text()).replace(/\s+/g, ' '),
      'op-get-admin-stats',
    );
    await app.stop();
  });

  it('access guards the page and reaches the audit; where expose hides the page it stays a 404', async () => {
    const signIn = (app: Application) =>
      app.auth({
        authenticate: (ctx) =>
          ctx.type === 'HTTP' && ctx.headers.get('x-user') === 'ada'
            ? { id: 'ada' }
            : undefined,
        authorize: (ctx) => ctx.auth !== undefined,
      });
    const app = await secured();
    signIn(app);
    docs(app, { access: 'signed-in' });
    asserts.assertEquals((await page(app)).status, 401);
    const signed = await app.fetch(
      new Request('http://app/docs', { headers: { 'x-user': 'ada' } }),
    );
    asserts.assertEquals(signed.status, 200);
    await signed.body?.cancel();
    asserts.assertEquals(
      app.accessReport().find((r) => r.action === 'GET /docs')?.access,
      'signed-in',
    );
    await app.stop();

    const hidden = await secured();
    signIn(hidden);
    docs(hidden, { access: 'signed-in', expose: 'PRODUCTION' });
    asserts.assertEquals((await page(hidden)).status, 404);
    await hidden.stop();
  });

  it('expose gates like openapi(); pages do not exist on an api-only app', async () => {
    const app = await secured();
    docs(app, { expose: 'PRODUCTION' });
    const hidden = await page(app);
    asserts.assertEquals(hidden.status, 404);
    asserts.assertStringIncludes(hidden.body, 'RAPID_NOT_FOUND');
    await app.stop();

    const api = await secured({ ui: { enabled: false } });
    docs(api);
    asserts.assertEquals((await page(api)).status, 404);
    await api.stop();
  });

  it('renders inside the app core/layout (no doctype of its own); layout: false skips the page layout', async () => {
    const Core = template<{ body: unknown; title?: string }>(
      (d) => html`<core title="${d.title ?? ''}">${d.body}</core>`,
      'Core',
    );
    const Shape = template<{ body: unknown; title?: string }>(
      (d) => html`<shape>${d.body}</shape>`,
      'Shape',
    );
    const app = await secured({
      ui: { prefer: 'html', core: Core, layout: Shape },
    });
    docs(app, { title: 'Ref' });
    docs(app, { path: '/docs-bare', layout: false });
    const wrapped = (await page(app)).flat;
    asserts.assert(
      wrapped.startsWith('<core title="Ref"><shape>'),
      wrapped.slice(0, 60),
    );
    asserts.assert(!wrapped.includes('<!doctype'));
    const bare = (await page(app, '/docs-bare')).flat;
    asserts.assert(
      bare.startsWith('<core title="docs-test API"><style>'),
      bare.slice(0, 60),
    );
    asserts.assert(!bare.includes('<shape>'));
    await app.stop();
  });

  it('render: composes a custom page from the exported parts', async () => {
    const app = await secured();
    docs(app, {
      tryIt: true,
      render: (doc, view, opts) =>
        html`<h1>Custom ${view.path}</h1>${DocsAuth(doc, opts)}${
          DocsReference(doc, opts)
        }`,
    });
    const { body, flat } = await page(app);
    asserts.assert(body.startsWith('<!doctype html>'));
    asserts.assertStringIncludes(flat, '<h1>Custom /docs</h1>');
    asserts.assertStringIncludes(flat, 'data-docs-auth');
    asserts.assertStringIncludes(flat, 'data-docs-try');
    asserts.assertStringIncludes(flat, '<script src="/__rapid/docs.js" defer>');
    asserts.assert(
      !body.includes('id="schemas"'),
      'schemas part not composed in',
    );
    await app.stop();
  });

  it('parts render standalone: DocsAuth explains an empty scheme set, DocsReference groups untagged routes under Other', () => {
    const doc = buildOpenApi([{
      method: 'GET',
      path: '/x',
      middlewares: [],
      handler: () => ({ content: {} }),
    }]);
    const auth = render(DocsAuth(doc as never));
    asserts.assertStringIncludes(auth, 'No security schemes are declared');
    const ref = render(DocsReference(doc as never));
    asserts.assertStringIncludes(ref, 'id="tag-other"');
    asserts.assertStringIncludes(ref, 'id="op-get-x"');
  });

  it('third-party viewers: pinned SRI shell, spec required, swagger gets its init script', async () => {
    const app = await secured();
    asserts.assertThrows(
      () => docs(app, { viewer: 'scalar' }),
      RapidError,
      'needs the JSON document URL',
    );
    asserts.assertThrows(
      () =>
        docs(app, {
          viewer: {
            kind: 'redoc',
            script: { src: 'https://x/r.js', integrity: '' },
          },
          spec: '/openapi.json',
        }),
      RapidError,
      'integrity',
    );
    asserts.assertThrows(
      () =>
        docs(app, {
          viewer: 'redoc',
          spec: '/openapi.json',
          render: () => html``,
        }),
      RapidError,
      'rapid viewer only',
    );
    docs(app, { viewer: 'scalar', spec: '/openapi.json', tryIt: true });
    docs(app, { path: '/swagger', viewer: 'swagger', spec: '/openapi.json' });
    const scalar = (await page(app)).flat;
    asserts.assert(scalar.startsWith('<!doctype html>'));
    asserts.assertStringIncludes(
      scalar,
      'id="api-reference" data-url="/openapi.json"',
    );
    asserts.assertMatch(
      scalar,
      /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@scalar\/api-reference@[\d.]+\/[^"]+" integrity="sha384-[A-Za-z0-9+/=]+" crossorigin="anonymous"/,
    );
    asserts.assert(
      !scalar.includes('/__rapid/docs.js'),
      "tryIt is the rapid viewer's",
    );
    const swagger = (await page(app, '/swagger')).flat;
    asserts.assertStringIncludes(swagger, 'swagger-ui.css" integrity="sha384-');
    asserts.assertStringIncludes(
      swagger,
      '<script src="/__rapid/docs-swagger.js" defer>',
    );
    const init = await app.fetch(
      new Request('http://app/__rapid/docs-swagger.js'),
    );
    asserts.assertEquals(init.status, 200);
    new Function(await init.text());
    await app.stop();
  });
});

describe('rapid.endpoints.docs — multi-tag operations', () => {
  it('an operation carrying two tags is listed under both but documented once, with a cross-link under the second', async () => {
    const app = await Application.initialize({
      name: 'docs-tags',
      mode: 'DEVELOPMENT',
      server: { port: 0, hostname: '127.0.0.1', requireResponse: false },
      logger: { handlers: [] },
    });
    app.route(
      'GET',
      '/audit',
      { openapi: { tags: ['Posts', 'Admin'] } },
      () => ({ content: {} }),
    );
    docs(app, { tryIt: true });
    try {
      const body = (await (await app.fetch(new Request('http://app/docs')))
        .text()).replace(/\s+/g, ' ');
      asserts.assertEquals(body.split('id="op-get-audit"').length - 1, 1);
      asserts.assertEquals(body.split('data-path="/audit"').length - 1, 1);
      asserts.assertStringIncludes(body, 'documented under Posts');
      // Both nav entries still point at the one article.
      asserts.assertEquals(body.split('href="#op-get-audit"').length - 1, 3);
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.endpoints.docs — gates and pins', () => {
  it('outside the exposed mode the try-it script is a 404 too; login.path must be a same-origin path; a stylesheet needs SRI', async () => {
    const app = await Application.initialize({
      name: 'docs-gates',
      mode: 'PRODUCTION',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    asserts.assertThrows(
      () =>
        docs(app, { tryIt: { login: { path: 'https://evil.example/login' } } }),
      RapidError,
      'same-origin path',
    );
    asserts.assertThrows(
      () => docs(app, { tryIt: { login: { path: '//evil.example/login' } } }),
      RapidError,
      'same-origin path',
    );
    asserts.assertThrows(
      () =>
        docs(app, {
          viewer: {
            kind: 'swagger',
            script: { src: 'https://x/s.js', integrity: 'sha384-abc' },
            style: { href: 'https://x/s.css', integrity: '' },
          },
          spec: '/openapi.json',
        }),
      RapidError,
      'stylesheet',
    );
    docs(app, { tryIt: true }); // expose defaults to DEVELOPMENT; app is PRODUCTION
    try {
      const page = await app.fetch(new Request('http://app/docs'));
      asserts.assertEquals(page.status, 404);
      await page.body?.cancel();
      const script = await app.fetch(new Request('http://app/__rapid/docs.js'));
      asserts.assertEquals(script.status, 404);
      asserts.assertEquals((await script.json()).code, 'RAPID_NOT_FOUND');
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.endpoints.docs — try-it on an api prefix', () => {
  const boot = async (api?: { prefix: string }) => {
    const app = await Application.initialize({
      name: 'docs-prefix',
      mode: 'DEVELOPMENT',
      server: {
        port: 0,
        hostname: '127.0.0.1',
        requireResponse: false,
        ...(api !== undefined ? { api } : {}),
      },
      ui: { prefer: 'html' },
      logger: { handlers: [] },
    });
    app.get('/guides', (ctx) => ({ content: { surface: ctx.surface } }));
    return app;
  };

  it('the forms call the api prefix whatever servers says; an app without a prefix keeps the documented path', async () => {
    const cases: [
      api: { prefix: string } | undefined,
      servers: OpenApiServer[] | undefined,
      target: string,
      surface: string,
    ][] = [
      [{ prefix: '/api' }, undefined, '/api/guides', 'api'],
      [{ prefix: '/api' }, [{ url: '/api' }], '/api/guides', 'api'],
      [
        { prefix: '/api' },
        [{ url: 'https://api.example.com' }],
        '/api/guides',
        'api',
      ],
      [undefined, undefined, '/guides', 'ui'],
    ];
    for (const [api, servers, target, surface] of cases) {
      const app = await boot(api);
      const shared = { tryIt: true, ...(servers ? { servers } : {}) };
      docs(app, shared);
      docs(app, {
        ...shared,
        path: '/docs-custom',
        render: (doc, _view, opts) => DocsReference(doc, opts),
      });
      try {
        for (const page of ['/docs', '/docs-custom']) {
          const flat =
            (await (await app.fetch(new Request(`http://app${page}`)))
              .text()).replace(/\s+/g, ' ');
          asserts.assertStringIncludes(
            flat,
            `data-method="GET" data-path="${target}"`,
            `${page} with ${JSON.stringify({ api, servers })}`,
          );
          asserts.assertStringIncludes(flat, '<code>/guides</code>');
        }
        const reply = await app.fetch(new Request(`http://app${target}`));
        asserts.assertEquals((await reply.json()).surface, surface);
      } finally {
        await app.stop();
      }
    }
  });

  it('adds no servers to the document or to what rapid sdk reads', async () => {
    const app = await boot({ prefix: '/api' });
    app.get('/openapi.json', openapi());
    docs(app, { tryIt: true });
    try {
      const doc = await (await app.fetch(
        new Request('http://app/api/openapi.json'),
      )).json();
      asserts.assert('/guides' in doc.paths);
      asserts.assertEquals('servers' in doc, false);
      asserts.assertEquals(mountedDocumentOptions(app).servers, []);
    } finally {
      await app.stop();
    }
  });
});
