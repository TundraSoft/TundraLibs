/**
 * @fileoverview `buildOpenApi` — the assembler in isolation: version
 * filtering, query/header parameter binds, the declared response schema,
 * and info pass-through.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { buildOpenApi } from './mod.ts';

/** The path→operation map, shaped for the assertions below. */
type Paths = Record<
  string,
  Record<string, {
    parameters?: { name: string; in: string }[];
    responses: Record<
      string,
      { content: { 'application/json': { schema: unknown } } }
    >;
  }>
>;

describe('rapid.utils.buildOpenApi', () => {
  it('the collection marker: array fallback, paging headers, and the request params — and a DECLARED response is verbatim, never wrapped', () => {
    const declared = {
      toOpenAPI: () => ({ type: 'array', items: { type: 'string' } }),
    };
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/paged',
          middlewares: [],
          handler: () => ({}),
          openapi: { paging: true },
        },
        { method: 'GET', path: '/plain', middlewares: [], handler: () => ({}) },
        {
          method: 'GET',
          path: '/declared',
          middlewares: [],
          handler: () => ({}),
          openapi: { paging: true, response: declared },
        },
      ] as never,
      {},
    );
    const paths = doc.paths as Paths;
    const ok = (p: string) =>
      // deno-lint-ignore no-explicit-any
      (paths[p] as any).get.responses['200'];

    // Undeclared + marker → the only honest guess is a collection.
    asserts.assertEquals(
      ok('/paged').content['application/json'].schema,
      { type: 'array', items: { type: 'object' } },
    );
    // Undeclared, no marker → unchanged.
    asserts.assertEquals(
      ok('/plain').content['application/json'].schema,
      { type: 'object' },
    );
    // DECLARED wins verbatim — nothing is wrapped around it, so the
    // documented schema is the one DEV validates the reply against.
    asserts.assertEquals(
      ok('/declared').content['application/json'].schema,
      { type: 'array', items: { type: 'string' } },
    );

    // Headers only where the route says it answers with a collection.
    asserts.assert('x-total-rows' in ok('/paged').headers);
    asserts.assertEquals(ok('/plain').headers, undefined);

    // And the inbound half: how to ASK for a page.
    // deno-lint-ignore no-explicit-any
    const params = (paths['/paged'] as any).get.parameters as {
      name: string;
      in: string;
    }[];
    const named = params.map((p) => `${p.in}:${p.name}`);
    asserts.assertEquals(named.includes('query:page'), true);
    asserts.assertEquals(named.includes('query:limit'), true);
    asserts.assertEquals(named.includes('header:x-page-number'), true);
    // An unmarked route gains no paging parameters at all (the builder
    // omits `parameters` entirely when there are none).
    // deno-lint-ignore no-explicit-any
    const plainParams = ((paths['/plain'] as any).get.parameters ?? []) as {
      name: string;
    }[];
    asserts.assertEquals(
      plainParams.some((p) => p.name === 'page' || p.name === 'limit'),
      false,
    );
  });

  it('the documented header and parameter names follow the app config', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/p',
          middlewares: [],
          handler: () => ({}),
          openapi: { paging: true },
        },
      ] as never,
      {
        pagingHeaders: {
          pageHeader: 'x-pg',
          sizeHeader: 'x-sz',
          totalHeader: 'x-tot',
        },
      },
    );
    // deno-lint-ignore no-explicit-any
    const get = (doc.paths as any)['/p'].get;
    asserts.assert('x-tot' in get.responses['200'].headers);
    asserts.assertEquals(
      (get.parameters as { name: string }[]).some((p) => p.name === 'x-pg'),
      true,
    );
  });

  it('version filter: only the requested version (+ unversioned) survives', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/only-v1',
          middlewares: [],
          handler: () => ({}),
          version: 'v1',
        },
        {
          method: 'GET',
          path: '/only-v2',
          middlewares: [],
          handler: () => ({}),
          version: 'v2',
        },
      ] as never,
      { version: 'v1' },
    );
    const paths = doc.paths as Paths;
    asserts.assert('/only-v1' in paths, 'v1 route must be present');
    asserts.assert(!('/only-v2' in paths), 'v2 route must be filtered out');
  });

  it('query + header binds become in:query / in:header parameters', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/search',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            binds: [
              { source: 'query', name: 'q' },
              { source: 'header', name: 'x-h' },
            ],
          },
        },
      ] as never,
      {},
    );
    const params = (doc.paths as Paths)['/search']!.get!.parameters ?? [];
    asserts.assert(
      params.some((p) => p.name === 'q' && p.in === 'query'),
      'query bind must map to in:query',
    );
    asserts.assert(
      params.some((p) => p.name === 'x-h' && p.in === 'header'),
      'header bind must map to in:header',
    );
  });

  it('a query(Schema) bind documents one query parameter per declared key', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/search',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            binds: [{
              source: 'query',
              schema: {
                toJSONSchema: () => ({
                  type: 'object',
                  properties: {
                    q: { type: 'string', minLength: 2 },
                    limit: { type: 'integer' },
                  },
                  required: ['q'],
                }),
              },
            }],
          },
        },
      ] as never,
      {},
    );
    const parameters: unknown = (doc.paths as Paths)['/search']!.get!
      .parameters;
    asserts.assertEquals(parameters, [
      {
        name: 'q',
        in: 'query',
        required: true,
        schema: { type: 'string', minLength: 2 },
      },
      {
        name: 'limit',
        in: 'query',
        required: false,
        schema: { type: 'integer' },
      },
    ]);
  });

  it("response.toOpenAPI() overrides the default {type:'object'} 200 schema", () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/list',
          middlewares: [],
          handler: () => ({}),
          openapi: { response: { toOpenAPI: () => ({ type: 'array' }) } },
        },
        {
          method: 'GET',
          path: '/plain',
          middlewares: [],
          handler: () => ({}),
        },
      ] as never,
      {},
    );
    const paths = doc.paths as Paths;
    const schema = paths['/list']!.get!.responses['200']!
      .content['application/json'].schema;
    asserts.assertEquals(schema, { type: 'array' });
    // A route without a declared response keeps the default.
    const fallback = paths['/plain']!.get!.responses['200']!
      .content['application/json'].schema;
    asserts.assertEquals(fallback, { type: 'object' });
  });

  it("a templated route's 200 lists BOTH application/json and text/html; a plain route only JSON", () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/page',
          middlewares: [],
          handler: () => ({}),
          template: { render: { name: 'T', render: () => '' } },
        },
        { method: 'GET', path: '/api', middlewares: [], handler: () => ({}) },
      ] as never,
      {},
    );
    const paths = doc.paths as Record<
      string,
      Record<
        string,
        { responses: Record<string, { content: Record<string, unknown> }> }
      >
    >;
    asserts.assertEquals(
      Object.keys(paths['/page']!['get']!.responses['200']!.content).sort(),
      ['application/json', 'text/html'],
    );
    asserts.assertEquals(
      Object.keys(paths['/api']!['get']!.responses['200']!.content),
      ['application/json'],
    );
  });

  it('info.description passes through to the document', () => {
    const doc = buildOpenApi([], { info: { description: 'The blog API' } });
    asserts.assertEquals(
      (doc.info as { description?: string }).description,
      'The blog API',
    );
  });

  it('summary/description/operationId/tags map to their own fields; a version is x-version, never a tag', () => {
    const doc = buildOpenApi(
      [{
        method: 'GET',
        path: '/u',
        middlewares: [],
        handler: () => ({}),
        version: 'v2',
        openapi: {
          summary: 'List users',
          description: 'All of them, paged.',
          operationId: 'Users_list',
          tags: ['Users', 'Directory'],
        },
      }] as never,
    );
    const op =
      (doc.paths as Record<string, Record<string, Record<string, unknown>>>)[
        '/u'
      ]!.get!;
    asserts.assertEquals(op.summary, 'List users');
    asserts.assertEquals(op.description, 'All of them, paged.');
    asserts.assertEquals(op.operationId, 'Users_list');
    asserts.assertEquals(op.tags, ['Users', 'Directory']);
    asserts.assertEquals(op['x-version'], 'v2');
    asserts.assertEquals(doc['x-versions'], ['v2']);
  });

  it('security names become requirements; [] stays public; bearerAuth is declared only when a route names it', () => {
    const route = (path: string, security: string[]) => ({
      method: 'GET',
      path,
      middlewares: [],
      handler: () => ({}),
      openapi: { security },
    });
    const schemesOf = (doc: Record<string, unknown>) =>
      (doc.components as { securitySchemes?: Record<string, unknown> })
        .securitySchemes;
    const apiKey = {
      apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    } as const;
    const routes = [route('/secure', ['bearerAuth']), route('/public', [])];
    const doc = buildOpenApi(routes as never);
    const paths = doc.paths as Record<
      string,
      Record<string, { security?: unknown }>
    >;
    asserts.assertEquals(paths['/secure']!.get!.security, [{ bearerAuth: [] }]);
    asserts.assertEquals(paths['/public']!.get!.security, []);
    asserts.assertEquals(schemesOf(doc), {
      bearerAuth: { type: 'http', scheme: 'bearer' },
    });
    // A declared scheme is always emitted, beside bearerAuth when it is named.
    asserts.assertEquals(
      Object.keys(
        schemesOf(buildOpenApi(routes as never, { securitySchemes: apiKey }))!,
      ),
      ['bearerAuth', 'apiKey'],
    );
    // A route naming only another scheme does not bring bearerAuth in.
    asserts.assertEquals(
      schemesOf(
        buildOpenApi([route('/keyed', ['apiKey'])] as never, {
          securitySchemes: apiKey,
        }),
      ),
      apiKey,
    );
    // The app's own bearerAuth is kept, named or not.
    const own = {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    } as const;
    asserts.assertEquals(
      schemesOf(buildOpenApi([], { securitySchemes: { bearerAuth: own } })),
      { bearerAuth: own },
    );
    // No scheme left → no securitySchemes block; components keeps its schemas.
    for (
      const plain of [
        buildOpenApi(
          [route('/public', []), route('/keyed', ['apiKey'])] as never,
        ),
        buildOpenApi([], { securitySchemes: {} }),
      ]
    ) {
      asserts.assertEquals(
        Object.keys(plain.components as Record<string, unknown>),
        ['schemas'],
      );
    }
  });

  it('{ body, status?, type? } documents the body under that success status and media type', () => {
    const Order = { toOpenAPI: () => ({ type: 'object', title: 'Order' }) };
    const route = (path: string, response: unknown, extra = {}) => ({
      method: 'GET',
      path,
      middlewares: [],
      handler: () => ({}),
      openapi: { response },
      ...extra,
    });
    const doc = buildOpenApi(
      [
        route('/created', { status: 201, body: Order }),
        route('/accepted', { status: 202, body: 'text' }),
        route('/csv', { type: 'text/csv', body: 'text' }),
        route('/svg', { type: 'image/svg+xml', body: 'bytes' }),
        route('/feed', { type: 'text/event-stream', body: 'stream' }),
        route('/vendor', { type: 'application/vnd.shop+json', body: Order }),
        route('/both', {
          api: { status: 201, body: Order },
          ui: { status: 202, body: 'text' },
        }, { template: { render: { name: 'T', render: () => '' } } }),
      ] as never,
    );
    const responses = (path: string) =>
      // deno-lint-ignore no-explicit-any
      (doc.paths as any)[path].get.responses as Record<
        string,
        { content: Record<string, unknown>; 'x-stream'?: true }
      >;
    const order = { schema: { type: 'object', title: 'Order' } };
    const text = { schema: { type: 'string' } };
    const binary = { schema: { type: 'string', format: 'binary' } };
    for (
      const [path, status, content] of [
        ['/created', '201', { 'application/json': order }],
        ['/accepted', '202', { 'text/plain': text }],
        ['/csv', '200', { 'text/csv': text }],
        ['/svg', '200', { 'image/svg+xml': binary }],
        ['/feed', '200', { 'text/event-stream': binary }],
        ['/vendor', '200', { 'application/vnd.shop+json': order }],
        // The api entry; a templated route keeps its HTML beside it.
        ['/both', '201', {
          'application/json': order,
          'text/html': text,
        }],
      ] as const
    ) {
      asserts.assertEquals(responses(path)[status]?.content, content, path);
      if (status !== '200') {
        asserts.assertEquals(responses(path)['200'], undefined, path);
      }
    }
    asserts.assertEquals(responses('/feed')['200']!['x-stream'], true);
    asserts.assertEquals(responses('/svg')['200']!['x-stream'], undefined);
  });

  it('payload(Schema) documents the request body; a bare validator keeps the object default', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'POST',
          path: '/typed',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            binds: [{
              source: 'payload',
              schema: {
                toOpenAPI: () => ({ type: 'object', required: ['email'] }),
              },
            }],
          },
        },
        {
          method: 'POST',
          path: '/bare',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            binds: [{ source: 'payload', validate: (v: unknown) => v }],
          },
        },
      ] as never,
    );
    const body = (p: string) =>
      (doc.paths as Record<
        string,
        Record<string, {
          requestBody: {
            required: boolean;
            content: { 'application/json': { schema: unknown } };
          };
        }>
      >)[p]!.post!.requestBody;
    asserts.assertEquals(body('/typed').content['application/json'].schema, {
      type: 'object',
      required: ['email'],
    });
    asserts.assertEquals(body('/typed').required, true);
    asserts.assertEquals(body('/bare').content['application/json'].schema, {
      type: 'object',
    });
  });

  it('module identity aggregates into top-level tags (with descriptions) and namespace tag groups; ungrouped → Other', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/users',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            tags: ['Users'],
            module: {
              name: 'Users',
              namespace: 'people',
              description: 'User directory',
            },
          },
        },
        {
          method: 'GET',
          path: '/roles',
          middlewares: [],
          handler: () => ({}),
          openapi: {
            tags: ['Roles'],
            module: { name: 'Roles', namespace: 'people' },
          },
        },
        {
          method: 'GET',
          path: '/ping',
          middlewares: [],
          handler: () => ({}),
          openapi: { tags: ['Ops'], module: { name: 'Ops' } },
        },
      ] as never,
    );
    asserts.assertEquals(doc.tags, [
      { name: 'Users', description: 'User directory' },
      { name: 'Roles' },
      { name: 'Ops' },
    ]);
    asserts.assertEquals(doc['x-tagGroups'], [
      { name: 'people', tags: ['Users', 'Roles'] },
      { name: 'Other', tags: ['Ops'] },
    ]);
    // No modules at all → neither aggregate is emitted.
    const bare = buildOpenApi(
      [{
        method: 'GET',
        path: '/',
        middlewares: [],
        handler: () => ({}),
      }] as never,
    );
    asserts.assertEquals(bare.tags, undefined);
    asserts.assertEquals(bare['x-tagGroups'], undefined);
  });

  it('the module name is the one tag of a route that sets none, alone or in a group; tags: [] opts out', async () => {
    const app = await Application.initialize({
      name: 'module-tag',
      logger: { handlers: [] },
      server: { requireResponse: false },
    });
    const ok = () => ({ content: 'ok' });
    const module = {
      name: 'Orders',
      namespace: 'shop',
      description: 'All orders',
    };
    app.group('/orders', { openapi: { module } })
      .get('/list', ok)
      .get('/tagged', { openapi: { tags: ['Reports'] } }, ok)
      .get('/untagged', { openapi: { tags: [] } }, ok);
    app.get('/alone', { openapi: { module: { name: 'Alone' } } }, ok);
    const doc = buildOpenApi(app.routes);
    const paths = doc.paths as Record<string, { get: { tags?: string[] } }>;
    asserts.assertEquals(
      Object.entries(paths).map(([path, { get }]) => [path, get.tags]),
      [
        ['/orders/list', ['Orders']],
        ['/orders/tagged', ['Reports']],
        ['/orders/untagged', undefined],
        ['/alone', ['Alone']],
      ],
    );
    asserts.assertEquals(doc.tags, [
      { name: 'Orders', description: 'All orders' },
      { name: 'Reports' },
      { name: 'Alone' },
    ]);
    asserts.assertEquals(doc['x-tagGroups'], [
      { name: 'shop', tags: ['Orders', 'Reports'] },
      { name: 'Other', tags: ['Alone'] },
    ]);
  });

  it('a CUSTOM tag that differs from the module name reaches the catalog and its namespace group (regression: was hidden)', () => {
    const doc = buildOpenApi(
      [{
        method: 'GET',
        path: '/u',
        middlewares: [],
        handler: () => ({}),
        openapi: {
          // Operation tag is NOT the module name — the case the old code dropped.
          tags: ['User Management'],
          module: {
            name: 'Users',
            namespace: 'api',
            description: 'People',
          },
        },
      }] as never,
    );
    // The custom tag is in the catalog and the `api` group — not the bare name.
    asserts.assertEquals(doc.tags, [{ name: 'User Management' }]);
    asserts.assertEquals(doc['x-tagGroups'], [{
      name: 'api',
      tags: ['User Management'],
    }]);
    // The module description has no name-tag in use, so it attaches to nothing
    // rather than inventing an orphan 'Users' tag.
    asserts.assert(
      !(doc.tags as { name: string }[]).some((t) => t.name === 'Users'),
    );
  });

  it('response schema honors toJSONSchema when toOpenAPI is absent (parity with the request body)', () => {
    const doc = buildOpenApi(
      [{
        method: 'GET',
        path: '/r',
        middlewares: [],
        handler: () => ({}),
        openapi: { response: { toJSONSchema: () => ({ type: 'array' }) } },
      }] as never,
    );
    const schema = (doc.paths as Record<
      string,
      Record<string, {
        responses: Record<
          string,
          { content: { 'application/json': { schema: unknown } } }
        >;
      }>
    >)['/r']!.get!.responses['200']!.content['application/json'].schema;
    asserts.assertEquals(schema, { type: 'array' });
  });

  it('x-versions lists EVERY declared version even when the document is filtered to one', () => {
    const doc = buildOpenApi(
      [
        {
          method: 'GET',
          path: '/a',
          middlewares: [],
          handler: () => ({}),
          version: 'v1',
        },
        {
          method: 'GET',
          path: '/b',
          middlewares: [],
          handler: () => ({}),
          version: 'v2',
        },
      ] as never,
      { version: 'v1' },
    );
    asserts.assert(!('/b' in (doc.paths as object)));
    asserts.assertEquals(doc['x-versions'], ['v1', 'v2']);
  });

  it('x-versions sorts naturally: v2 before v10 (not lexicographic)', () => {
    const doc = buildOpenApi(
      (['v10', 'v2', 'v1'] as const).map((v) => ({
        method: 'GET',
        path: `/${v}`,
        middlewares: [],
        handler: () => ({}),
        version: v,
      })) as never,
    );
    asserts.assertEquals(doc['x-versions'], ['v1', 'v2', 'v10']);
  });
});
