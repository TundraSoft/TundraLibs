/**
 * @fileoverview Tests for the client generator: the generated client is
 * written to disk, imported, and driven against the application it was
 * generated from.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { isDeno } from '@tundralibs/compat/runtime';
import {
  makeDir,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { Guardian } from '@tundralibs/guardian';
import { Application } from '../../Application.ts';
import { header, param, payload, query } from '../../binders/mod.ts';
import {
  assembleOpenApi,
  mountedDocumentOptions,
  openapi,
} from '../../endpoints/openapi.ts';
import { RapidError } from '../../errors/mod.ts';
import { sdkCommand } from '../commands/sdk.ts';
import { run as cli } from '../mod.ts';
import { generateSdk } from './generateSdk.ts';

const UUID = '6f1c2f6e-8a57-4a39-9d1b-3f6a0c9a2b11';

const User = Guardian.object({
  id: Guardian.string().uuid(),
  name: Guardian.string().minLength(2),
  role: Guardian.enum(['admin', 'user'] as const),
}).describe({ title: 'User' });
const NewUser = Guardian.object({
  name: Guardian.string().minLength(2),
  role: Guardian.enum(['admin', 'user'] as const),
});
const Search = Guardian.object({
  role: Guardian.enum(['admin', 'user'] as const).optional(),
});

const op = (operationId: string, more: { security?: string[] } = {}) => ({
  openapi: { operationId, ...more },
});

function users(app: Application): void {
  const group = app.group('/users');
  group.get(
    '/',
    {
      ...op('Users_list'),
      bind: [query(Search)],
      response: Guardian.array(User),
    },
    (search) => ({
      content: [{ id: UUID, name: 'Ada', role: search.role ?? 'user' }],
    }),
  );
  group.get('/:id:', {
    ...op('Users_find'),
    bind: [param('id', Guardian.string().uuid())],
    response: User,
  }, (id) => {
    throw new RapidError('RAPID_NOT_FOUND', { details: { id } });
  });
  group.get(
    '/tenant',
    { ...op('Users_tenant'), bind: [header('x-tenant')] },
    (tenant) => ({ content: { tenant } }),
  );
  group.get('/paged', {
    openapi: { operationId: 'Users_paged', paging: true },
  }, () => ({ content: [{ n: 1 }], paging: { total: 41 } }));
  group.get('/unwindowed', {
    openapi: { operationId: 'Users_unwindowed', paging: true },
  }, () => ({ content: [] }));
  group.patch('/:id:', {
    ...op('Users_update'),
    bind: [param('id'), payload(NewUser.partial())],
    response: Guardian.object({ user: User.nullable() }),
  }, () => ({ content: { user: null } }));
  group.post(
    '/',
    { ...op('Users_create'), bind: [payload(NewUser)], response: User },
    (body) => ({ content: { id: UUID, ...body } }),
  );
}

function vault(app: Application): void {
  const none = () => ({ content: {} });
  app.group('/vault')
    .get('/token', op('Vault_token', { security: ['bearerAuth'] }), none)
    .get('/open', op('Vault_open', { security: [] }), none)
    .get(
      '/keys',
      op('Vault_keys', { security: ['headerKey', 'queryKey', 'cookieKey'] }),
      none,
    );
}

function files(app: Application): void {
  app.group('/files')
    .get('/note', { ...op('Files_note'), response: 'text' }, () => ({
      content: 'hello',
    }))
    .get('/raw', { ...op('Files_raw'), response: 'bytes' }, () => ({
      content: new Uint8Array([1, 2, 3]),
    }))
    .get('/feed', {
      ...op('Files_feed', { security: [] }),
      response: 'stream',
    }, () => ({
      content: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array([4, 5]));
          controller.close();
        },
      }),
    }))
    .get('/missing', { ...op('Files_missing'), response: 'bytes' }, () => {
      throw new RapidError('RAPID_NOT_FOUND');
    })
    .post('/purge', { ...op('Files_purge'), response: 'none' }, () => ({
      status: 204,
      content: '',
    }))
    .get('/latest', { ...op('Files_latest'), response: 'redirect' }, () => ({
      content: '',
      redirect: '/files/raw',
    }))
    .post('/upload', {
      ...op('Files_upload'),
      response: {
        status: 201,
        body: Guardian.object({ id: Guardian.string() }),
      },
    }, () => ({ status: 201, content: { id: 'f-1' } }))
    .get('/report', {
      ...op('Files_report'),
      response: { type: 'text/csv', body: 'text' },
    }, () => ({
      content: 'id,total\n1,40\n',
      headers: { 'content-type': 'text/csv' },
    }))
    .get('/badge', {
      ...op('Files_badge'),
      response: { type: 'image/svg+xml', body: 'text' },
    }, () => ({
      content: '<svg/>',
      headers: { 'content-type': 'image/svg+xml' },
    }));
}

type Fetch = typeof globalThis.fetch;
type Failure = {
  code: string;
  transient: boolean;
  getContextValue(key: string): unknown;
};
type Client = {
  usersList(query?: { role?: string }): Promise<unknown>;
  usersFind(id: string): Promise<unknown>;
  usersCreate(body: unknown): Promise<unknown>;
  usersUpdate(id: string, body: unknown): Promise<unknown>;
  usersTenant(headers?: Record<string, unknown>): Promise<unknown>;
  usersPaged(query?: Record<string, unknown>): Promise<unknown>;
  usersUnwindowed(): Promise<unknown>;
  vaultToken(): Promise<unknown>;
  vaultKeys(): Promise<unknown>;
  vaultOpen(): Promise<unknown>;
  filesNote(): Promise<string>;
  filesRaw(): Promise<Uint8Array>;
  filesFeed(): Promise<ReadableStream<Uint8Array>>;
  filesMissing(): Promise<Uint8Array>;
  filesPurge(): Promise<void>;
  filesLatest?: unknown;
  filesUpload(): Promise<unknown>;
  filesReport(): Promise<string>;
  filesBadge(): Promise<string>;
};

let builds = 0;

/** Generate into the package tree (so bare specifiers resolve), import, and bind to `fetch`. */
async function build(
  app: Application,
  fetch: Fetch,
  strictServers = false,
): Promise<{
  client: Client;
  /** A client bound to `fetch`; no `baseURL` leaves the generated default. */
  connect: (options: Record<string, unknown>) => Client;
  servers: unknown;
  entry: string;
  dispose: () => Promise<void>;
}> {
  const dir = new URL(`./tmp/sdk-${Date.now()}-${++builds}/`, import.meta.url);
  const sdk = generateSdk(
    assembleOpenApi(app, mountedDocumentOptions(app), new Map(), ''),
    { name: 'Demo', strictServers },
  );
  await makeDir(dir.pathname, { recursive: true });
  for (const [file, source] of Object.entries(sdk.files)) {
    await writeTextFile(new URL(file, dir).pathname, source);
  }
  const mod = await import(new URL('mod.ts', dir).href) as {
    Demo: new (options: Record<string, unknown>) => Client;
    DEMO_SERVERS?: unknown;
  };
  // `_fetch` is RESTler's protected transport seam.
  class Bound extends mod.Demo {
    constructor(options: Record<string, unknown>) {
      super(options);
      (this as unknown as { _fetch: Fetch })._fetch = fetch;
    }
  }
  return {
    // Lazy: a strict build refuses this URL.
    get client() {
      return new Bound({ baseURL: 'http://rapid.test' });
    },
    connect: (options) => new Bound(options),
    servers: mod.DEMO_SERVERS,
    entry: new URL('mod.ts', dir).pathname,
    dispose: () =>
      removeDir(new URL('./tmp/', import.meta.url).pathname, {
        recursive: true,
      }),
  };
}

const failure = async (call: Promise<unknown>): Promise<Failure> => {
  try {
    await call;
  } catch (error) {
    return error as Failure;
  }
  throw new asserts.AssertionError('expected the call to reject');
};

describe('rapid.cli sdk generateSdk', () => {
  it('the generated client validates arguments, calls the app, and maps its replies and errors', async () => {
    const app = await Application.initialize({
      name: 'sdk-demo',
      logger: { handlers: [] },
    });
    users(app);
    const sent: string[] = [];
    const { client, entry, dispose } = await build(app, async (input, init) => {
      const request = new Request(input as string, init);
      sent.push(`${request.method} ${new URL(request.url).search}`);
      return await app.fetch(request);
    });
    try {
      // Body argument → validated → sent → reply validated.
      asserts.assertEquals(
        await client.usersCreate({ name: 'Ada', role: 'admin' }),
        { id: UUID, name: 'Ada', role: 'admin' },
      );
      // Query argument reaches the route as a query string.
      asserts.assertEquals(await client.usersList({ role: 'admin' }), [
        { id: UUID, name: 'Ada', role: 'admin' },
      ]);
      asserts.assertEquals(sent, ['POST ', 'GET ?role=admin']);

      // A header() bind is a headers argument, and reaches the route.
      asserts.assertEquals(await client.usersTenant({ 'x-tenant': 'acme' }), {
        tenant: 'acme',
      });
      asserts.assertEquals(
        (await failure(client.usersTenant({ 'x-tenant': {} }))).code,
        'REQUEST_INVALID',
      );
      sent.length = 2;

      // A collection returns its items and the window the reply reports.
      asserts.assertEquals(await client.usersPaged({ page: 2, limit: 5 }), {
        items: [{ n: 1 }],
        paging: { page: 2, size: 5, total: 41 },
      });
      asserts.assertEquals(await client.usersUnwindowed(), {
        items: [],
        paging: undefined,
      });
      sent.length = 2;

      // Schemas written as guardian operations on a shared one validate
      // like the route's own: a partial body, and a nullable reply.
      asserts.assertEquals(await client.usersUpdate(UUID, {}), {
        user: null,
      });
      asserts.assertEquals(
        (await failure(client.usersUpdate(UUID, { name: 'A' }))).code,
        'REQUEST_INVALID',
      );
      sent.length = 2;

      // Invalid arguments never reach the network.
      for (
        const call of [
          client.usersCreate({ name: 'A', role: 'admin' }),
          client.usersList({ role: 'root' }),
          client.usersFind('not-a-uuid'),
        ]
      ) {
        asserts.assertEquals((await failure(call)).code, 'REQUEST_INVALID');
      }
      asserts.assertEquals(sent.length, 2);

      // The server's error envelope becomes the client's error class.
      const missing = await failure(client.usersFind(UUID));
      asserts.assertEquals(missing.code, 'RAPID_NOT_FOUND');
      asserts.assertEquals(missing.transient, false);
      asserts.assertEquals(missing.getContextValue('status'), 404);
      asserts.assertEquals(missing.getContextValue('details'), { id: UUID });

      // The generated source is TypeScript a consumer compiles: it must
      // type-check. Deno is the one lane with a checker to hand.
      if (isDeno) {
        const check = await new Deno.Command(Deno.execPath(), {
          args: ['check', entry],
          stderr: 'piped',
        }).output();
        asserts.assert(check.success, new TextDecoder().decode(check.stderr));
      }
    } finally {
      await dispose();
      await app.stop();
    }
  });

  it('a reply that breaks the declared schema, an unknown error code and a 503 are each told apart', async () => {
    const app = await Application.initialize({
      name: 'sdk-demo',
      logger: { handlers: [] },
    });
    users(app);
    let reply: [number, unknown] = [200, {}];
    const { client, dispose } = await build(
      app,
      () => Promise.resolve(Response.json(reply[1], { status: reply[0] })),
    );
    try {
      reply = [200, [{ id: 'not-a-uuid', name: 'Ada', role: 'user' }]];
      asserts.assertEquals(
        (await failure(client.usersList())).code,
        'RESPONSE_INVALID',
      );

      reply = [409, { code: 'ORDER_LOCKED', message: 'locked' }];
      const unknown = await failure(client.usersList());
      asserts.assertEquals(unknown.code, 'UNKNOWN_ERROR');
      asserts.assertEquals(
        unknown.getContextValue('originalCode'),
        'ORDER_LOCKED',
      );

      reply = [503, 'upstream down'];
      const down = await failure(client.usersList());
      asserts.assertEquals(down.code, 'UNKNOWN_ERROR');
      asserts.assertEquals(down.transient, true);
    } finally {
      await dispose();
      await app.stop();
    }
  });

  it('the auth option carries the schemes the routes require, and each credential goes where its scheme declares', async () => {
    const app = await Application.initialize({
      name: 'sdk-auth',
      logger: { handlers: [] },
    });
    vault(app);
    app.get(
      '/openapi.json',
      openapi({
        securitySchemes: {
          headerKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
          queryKey: { type: 'apiKey', in: 'query', name: 'key' },
          cookieKey: { type: 'apiKey', in: 'cookie', name: 'sid' },
        },
      }),
    );
    const sent: Record<string, string | null>[] = [];
    const { connect, entry, dispose } = await build(
      app,
      async (input, init) => {
        const request = new Request(input as string, init);
        sent.push({
          authorization: request.headers.get('authorization'),
          key: request.headers.get('x-api-key'),
          cookie: request.headers.get('cookie'),
          search: new URL(request.url).search,
        });
        return await app.fetch(request);
      },
    );
    try {
      const baseURL = 'http://rapid.test';
      await connect({ baseURL, auth: { type: 'BEARER', token: 't0k' } })
        .vaultToken();
      await connect({
        baseURL,
        auth: {
          type: 'CUSTOM',
          headerKey: 'h',
          queryKey: 'q',
          cookieKey: 'c d',
        },
      }).vaultKeys();
      // A route that declares itself public gets no credential.
      await connect({ baseURL, auth: { type: 'BEARER', token: 't0k' } })
        .vaultOpen();
      asserts.assertEquals(sent, [
        { authorization: 'BEARER t0k', key: null, cookie: null, search: '' },
        {
          authorization: null,
          key: 'h',
          cookie: 'sid=c%20d',
          search: '?key=q',
        },
        { authorization: null, key: null, cookie: null, search: '' },
      ]);

      // The option is narrowed to the declared schemes: BASIC is not one.
      if (isDeno) {
        const use = entry.replace(/mod\.ts$/, 'use.ts');
        await writeTextFile(
          use,
          [
            `import { Demo } from './mod.ts';`,
            `new Demo({ baseURL: 'http://x', auth: { type: 'CUSTOM', queryKey: 'q' } });`,
            `// @ts-expect-error BASIC is not a declared scheme`,
            `new Demo({ baseURL: 'http://x', auth: { type: 'BASIC', username: 'u', password: 'p' } });`,
          ].join('\n'),
        );
        const check = await new Deno.Command(Deno.execPath(), {
          args: ['check', use],
          stderr: 'piped',
        }).output();
        asserts.assert(check.success, new TextDecoder().decode(check.stderr));
      }
    } finally {
      await dispose();
      await app.stop();
    }
  });

  it('the first declared server is the default baseURL, and --strict-servers refuses any other', async () => {
    const app = await Application.initialize({
      name: 'sdk-servers',
      logger: { handlers: [] },
    });
    users(app);
    app.get(
      '/openapi.json',
      openapi({
        servers: [{ url: 'http://one.test/' }, { url: 'http://two.test' }],
      }),
    );
    const hosts: string[] = [];
    const fetch: Fetch = async (input, init) => {
      const request = new Request(input as string, init);
      hosts.push(new URL(request.url).host);
      return await app.fetch(request);
    };
    const loose = await build(app, fetch);
    const strict = await build(app, fetch, true);
    try {
      asserts.assertEquals(loose.servers, [
        'http://one.test',
        'http://two.test',
      ]);
      await loose.connect({}).usersList();
      await loose.connect({ baseURL: 'http://other.test' }).usersList();
      await strict.connect({ baseURL: 'http://two.test/' }).usersList();
      asserts.assertEquals(hosts, ['one.test', 'other.test', 'two.test']);

      const refused = asserts.assertThrows(() =>
        strict.connect({ baseURL: 'http://other.test' })
      ) as Failure & { name: string };
      asserts.assertEquals(refused.name, 'RESTlerConfigError');
      asserts.assertEquals(refused.getContextValue('key'), 'baseURL');

      if (isDeno) {
        const check = await new Deno.Command(Deno.execPath(), {
          args: ['check', strict.entry],
          stderr: 'piped',
        }).output();
        asserts.assert(check.success, new TextDecoder().decode(check.stderr));
      }
    } finally {
      await loose.dispose();
      await app.stop();
    }
  });

  it("notes a required scheme the client cannot send, and keeps RESTler's own auth option when it can narrow to nothing", () => {
    const get = (security: string[]) => ({
      get: {
        responses: { '200': { content: { 'application/json': {} } } },
        security: security.map((name) => ({ [name]: [] })),
      },
    });
    const sdk = generateSdk({
      paths: { '/a': get(['partnerKey']), '/b': get(['digest']) },
      components: {
        securitySchemes: { digest: { type: 'http', scheme: 'digest' } },
      },
    }, { name: 'Api' });
    asserts.assertEquals(sdk.notes, [
      'security scheme "partnerKey" is not declared to openapi() or docs(): the client cannot send it',
      'security scheme "digest" uses HTTP digest: the client cannot send it',
    ]);
    asserts.assertStringIncludes(
      sdk.files['Api.ts'] ?? '',
      'export type ApiOptions = RESTlerOptions;',
    );
    // A server RESTler could not use as a baseURL is left out and said so.
    const relative = { paths: {}, servers: [{ url: '/api' }] };
    asserts.assertEquals(generateSdk(relative).notes, [
      'server "/api" is not an absolute http(s) URL: left out of the client\'s list',
    ]);
    asserts.assertThrows(
      () => generateSdk(relative, { strictServers: true }),
      Error,
      '--strict-servers needs a `servers` list',
    );
    asserts.assertThrows(
      () =>
        generateSdk({
          paths: { '/a': get(['type']) },
          components: {
            securitySchemes: {
              type: { type: 'apiKey', in: 'header', name: 'x-key' },
            },
          },
        }),
      Error,
      'rename the scheme',
    );
  });

  it('a paged route asks for its page through query, not through a headers argument', async () => {
    const app = await Application.initialize({
      name: 'sdk-paged',
      logger: { handlers: [] },
    });
    users(app);
    try {
      const schemas = generateSdk(
        assembleOpenApi(app, {}, new Map(), ''),
      ).files['schemas.ts'] ?? '';
      asserts.assertStringIncludes(schemas, 'export type UsersPagedQuery');
      asserts.assertStringIncludes(schemas, 'export type UsersTenantHeaders');
      asserts.assert(!schemas.includes('UsersPagedHeaders'));
    } finally {
      await app.stop();
    }
  });

  it('a route that names a reply kind gets a method of that kind; a redirect gets none', async () => {
    const app = await Application.initialize({
      name: 'sdk-kinds',
      mode: 'DEVELOPMENT',
      logger: { handlers: [] },
    });
    files(app);
    const { client, entry, dispose } = await build(
      app,
      async (input, init) =>
        await app.fetch(new Request(input as string, init)),
    );
    try {
      asserts.assertEquals(await client.filesNote(), 'hello');
      asserts.assertEquals(await client.filesRaw(), new Uint8Array([1, 2, 3]));
      asserts.assertEquals(
        new Uint8Array(
          await new Response(await client.filesFeed()).arrayBuffer(),
        ),
        new Uint8Array([4, 5]),
      );
      asserts.assertEquals(await client.filesPurge(), undefined);
      // An error reply of a byte route is still the server's envelope.
      asserts.assertEquals(
        (await failure(client.filesMissing())).code,
        'RAPID_NOT_FOUND',
      );
      asserts.assertEquals(client.filesLatest, undefined);
      // A 201 is the success reply; a text body under any media type is the
      // string as sent, even one RESTler would parse as XML.
      asserts.assertEquals(await client.filesUpload(), { id: 'f-1' });
      asserts.assertEquals(await client.filesReport(), 'id,total\n1,40\n');
      asserts.assertEquals(await client.filesBadge(), '<svg/>');
      if (isDeno) {
        const check = await new Deno.Command(Deno.execPath(), {
          args: ['check', entry],
          stderr: 'piped',
        }).output();
        asserts.assert(check.success, new TextDecoder().decode(check.stderr));
      }
    } finally {
      await dispose();
      await app.stop();
    }
  });

  it('skips an HTML-only operation, names an operation without an id from its route, and refuses a name clash', () => {
    const ok = (type: string) => ({
      responses: { '200': { content: { [type]: { schema: {} } } } },
    });
    const sdk = generateSdk({
      info: { title: 'shop api' },
      paths: {
        '/page': { get: ok('text/html') },
        '/orders/{id}': { get: ok('application/json') },
      },
    });
    asserts.assertEquals(sdk.skipped, ['GET /page: answers HTML only']);
    asserts.assertEquals(sdk.methods, ['getOrdersId']);
    asserts.assert('ShopApi.ts' in sdk.files);
    asserts.assertThrows(
      () =>
        generateSdk({
          paths: {
            '/a': { get: { ...ok('application/json'), operationId: 'x' } },
            '/b': { get: { ...ok('application/json'), operationId: 'x' } },
          },
        }),
      Error,
      'give the route an operationId',
    );
  });
});

type VersionedClient = {
  getPostsId(id: string): Promise<unknown>;
  getAuthors(): Promise<unknown>;
};

describe('rapid.cli sdk api version', () => {
  const tmp = new URL('./tmp-version/', import.meta.url);

  /** An entry module with one path at v1 and v2, and one at v1 only. */
  async function entry(name: string, versioning: string): Promise<URL> {
    await makeDir(tmp.pathname, { recursive: true });
    const file = new URL(`${name}-${Date.now()}.mts`, tmp);
    const application = new URL('../../Application.ts', import.meta.url).href;
    await writeTextFile(
      file.pathname,
      [
        `import { Application } from '${application}';`,
        `import { Guardian } from '@tundralibs/guardian';`,
        `export const app = await Application.initialize({ name: '${name}', logger: { handlers: [] }, server: { versioning: ${versioning} } });`,
        `app.get('/posts/:id:', { version: 'v1', response: Guardian.object({ title: Guardian.string() }) }, () => ({ content: { title: 'old' } }));`,
        `app.get('/posts/:id:', { version: 'v2', response: Guardian.object({ heading: Guardian.string() }) }, () => ({ content: { heading: 'new' } }));`,
        `app.get('/authors', { version: 'v1' }, () => ({ content: ['ada'] }));`,
      ].join('\n'),
    );
    return file;
  }

  /** Node 22's test runner fails a file that prints and then writes files. */
  async function quietly(work: () => Promise<number>): Promise<number> {
    const { log } = console;
    console.log = () => {};
    try {
      return await work();
    } finally {
      console.log = log;
    }
  }

  /** Generate with `sdkCommand` or the CLI, and bind the client to the app. */
  async function generate(file: URL, apiVersion?: string) {
    const out = new URL(`${file.href}.${apiVersion ?? 'default'}.sdk/`);
    const code = apiVersion === undefined
      ? await sdkCommand(
        file.pathname,
        { out: out.pathname, name: 'Demo' },
        () => {},
      )
      : await quietly(() =>
        cli({
          _: ['sdk', file.pathname],
          out: out.pathname,
          name: 'Demo',
          'api-version': apiVersion,
        })
      );
    asserts.assertEquals(code, 0);
    const { app } = await import(file.href) as { app: Application };
    const mod = await import(new URL('mod.ts', out).href) as {
      Demo: new (options: Record<string, unknown>) => VersionedClient;
    };
    const client = new mod.Demo({ baseURL: 'http://rapid.test' });
    (client as unknown as { _fetch: Fetch })._fetch = async (input, init) =>
      await app.fetch(new Request(input as string, init));
    return {
      client,
      source: await readTextFile(new URL('Demo.ts', out).pathname),
    };
  }

  const dispose = () => removeDir(tmp.pathname, { recursive: true });

  it("a client has one version's schemas: the app's default unheaded, or --api-version with its header", async () => {
    try {
      const file = await entry('header', `{ default: 'v1' }`);
      const byDefault = await generate(file);
      asserts.assertEquals(await byDefault.client.getPostsId('7'), {
        title: 'old',
      });
      asserts.assertEquals(byDefault.source.includes('x-api-version'), false);
      asserts.assertEquals(await byDefault.client.getAuthors(), ['ada']);

      const v2 = await generate(file, 'v2');
      asserts.assertEquals(await v2.client.getPostsId('7'), { heading: 'new' });
      // Only v1 declares /authors: the server answers v2 there with a 404.
      asserts.assertEquals('getAuthors' in v2.client, false);
    } finally {
      await dispose();
    }
  });

  it('sends the version the way the app reads it: a named header, Accept or the path', async () => {
    try {
      for (
        const [name, versioning] of [
          ['named', `{ identifier: 'x-shop-version' }`],
          ['accept', `{ mode: 'accept', identifier: 'shop' }`],
          ['path', `{ mode: 'path' }`],
        ] as const
      ) {
        const { client } = await generate(await entry(name, versioning), 'v2');
        asserts.assertEquals(
          await client.getPostsId('7'),
          { heading: 'new' },
          name,
        );
      }
    } finally {
      await dispose();
    }
  });

  it('refuses a versioned app with no version to pick, and a version no route declares', async () => {
    try {
      const out = new URL('out/', tmp).pathname;
      const open = await entry('open', `{}`);
      asserts.assertEquals(await sdkCommand(open.pathname, { out }), 1);
      asserts.assertEquals(
        await sdkCommand(open.pathname, { out, apiVersion: 'v9' }),
        1,
      );
    } finally {
      await dispose();
    }
  });
});
