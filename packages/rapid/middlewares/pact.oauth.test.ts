/**
 * @fileoverview `pactAuth({ oauth })` against a real `@tundralibs/pact`:
 * access tokens at the address they were issued for, what stays refused
 * there and elsewhere, and what the 401 and the 403 tell the client.
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { sha256 } from '@tundralibs/crypt';
import {
  Pact,
  type PactAuthContext,
  type PactGrantKey,
  type PactStoredSession,
  serializeGrants,
} from '@tundralibs/pact';
import type { PactStoredAccessToken } from '@tundralibs/pact/types';
import { Application } from '../Application.ts';
import { SOCKETContext } from '../context/SOCKETContext.ts';
import { openapi } from '../endpoints/openapi.ts';
import { RapidError } from '../errors/mod.ts';
import { mcp } from '../mcp/mcp.ts';
import type { RapidApplicationOptions, RapidContext } from '../types/mod.ts';
import { pactAuth, type PactAuthOptions } from './pact.ts';

type OAuth = NonNullable<PactAuthOptions['oauth']>;
type Grants = Partial<Record<PactGrantKey<'Posts' | 'Admin'>, bigint>>;

const HOST = 'https://app.test';
const MCP = `${HOST}/mcp`;
const META =
  `resource_metadata="${HOST}/.well-known/oauth-protected-resource/mcp"`;
const KEY = { authorization: 'ApiKey k1:s1' };
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

/** An app over one person, one API key and the access tokens a test issues. */
async function setup(
  options: PactAuthOptions = {},
  server: RapidApplicationOptions['server'] = {},
) {
  const person = { grants: { Posts: 3n, Admin: 1n } as Grants };
  const tokens = new Map<string, PactStoredAccessToken>();
  const sessions = new Map<string, PactStoredSession>();
  /** Every `scopesFor` call, as `module:permission`. */
  const asked: string[] = [];
  const pact = Pact.create({
    bits: { READ: 1n, EDIT: 2n },
    modulePermissions: { Posts: ['READ', 'EDIT'], Admin: ['READ'] },
    hooks: {
      getUser: (query) =>
        query.by === 'ID' && query.id === 'ada'
          ? {
            id: 'ada',
            status: 'ACTIVE',
            grants: serializeGrants(person.grants),
          }
          : null,
      getApiKey: (id) =>
        id === 'k1'
          ? {
            id,
            status: 'ACTIVE',
            secret: 's1',
            grants: serializeGrants({ Posts: 1n }),
          }
          : null,
      saveSession: (session) => {
        sessions.set(session.id, session);
      },
      getSession: (id) => sessions.get(id) ?? null,
      deleteSession: (id) => {
        sessions.delete(id);
      },
      getAccessToken: (id) => tokens.get(id) ?? null,
    },
  });
  const auth = pactAuth(pact, {
    bearer: { cookie: 'sid' },
    ...options,
    oauth: {
      resources: [{ url: MCP, scopes: ['posts:read'] }],
      scopesFor: (_auth, module, permission) => {
        asked.push(`${module}:${permission}`);
        return permission === 'EDIT' ? ['posts:write'] : undefined;
      },
      ...options.oauth,
    } as OAuth,
  });
  const app = await Application.initialize({
    name: 'pact-oauth',
    server: { port: 0, ...server },
    logger: { handlers: [] },
  });
  app.auth(auth.binding);
  app.get('/who', who);
  app.get('/edit', { access: 'Posts:EDIT' }, who);
  let issued = 0;
  /** An access token for `MCP` that may read, unless `record` says otherwise. */
  const issue = async (
    { grants = { Posts: 1n }, ...record }:
      & Partial<Omit<PactStoredAccessToken, 'grants'>>
      & { grants?: Grants } = {},
  ): Promise<string> => {
    const token = `at-${++issued}`;
    const id = await sha256(token);
    tokens.set(id, {
      id,
      connectionId: 'c1',
      userId: 'ada',
      clientId: 'client',
      resource: MCP,
      scopes: ['posts:read'],
      expiresAt: new Date(Date.now() + 60_000),
      grants: serializeGrants(grants),
      ...record,
    });
    return token;
  };
  const revoke = async (token: string) => tokens.delete(await sha256(token));
  const { session } = await pact.createSession('ada');
  return { ...auth, app, asked, issue, person, pact, revoke, session };
}

/** How the caller got in, for a route or a tool. */
function describeCaller(ctx: RapidContext): Record<string, unknown> {
  const auth = ctx.auth as PactAuthContext | undefined;
  return auth === undefined
    ? { via: 'NONE' }
    : { via: auth.via, kind: auth.principal.kind };
}
const who = (ctx: RapidContext) => ({ content: describeCaller(ctx) });

/** The MCP address the tests call: one public tool and three guarded ones. */
const serve = (app: Application, path = '/mcp') =>
  mcp(app, { path })
    .tool('who', { description: 'Who.' }, (_input, ctx) => describeCaller(ctx))
    .tool('read', { description: 'Read.', access: 'Posts:READ' }, () => 'read')
    .tool('edit', { description: 'Edit.', access: 'Posts:EDIT' }, () => 'edit')
    .tool('either', {
      description: 'Either.',
      access: 'Nope:READ | Admin:READ | Posts:EDIT | Posts:READ',
    }, () => 'either');

type Answer = {
  status: number;
  challenge: string | null;
  cookies: string[];
  body: Record<string, unknown>;
};
const answerOf = async (response: Response): Promise<Answer> => ({
  status: response.status,
  challenge: response.headers.get('www-authenticate'),
  cookies: response.headers.getSetCookie(),
  body: await response.json(),
});

const get = async (
  app: Application,
  path: string,
  headers: Record<string, string> = {},
) => answerOf(await app.fetch(new Request(`${HOST}${path}`, { headers })));

/** One MCP request; a tool's structured result is `body.result`. */
const ask = async (
  app: Application,
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string>,
  path = '/mcp',
) =>
  answerOf(
    await app.fetch(
      new Request(`${HOST}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'mcp-protocol-version': '2025-11-25',
          ...headers,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }),
    ),
  );
const call = (
  app: Application,
  name: string,
  headers: Record<string, string> = {},
  path?: string,
) => ask(app, 'tools/call', { name }, headers, path);
/** How the MCP address saw the caller, or the status it refused with. */
const callerAt = async (
  app: Application,
  headers: Record<string, string>,
) => {
  const { status, body } = await call(app, 'who', headers);
  if (status !== 200) return status;
  return (body.result as { structuredContent: { via: string } })
    .structuredContent.via;
};

describe('rapid.middlewares.pactAuth({ oauth }) — at the address', () => {
  it('a token issued for it runs the tools its grants and the person allow', async () => {
    const { app, issue } = await setup();
    serve(app);
    const token = bearer(await issue());
    const { body } = await call(app, 'who', token);
    asserts.assertEquals(
      (body.result as Record<string, unknown>).structuredContent,
      { via: 'OAUTH', kind: 'TOKEN' },
    );
    asserts.assertEquals((await call(app, 'read', token)).status, 200);
    asserts.assertEquals((await call(app, 'edit', token)).status, 403);
    asserts.assertEquals(
      (await call(app, 'edit', bearer(await issue({ grants: { Posts: 3n } }))))
        .status,
      200,
    );
  });

  it('refuses a token for another address, an expired one, a revoked one and a session', async () => {
    const { app, issue, revoke, session } = await setup();
    serve(app);
    const revoked = await issue();
    asserts.assertEquals(await callerAt(app, bearer(revoked)), 'OAUTH');
    await revoke(revoked);
    for (
      const [what, token] of [
        ['another address', await issue({ resource: `${HOST}/other` })],
        ['expired', await issue({ expiresAt: new Date(Date.now() - 1000) })],
        ['revoked', revoked],
        ['a session', session.token],
      ] as const
    ) {
      // `who` is public: a refused credential is never anonymous.
      const answer = await call(app, 'who', bearer(token));
      asserts.assertEquals(answer.status, 401, what);
      asserts.assertEquals(
        answer.challenge,
        `Bearer ${META}, scope="posts:read", error="invalid_token", Basic, ApiKey`,
        what,
      );
    }
  });

  it('a session cookie is not read there and not cleared, live or dead, and still works elsewhere', async () => {
    const { app, session } = await setup();
    serve(app);
    for (const token of [session.token, 'dead']) {
      const cookie = { cookie: `sid=${token}` };
      const open = await call(app, 'who', cookie);
      asserts.assertEquals([open.status, open.cookies], [200, []]);
      asserts.assertEquals(await callerAt(app, cookie), 'NONE');
      const guarded = await call(app, 'read', cookie);
      asserts.assertEquals([guarded.status, guarded.cookies], [401, []]);
      asserts.assertEquals(
        guarded.challenge,
        `Bearer ${META}, scope="posts:read", Basic, ApiKey`,
      );
    }
    const elsewhere = await get(app, '/who', {
      cookie: `sid=${session.token}`,
    });
    asserts.assertEquals(elsewhere.body.via, 'SESSION');
  });

  it('the cookie of a caller without a token stays under optional: false too', async () => {
    const { app } = await setup({ optional: false });
    serve(app);
    const answer = await call(app, 'who', { cookie: 'sid=dead' });
    asserts.assertEquals([answer.status, answer.cookies], [401, []]);
    asserts.assertEquals(
      answer.challenge,
      `Bearer ${META}, scope="posts:read", Basic, ApiKey`,
    );
  });

  it('an API key works there', async () => {
    const { app } = await setup();
    serve(app);
    asserts.assertEquals(await callerAt(app, KEY), 'APIKEY');
    asserts.assertEquals((await call(app, 'read', KEY)).status, 200);
  });

  it('a token follows its person: a permission lost between two calls is lost', async () => {
    const { app, issue, person } = await setup();
    serve(app);
    const token = bearer(await issue());
    asserts.assertEquals((await call(app, 'read', token)).status, 200);
    person.grants = { Admin: 1n };
    asserts.assertEquals((await call(app, 'read', token)).status, 403);
  });

  it('a token is refused on every other route, with the plain challenge', async () => {
    const { app, issue } = await setup();
    const answer = await get(app, '/who', bearer(await issue()));
    asserts.assertEquals(answer.status, 401);
    asserts.assertEquals(answer.challenge, 'Bearer, Basic, ApiKey');
  });

  it('with no other scheme accepted, only the address sends a challenge', async () => {
    const { app } = await setup({ schemes: [] });
    serve(app);
    asserts.assertEquals(
      (await call(app, 'read')).challenge,
      `Bearer ${META}, scope="posts:read"`,
    );
    const elsewhere = await get(app, '/edit');
    asserts.assertEquals([elsewhere.status, elsewhere.challenge], [401, null]);
  });

  it('an address without a path is the whole app, sockets included', async () => {
    const { app, binding, issue, session } = await setup({
      oauth: { resources: [HOST] },
    });
    const cookie = { cookie: `sid=${session.token}` };
    const token = bearer(await issue({ resource: HOST }));
    asserts.assertEquals((await get(app, '/who', token)).body.via, 'OAUTH');
    asserts.assertEquals((await get(app, '/who', cookie)).body.via, 'NONE');
    asserts.assertEquals(
      (await get(app, '/who', bearer(session.token))).status,
      401,
    );
    const frame = frameOn(app, binding);
    asserts.assertEquals(await frame(cookie), 'NONE');
    asserts.assertEquals(await frame(bearer(session.token)), 401);
    asserts.assertEquals(await frame(token), 401);
    asserts.assertEquals(await frame(KEY), 'APIKEY');
  });
});

/** How a socket frame's caller is seen, from its upgrade request's headers. */
const frameOn = (
  app: Application,
  binding: Awaited<ReturnType<typeof setup>>['binding'],
) =>
async (headers: Record<string, string>) => {
  const ctx = new SOCKETContext(app, {
    connection: { id: 'conn', query: {}, headers: new Headers(headers) },
    command: 'who',
    payload: {},
  });
  try {
    const auth = await binding.authenticate(ctx) as PactAuthContext | undefined;
    return auth?.via ?? 'NONE';
  } catch (error) {
    asserts.assertInstanceOf(error, RapidError);
    return error.status;
  }
};

describe('rapid.middlewares.pactAuth({ oauth }) — on a socket', () => {
  it('an access token is refused, since a socket runs every command of the app', async () => {
    const { app, binding, issue, session } = await setup();
    const frame = frameOn(app, binding);
    asserts.assertEquals(await frame(bearer(await issue())), 401);
    asserts.assertEquals(await frame(bearer(session.token)), 'SESSION');
    asserts.assertEquals(
      await frame({ cookie: `sid=${session.token}` }),
      'SESSION',
    );
  });
});

describe('rapid.middlewares.pactAuth({ oauth }) — every path that reaches the route', () => {
  /** Where a route is, what is listed for it, and the paths that serve it. */
  const REACHED: {
    server?: RapidApplicationOptions['server'];
    route: string;
    listed: string;
    others: string[];
    /** Same route, same check, but paths pact places by itself. */
    same?: string[];
    /** Not the route at all. */
    missing?: string[];
  }[] = [
    {
      route: '/mcp',
      listed: '/mcp',
      others: [],
      same: ['/mcp/', '/mcp//', '/x/../mcp', '/%2e/mcp', '/mcp?a=1'],
      missing: ['/MCP', '/%6dcp', '//mcp', '/mcp;a', '/mcp%2F'],
    },
    { route: '/mcp', listed: '/mcp/', others: ['/mcp'], same: ['/mcp//'] },
    {
      route: '/:org:/mcp',
      listed: '/acme/mcp',
      others: ['/%61cme/mcp', '/%61cme/mcp/', '/ACME/mcp', '/%41cme/mcp'],
      missing: ['/acme//mcp', '//acme/mcp', '/acme%2Fmcp'],
    },
    { route: '/:org:/mcp', listed: '/%61cme/mcp', others: ['/acme/mcp'] },
    {
      server: { api: { prefix: '/api' } },
      route: '/mcp',
      listed: '/mcp',
      others: ['/api/mcp', '/api/mcp/'],
      missing: ['/api//mcp', '/API/mcp', '/%61pi/mcp'],
    },
    {
      server: { api: { prefix: '/api' } },
      route: '/mcp',
      listed: '/api/mcp',
      others: ['/mcp', '/mcp/'],
    },
    {
      server: { versioning: { mode: 'path', default: 'v1' } },
      route: '/mcp',
      listed: '/v1/mcp',
      others: ['/mcp', '/v2/mcp'],
    },
    {
      server: {
        api: { prefix: '/api' },
        versioning: { mode: 'path', default: 'v1' },
      },
      route: '/mcp',
      listed: '/mcp',
      others: ['/api/mcp', '/v1/mcp', '/api/v1/mcp'],
    },
  ];
  for (
    const { server, route, listed, others, same = [], missing = [] } of REACHED
  ) {
    it(
      `${listed} listed for ${route}${
        server === undefined ? '' : ` with ${Object.keys(server).join(' and ')}`
      }`,
      async () => {
        const resource = `${HOST}${listed}`;
        const { app, issue, session } = await setup(
          { oauth: { resources: [resource] } },
          server,
        );
        app.get(route, who);
        const token = bearer(await issue({ resource }));
        const cookie = { cookie: `sid=${session.token}` };
        for (const path of [listed, ...same, ...others]) {
          const open = await get(app, path, cookie);
          asserts.assertEquals(
            [open.status, open.body.via, open.cookies],
            [200, 'NONE', []],
            `cookie at ${path}`,
          );
          const dead = await get(app, path, { cookie: 'sid=dead' });
          asserts.assertEquals(dead.cookies, [], `dead cookie at ${path}`);
          const refused = await get(app, path, bearer(session.token));
          asserts.assertEquals(refused.status, 401, `session at ${path}`);
          asserts.assert(refused.challenge !== null, `challenge at ${path}`);
          const key = await get(app, path, KEY);
          asserts.assertEquals(key.body.via, 'APIKEY', `key at ${path}`);
          // Only the address as listed takes the token.
          asserts.assertEquals(
            (await get(app, path, token)).status,
            others.includes(path) ? 401 : 200,
            `token at ${path}`,
          );
        }
        for (const path of missing) {
          asserts.assertEquals((await get(app, path)).status, 404, path);
        }
        asserts.assertEquals(
          (await get(app, '/who', cookie)).body.via,
          'SESSION',
        );
      },
    );
  }

  it('a token for one address does not reach a longer one by another spelling', async () => {
    const { app, issue } = await setup({
      oauth: { resources: [MCP, `${MCP}/admin`] },
    });
    app.get('/mcp/:area:', who);
    const token = bearer(await issue());
    asserts.assertEquals((await get(app, '/mcp/open', token)).status, 200);
    asserts.assertEquals((await get(app, '/mcp/admin', token)).status, 401);
    asserts.assertEquals((await get(app, '/mcp/%61dmin', token)).status, 401);
  });

  it('two versions listed apart each take their own token', async () => {
    const { app, issue } = await setup({
      oauth: { resources: [`${HOST}/v1/mcp`, `${HOST}/v2/mcp`] },
    }, { versioning: { mode: 'path' } });
    app.get('/mcp', who);
    for (const version of ['v1', 'v2']) {
      const token = bearer(
        await issue({ resource: `${HOST}/${version}/mcp` }),
      );
      for (const asked of ['v1', 'v2']) {
        asserts.assertEquals(
          (await get(app, `/${asked}/mcp`, token)).status,
          asked === version ? 200 : 401,
        );
      }
    }
  });

  it('listing the api prefix itself leaves sessions on the pages', async () => {
    const { app, issue, session } = await setup({
      oauth: { resources: [`${HOST}/api`] },
    }, { api: { prefix: '/api' } });
    const cookie = { cookie: `sid=${session.token}` };
    asserts.assertEquals((await get(app, '/who', cookie)).body.via, 'SESSION');
    const there = await get(app, '/api/who', cookie);
    asserts.assertEquals([there.body.via, there.cookies], ['NONE', []]);
    const token = bearer(await issue({ resource: `${HOST}/api` }));
    asserts.assertEquals((await get(app, '/api/who', token)).body.via, 'OAUTH');
  });

  it('a signed request at another spelling is still checked over the path it signed', async () => {
    const { app, pact } = await setup(
      { hmac: {} },
      { api: { prefix: '/api' } },
    );
    app.get('/mcp', who);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const digest = `sha-256=:${
      btoa(String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.digest('SHA-256', new Uint8Array()),
        ),
      ))
    }:`;
    const answer = await get(app, '/api/mcp', {
      'x-key-id': 'k1',
      'x-timestamp': timestamp,
      'x-signature': await pact.signFor(
        'k1',
        `GET\n/api/mcp\n${timestamp}\n${digest}`,
      ),
    });
    asserts.assertEquals(answer.body.via, 'HMAC');
  });
});

describe('rapid.middlewares.pactAuth({ oauth }) — what a 403 asks for', () => {
  const stepUp = (scope: string) =>
    `Bearer error="insufficient_scope", scope="${scope}", ${META}`;

  it('names the scopes scopesFor answers, and sends no header when it answers none', async () => {
    const { app, asked, issue } = await setup();
    serve(app);
    const token = bearer(await issue());
    const edit = await call(app, 'edit', token);
    asserts.assertEquals([edit.status, edit.challenge], [
      403,
      stepUp('posts:write'),
    ]);
    const nothing = bearer(await issue({ grants: {} }));
    const read = await call(app, 'read', nothing);
    asserts.assertEquals([read.status, read.challenge], [403, null]);
    asserts.assertEquals(asked, ['Posts:EDIT', 'Posts:READ']);
  });

  it('asks for each clause the catalog knows in turn, until one names scopes', async () => {
    const { app, asked, issue } = await setup();
    serve(app);
    const token = bearer(await issue({ grants: {} }));
    const answer = await call(app, 'either', token);
    asserts.assertEquals([answer.status, answer.challenge], [
      403,
      stepUp('posts:write'),
    ]);
    asserts.assertEquals(asked, ['Admin:READ', 'Posts:EDIT']);
  });

  it('a key and a session are told nothing', async () => {
    const { app, asked, person, session } = await setup();
    serve(app);
    person.grants = {};
    const key = await call(app, 'edit', KEY);
    asserts.assertEquals([key.status, key.challenge], [403, null]);
    const signedIn = await get(app, '/edit', bearer(session.token));
    asserts.assertEquals([signedIn.status, signedIn.challenge], [403, null]);
    asserts.assertEquals(asked, []);
  });

  it('challenge: false sends no header and asks nothing', async () => {
    const { app, asked, issue } = await setup({ challenge: false });
    serve(app);
    const edit = await call(app, 'edit', bearer(await issue()));
    asserts.assertEquals([edit.status, edit.challenge], [403, null]);
    const anonymous = await call(app, 'edit');
    asserts.assertEquals([anonymous.status, anonymous.challenge], [401, null]);
    asserts.assertEquals(asked, []);
  });

  it('a list that only asks never calls scopesFor', async () => {
    const { app, asked, issue } = await setup();
    mcp(app, { path: '/mcp', filter: 'access' })
      .tool('read', { description: 'R.', access: 'Posts:READ' }, () => 'read')
      .tool('edit', { description: 'E.', access: 'Posts:EDIT' }, () => 'edit');
    app.get('/mcp/openapi', openapi({ expose: 'ALL', filter: 'access' }));
    const token = bearer(await issue());
    const list = await ask(app, 'tools/list', {}, token);
    asserts.assertEquals(
      (list.body.result as { tools: { name: string }[] }).tools.map((t) =>
        t.name
      ),
      ['read'],
    );
    const document = await get(app, '/mcp/openapi', token);
    asserts.assertEquals(document.status, 200);
    asserts.assertEquals('/edit' in (document.body.paths as object), false);
    asserts.assertEquals([list.challenge, document.challenge], [null, null]);
    asserts.assertEquals(asked, []);
  });

  it('a check under a tenant asks for the tenant grant', async () => {
    const resource = `${HOST}/acme/mcp`;
    const { app, asked, issue, person } = await setup({
      tenant: (ctx) => ctx.type === 'HTTP' ? String(ctx.args.params.org) : null,
      oauth: {
        resources: [resource],
        scopesFor: (_auth, module, permission) => {
          asked.push(`${module}:${permission}`);
          return ['acme:write'];
        },
      },
    });
    serve(app, '/:org:/mcp');
    person.grants = { 'acme::Posts': 3n };
    const token = bearer(
      await issue({ resource, grants: { 'acme::Posts': 1n } }),
    );
    const at = '/acme/mcp';
    asserts.assertEquals((await call(app, 'read', token, at)).status, 200);
    const edit = await call(app, 'edit', token, at);
    asserts.assertEquals([edit.status, edit.challenge], [
      403,
      `Bearer error="insufficient_scope", scope="acme:write", ` +
      `resource_metadata="${HOST}/.well-known/oauth-protected-resource/acme/mcp"`,
    ]);
    asserts.assertEquals(asked, ['acme::Posts:EDIT']);
  });
});

describe('rapid.middlewares.pactAuth({ oauth }) — the authorize() middleware', () => {
  it('answers as an access string does, for the surface asked', async () => {
    const resource = `${HOST}/api/mcp`;
    const { app, authorize, issue } = await setup({
      oauth: { resources: [resource] },
      surfaces: { api: { schemes: ['APIKEY'] } },
    }, { api: { prefix: '/api' } });
    app.get('/mcp/edit', authorize('Posts', 'EDIT'), who);
    app.get('/checked', authorize('Posts', 'EDIT'), who);
    const meta =
      `resource_metadata="${HOST}/.well-known/oauth-protected-resource/api/mcp"`;
    const anonymous = await get(app, '/api/mcp/edit');
    asserts.assertEquals([anonymous.status, anonymous.challenge], [
      401,
      `Bearer ${meta}, ApiKey`,
    ]);
    asserts.assertEquals((await get(app, '/api/checked')).challenge, 'ApiKey');
    const reader = await get(
      app,
      '/api/mcp/edit',
      bearer(await issue({ resource })),
    );
    asserts.assertEquals([reader.status, reader.challenge], [
      403,
      `Bearer error="insufficient_scope", scope="posts:write", ${meta}`,
    ]);
  });

  it('sends the scopes for a check under a tenant too', async () => {
    const { app, asked, authorize, issue, person } = await setup({
      tenant: () => 'acme',
    });
    app.get('/mcp/edit', authorize('Posts', 'EDIT'), who);
    person.grants = { 'acme::Posts': 3n };
    const token = bearer(await issue({ grants: { 'acme::Posts': 1n } }));
    const answer = await get(app, '/mcp/edit', token);
    asserts.assertEquals([answer.status, answer.challenge], [
      403,
      `Bearer error="insufficient_scope", scope="posts:write", ${META}`,
    ]);
    const key = await get(app, '/mcp/edit', KEY);
    asserts.assertEquals([key.status, key.challenge], [403, null]);
    asserts.assertEquals(asked, ['acme::Posts:EDIT']);
  });
});
