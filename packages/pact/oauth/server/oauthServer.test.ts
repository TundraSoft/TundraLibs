/**
 * @fileoverview Tests for the sign-in server: what a request to connect may
 * ask for, what a code and a refresh token are exchanged for, and every way
 * each of them is refused.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { sha256 } from '@tundralibs/crypt/digest';
import { createPactMiddleware } from '../../middleware/mod.ts';
import { Pact, PactError, serializeGrants } from '../../mod.ts';
import type {
  PactOAuthServer,
  PactOAuthServerClient,
  PactOAuthServerHooks,
  PactOAuthServerOptions,
  PactOAuthServerReply,
  PactStoredAccessToken,
  PactStoredOAuthCode,
  PactStoredOAuthConnection,
} from '../../types/mod.ts';
import { oauthServer, serverMetadataUrl } from './mod.ts';

const ISSUER = 'https://id.dev';
const MCP = 'https://api.dev/mcp';
const CALLBACK = 'https://web.dev/cb';
/** A client named by the address of its document. */
const DOCUMENT = 'https://app.dev/client.json';
/** RFC 7636, appendix B. */
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const CONFIDENTIAL = 'back office:1';
const SECRET = 's+c %:ret';

type Changes = Record<string, string | readonly string[] | null>;

/** `base` with some parameters replaced, repeated (a list) or left out. */
function form(base: Changes, changes: Changes = {}): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...base, ...changes })) {
    for (const one of value === null ? [] : [value].flat()) {
      params.append(name, one);
    }
  }
  return params;
}

const query = (changes?: Changes) =>
  form({
    response_type: 'code',
    client_id: 'web',
    redirect_uri: CALLBACK,
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    resource: MCP,
    scope: 'posts:read posts:write',
    state: 'a b&c',
  }, changes);

const basic = (id: string, secret: string) =>
  `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}`;

const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/** An app: people, clients, and tables whose rows are copies. */
async function app(
  options: Partial<PactOAuthServerOptions> = {},
  copy: <T>(value: T) => T = structuredClone,
) {
  const people = new Set(['ada']);
  const clients = new Map<string, PactOAuthServerClient>([
    ['web', { id: 'web', name: 'Web', redirectUris: [CALLBACK] }],
    ['two', { id: 'two', name: 'Two', redirectUris: [CALLBACK] }],
    [DOCUMENT, {
      id: DOCUMENT,
      name: '<b>App</b>',
      uri: 'https://app.dev/',
      redirectUris: ['http://localhost/cb'],
      grantTypes: ['authorization_code', 'refresh_token'],
    }],
    [CONFIDENTIAL, {
      id: CONFIDENTIAL,
      name: 'Back office',
      redirectUris: [CALLBACK],
      grantTypes: ['refresh_token'],
      secretHash: await sha256(SECRET),
    }],
  ]);
  const codes = new Map<string, PactStoredOAuthCode>();
  const connections = new Map<string, PactStoredOAuthConnection>();
  const tokens = new Map<string, PactStoredAccessToken>();
  /** Why connections ended, and everything a hook was ever handed. */
  const ended: string[] = [];
  const handed: unknown[] = [];
  const read = <T>(table: Map<string, T>, id: string): T | null => {
    const row = table.get(id);
    return row === undefined ? null : copy(row);
  };
  const hooks: PactOAuthServerHooks = {
    getClient: (id) => clients.get(id) ?? null,
    saveCode: (record) => void codes.set(record.id, copy(record)),
    consumeCode: (id) => {
      const record = read(codes, id);
      codes.delete(id);
      return Promise.resolve(record);
    },
    saveConnection: (record) => void connections.set(record.id, copy(record)),
    getConnection: (id) => Promise.resolve(read(connections, id)),
    rotateConnection: (id, currentHash, next) => {
      const row = connections.get(id);
      if (row?.refreshHash !== currentHash) return Promise.resolve(false);
      connections.set(id, copy({ ...row, ...next }));
      return Promise.resolve(true);
    },
    deleteConnection: (id, reason) => {
      ended.push(reason);
      connections.delete(id);
      for (const [key, token] of tokens) {
        if (token.connectionId === id) tokens.delete(key);
      }
    },
    saveAccessToken: (record) => void tokens.set(record.id, copy(record)),
    getAccessToken: (id) => {
      const token = read(tokens, id);
      return token && {
        ...token,
        grants: serializeGrants({
          Post: token.scopes.includes('posts:write') ? 3n : 1n,
        }),
      };
    },
  };
  const watched = Object.fromEntries(
    Object.entries(hooks).map(([name, hook]) => [
      name,
      (...args: unknown[]) => {
        handed.push(...args);
        // Looked up late, so that a test can replace a hook.
        return (hooks[name as keyof PactOAuthServerHooks] as typeof hook & {
          (...args: unknown[]): unknown;
        })(...args);
      },
    ]),
  ) as unknown as PactOAuthServerHooks;
  const pact = Pact.create({
    bits: { READ: 1n, EDIT: 2n },
    modulePermissions: { Post: ['READ', 'EDIT'] },
    hooks: {
      getPrincipal: (id) =>
        people.has(id) ? { kind: 'USER', id, grants: { Post: 3n } } : null,
      getApiKey: (id) =>
        id === 'key'
          ? { id, status: 'ACTIVE', secret: 'x', grants: serializeGrants({}) }
          : null,
      getAccessToken: watched.getAccessToken,
    },
  });
  const serve = (more: Partial<PactOAuthServerOptions> = {}) =>
    oauthServer(pact, {
      issuer: ISSUER,
      resources: [MCP],
      hooks: watched,
      ...options,
      ...more,
    });
  const ai = serve();
  return {
    ai,
    clients,
    codes,
    connections,
    ended,
    handed,
    hooks,
    pact,
    people,
    serve,
    tokens,
    /** The only row of the connections table. */
    connection: () => {
      asserts.assertStrictEquals(connections.size, 1);
      return [...connections.values()][0]!;
    },
    /** Change the only connection, as time or another process would. */
    amend: (changes: Partial<PactStoredOAuthConnection>) => {
      for (const [id, row] of connections) {
        connections.set(id, { ...row, ...changes });
      }
    },
  };
}

type App = Awaited<ReturnType<typeof app>>;

/** Approve a request and take the code out of the address. */
async function approved(
  ai: PactOAuthServer,
  changes: Changes = {},
  scopes: readonly string[] = ['posts:read'],
  metadata?: Record<string, unknown>,
): Promise<string> {
  const url = await ai.approve(query(changes), {
    userId: 'ada',
    scopes,
    metadata,
  });
  return new URL(url).searchParams.get('code')!;
}

const exchange = (code: string, changes?: Changes) =>
  form({
    grant_type: 'authorization_code',
    client_id: 'web',
    code,
    code_verifier: VERIFIER,
    redirect_uri: CALLBACK,
    resource: MCP,
  }, changes);

const refresh = (token: string, changes?: Changes) =>
  form({
    grant_type: 'refresh_token',
    client_id: DOCUMENT,
    refresh_token: token,
  }, changes);

/** A client that gets refresh tokens, connected. */
async function connected(
  { ai }: App,
  scopes: readonly string[] = ['posts:read', 'posts:write'],
  metadata?: Record<string, unknown>,
) {
  const asked = { client_id: DOCUMENT, redirect_uri: 'http://localhost:9/cb' };
  const code = await approved(ai, asked, scopes, metadata);
  const reply = await ai.token(exchange(code, asked));
  asserts.assertStrictEquals(reply.status, 200);
  const { access_token, refresh_token } = JSON.parse(reply.body);
  return {
    code,
    access: access_token as string,
    refreshToken: refresh_token as string,
  };
}

/** The status and the error code of a refusal, which is never cached. */
function refusal(reply: PactOAuthServerReply): string {
  asserts.assertStrictEquals(reply.headers['cache-control'], 'no-store');
  asserts.assertStrictEquals(reply.headers['content-type'], 'application/json');
  const { error, error_description, ...rest } = JSON.parse(reply.body);
  asserts.assertEquals(rest, {});
  // RFC 6749, section 5.2.
  asserts.assertMatch(error_description, /^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/);
  return `${reply.status} ${error}`;
}

const near = (date: Date | string, seconds: number) =>
  asserts.assertAlmostEquals(
    new Date(date).getTime(),
    Date.now() + seconds * 1000,
    5000,
  );

const optionError = async (run: () => unknown, code = 'INVALID_OPTION') => {
  const error = await asserts.assertRejects(
    // deno-lint-ignore require-await
    async () => run(),
    PactError,
  );
  asserts.assertStrictEquals(error.code, code);
  return String(error.context.option ?? error.context.hook);
};

describe('oauthServer', () => {
  it('refuses options it cannot work with', async () => {
    const { serve } = await app();
    const cases: [Partial<PactOAuthServerOptions>, string][] = [
      [{ issuer: 'http://id.dev' }, 'issuer'],
      [{ issuer: 'https://id.dev?' }, 'issuer'],
      [{ issuer: 'https://id.dev?a=1' }, 'issuer'],
      [{ issuer: 'https://id.dev#a' }, 'issuer'],
      [{ issuer: 'https://a:b@id.dev' }, 'issuer'],
      [{ resources: [] }, 'resources'],
      [{ resources: [MCP, 'http://api.dev'] }, 'resources[1]'],
      // Both would answer to one `resource` parameter.
      [{ resources: [MCP, 'HTTPS://API.dev/mcp/'] }, 'resources[1]'],
      [{ scopes: ['a b'] }, 'scopes'],
      [{ scopes: ['offline_access'] }, 'scopes'],
      [{ endpoints: { authorize: '/authorize' } }, 'endpoints.authorize'],
      [{ endpoints: { token: 'http://id.dev/token' } }, 'endpoints.token'],
      [{ endpoints: { revoke: 'https://id.dev/#r' } }, 'endpoints.revoke'],
      [{ accessTtl: 0 }, 'accessTtl'],
      [{ accessTtl: 1.5 }, 'accessTtl'],
      [{ refreshTtl: Infinity }, 'refreshTtl'],
      // An access token would outlive the connection that can end it.
      [{ accessTtl: 10, refreshTtl: 9 }, 'refreshTtl'],
      [{ refreshTtl: 525_601 }, 'refreshTtl'],
      [{ refreshGrace: -1 }, 'refreshGrace'],
      [{ refreshGrace: 3601 }, 'refreshGrace'],
    ];
    for (const [options, option] of cases) {
      asserts.assertStrictEquals(
        await optionError(() => serve(options)),
        option,
      );
    }
  });

  it('refuses to start without one of its hooks', async () => {
    const { hooks, serve } = await app();
    asserts.assertStrictEquals(Object.keys(hooks).length, 9);
    for (const hook of Object.keys(hooks)) {
      asserts.assertStrictEquals(
        await optionError(
          () => serve({ hooks: { ...hooks, [hook]: undefined } }),
          'MISSING_HOOK',
        ),
        hook,
      );
    }
  });

  it('describes itself to clients', async () => {
    const { ai, serve } = await app();
    const auth = ['client_secret_basic', 'client_secret_post', 'none'];
    const document = {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/oauth/authorize`,
      token_endpoint: `${ISSUER}/oauth/token`,
      revocation_endpoint: `${ISSUER}/oauth/revoke`,
      scopes_supported: ['offline_access'],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: auth,
      revocation_endpoint_auth_methods_supported: auth,
      authorization_response_iss_parameter_supported: true,
    };
    asserts.assertEquals(ai.metadata(), document);
    asserts.assertEquals(
      serve({
        issuer: `${ISSUER}/one/`,
        scopes: ['posts:read'],
        endpoints: { token: 'https://token.dev/t' },
        clientDocuments: true,
      }).metadata(),
      {
        ...document,
        // Verbatim: clients compare it with the address they started from.
        issuer: `${ISSUER}/one/`,
        authorization_endpoint: `${ISSUER}/one/oauth/authorize`,
        token_endpoint: 'https://token.dev/t',
        revocation_endpoint: `${ISSUER}/one/oauth/revoke`,
        scopes_supported: ['posts:read', 'offline_access'],
        client_id_metadata_document_supported: true,
      },
    );
  });
});

describe('serverMetadataUrl', () => {
  it('puts the well-known part between the host and the path', async () => {
    const known = '/.well-known/oauth-authorization-server';
    const cases = {
      'https://id.dev': `https://id.dev${known}`,
      'https://id.dev/': `https://id.dev${known}`,
      'https://id.dev/one': `https://id.dev${known}/one`,
      // RFC 8414 drops the last slash, where RFC 9728 keeps it.
      'https://id.dev/one/': `https://id.dev${known}/one`,
      'http://localhost:8000/a/b': `http://localhost:8000${known}/a/b`,
    };
    for (const [issuer, expected] of Object.entries(cases)) {
      asserts.assertStrictEquals(serverMetadataUrl(issuer), expected);
    }
    for (const issuer of ['http://id.dev', 'https://id.dev?a', '/id', '']) {
      asserts.assertStrictEquals(
        await optionError(() => serverMetadataUrl(issuer)),
        'issuer',
      );
    }
  });
});

describe('oauthServer.authorize', () => {
  it('says what a consent page has to show', async () => {
    const { ai } = await app();
    const web = {
      ok: true as const,
      client: { id: 'web', name: 'Web' },
      redirectHost: 'web.dev',
      loopback: false,
      scopes: ['posts:read', 'posts:write'],
      resource: MCP,
    };
    asserts.assertEquals(await ai.authorize(query()), web);
    asserts.assertEquals(await ai.authorize(`?${query()}`), web);
    asserts.assertEquals(
      await ai.authorize(query({
        client_id: DOCUMENT,
        redirect_uri: 'http://localhost:51004/cb',
        scope: null,
      })),
      {
        ok: true,
        client: { id: DOCUMENT, name: '<b>App</b>', uri: 'https://app.dev/' },
        clientHost: 'app.dev',
        redirectHost: 'localhost:51004',
        loopback: true,
        scopes: [],
        resource: MCP,
      },
    );
  });

  it("sends nobody to an address that is not the client's", async () => {
    const { ai, clients } = await app();
    const outcome = async (registered: string, asked: string) => {
      clients.set('web', { id: 'web', name: '', redirectUris: [registered] });
      const request = await ai.authorize(query({ redirect_uri: asked }));
      if (request.ok) return request.redirectHost;
      asserts.assertStrictEquals(request.error, 'invalid_request');
      asserts.assertStrictEquals(request.returnUrl, undefined);
      return null;
    };
    const accepted: [string, string, string][] = [
      ['https://web.dev/cb?a=1', 'https://web.dev/cb?a=1', 'web.dev'],
      ['https://web.dev:8443/cb', 'https://web.dev:8443/cb', 'web.dev:8443'],
      ['http://127.0.0.1/cb', 'http://127.0.0.1:9/cb', '127.0.0.1:9'],
      ['http://127.0.0.1:1/cb', 'http://127.0.0.1/cb', '127.0.0.1'],
      ['http://[::1]/cb', 'http://[::1]:9/cb', '[::1]:9'],
      ['http://localhost:1/cb?a=1', 'http://localhost:9/cb?a=1', 'localhost:9'],
      ['http://localhost', 'http://localhost:9', 'localhost:9'],
    ];
    for (const [registered, asked, host] of accepted) {
      asserts.assertStrictEquals(await outcome(registered, asked), host, asked);
    }
    const local = 'http://127.0.0.1/cb';
    const refused: [string, string][] = [
      [CALLBACK, 'https://web.dev/cb/'],
      [CALLBACK, 'https://web.dev/CB'],
      [CALLBACK, 'https://web.dev/cb?a=1'],
      [CALLBACK, 'https://web.dev/cb/../evil'],
      [CALLBACK, 'https://web.dev:443/cb'],
      [CALLBACK, 'https://web.dev:8443/cb'],
      [CALLBACK, 'http://web.dev/cb'],
      [CALLBACK, 'https://web.dev.evil.dev/cb'],
      [CALLBACK, 'https://web.dev@evil.dev/cb'],
      [CALLBACK, 'https://evil.dev/cb'],
      [CALLBACK, `${CALLBACK}#`],
      [local, 'http://localhost/cb'],
      [local, 'https://127.0.0.1/cb'],
      [local, 'http://127.0.0.1/other'],
      [local, 'http://127.0.0.1/cb?a=1'],
      [local, 'http://127.0.0.1:9@evil.dev/cb'],
      [local, 'http://127.0.0.1.evil.dev/cb'],
      [local, 'http://127.0.0.1:9.evil.dev/cb'],
      [local, 'http://127.0.0.1:99999/cb'],
      [local, 'http://127.0.0.1:/cb'],
      ['http://localhost/cb', 'http://localhost.evil.dev/cb'],
      ['https://localhost/cb', 'https://localhost:9/cb'],
      ['http://localhost/cb', 'http://localhost:9\\@evil.dev/cb'],
      // Registered, yet never usable.
      ['http://web.dev/cb', 'http://web.dev/cb'],
      ['http://127.0.0.1.evil.dev/', 'http://127.0.0.1.evil.dev/'],
      ['http://127.0.0.2/cb', 'http://127.0.0.2/cb'],
      ['web:/cb', 'web:/cb'],
      ['javascript:alert(1)', 'javascript:alert(1)'],
      ['https://a:b@web.dev/', 'https://a:b@web.dev/'],
      ['https://web.dev/#a', 'https://web.dev/#a'],
      ['https://web.dev/"', 'https://web.dev/"'],
    ];
    for (const [registered, asked] of refused) {
      asserts.assertStrictEquals(await outcome(registered, asked), null, asked);
    }
  });

  it('lets only a registered client with one address leave it out', async () => {
    const { ai, clients } = await app();
    const asked = async (changes: Changes) => {
      const request = await ai.authorize(
        query({ redirect_uri: null, ...changes }),
      );
      if (request.ok) return request.redirectHost;
      asserts.assertStrictEquals(request.returnUrl, undefined);
      return request.error;
    };
    asserts.assertStrictEquals(await asked({}), 'web.dev');
    asserts.assertStrictEquals(await asked({ redirect_uri: '' }), 'web.dev');
    asserts.assertStrictEquals(
      await asked({ client_id: DOCUMENT }),
      'invalid_request',
    );
    for (
      const redirectUris of [
        [],
        ['web:/cb'],
        [CALLBACK, 'https://web.dev/other'],
      ]
    ) {
      clients.set('web', { id: 'web', name: 'Web', redirectUris });
      asserts.assertStrictEquals(await asked({}), 'invalid_request');
    }
  });

  it('gives no address for a client it does not know', async () => {
    const { ai, hooks, handed } = await app();
    const refused = async (changes: Changes) => {
      const request = await ai.authorize(query(changes));
      asserts.assert(!request.ok);
      asserts.assertStrictEquals(request.returnUrl, undefined);
      return request.error;
    };
    for (
      const [changes, error] of [
        [{ client_id: null }, 'invalid_request'],
        [{ client_id: '' }, 'invalid_request'],
        [{ client_id: ['web', 'web'] }, 'invalid_request'],
        [{ redirect_uri: [CALLBACK, CALLBACK] }, 'invalid_request'],
        [{ client_id: 'nobody' }, 'invalid_client'],
        [{ client_id: '__proto__' }, 'invalid_client'],
      ] as [Changes, string][]
    ) {
      asserts.assertStrictEquals(await refused(changes), error);
    }
    handed.length = 0;
    for (const id of ['web\0', 'wéb', 'https://', 'https://a:b@app.dev/x']) {
      asserts.assertStrictEquals(
        await refused({ client_id: id }),
        'invalid_client',
      );
    }
    asserts.assertEquals(handed, []);
    // A store that compares without case is not proof of the client.
    hooks.getClient = () => ({ id: 'Web', name: '', redirectUris: [CALLBACK] });
    asserts.assertStrictEquals(await refused({}), 'invalid_client');
  });

  it('tells the app when it gave a secret to an https:// client', async () => {
    const { ai, clients } = await app();
    clients.set(DOCUMENT, { ...clients.get(DOCUMENT)!, secretHash: 'x' });
    const error = await asserts.assertRejects(
      () => ai.authorize(query({ client_id: DOCUMENT })),
      PactError,
      'secretHash',
    );
    asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
    asserts.assertStrictEquals(error.context.option, 'hooks.getClient');
  });

  it('explains every other refusal in the address it returns', async () => {
    const { ai } = await app();
    const cases: [Changes, string][] = [
      [{ response_type: null }, 'invalid_request'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
      [{ response_type: 'code id_token' }, 'unsupported_response_type'],
      [{ response_type: ['code', 'code'] }, 'invalid_request'],
      [{ code_challenge: null }, 'invalid_request'],
      [{ code_challenge: CHALLENGE.slice(1) }, 'invalid_request'],
      [{ code_challenge: `${CHALLENGE}=` }, 'invalid_request'],
      [{ code_challenge: [CHALLENGE, CHALLENGE] }, 'invalid_request'],
      [{ code_challenge_method: null }, 'invalid_request'],
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ code_challenge_method: 's256' }, 'invalid_request'],
      [{ resource: 'https://other.dev/mcp' }, 'invalid_target'],
      [{ resource: [MCP, MCP] }, 'invalid_target'],
      [{ scope: 'a"b' }, 'invalid_scope'],
      [{ scope: 'posts:read  posts:write' }, 'invalid_scope'],
      [{ scope: ['a', 'b'] }, 'invalid_request'],
    ];
    for (const [changes, error] of cases) {
      const request = await ai.authorize(query(changes));
      asserts.assert(!request.ok);
      asserts.assertStrictEquals(request.error, error);
      asserts.assertNotStrictEquals(request.description, '');
      asserts.assertStrictEquals(
        request.returnUrl,
        `${CALLBACK}?error=${error}&state=a+b%26c&iss=https%3A%2F%2Fid.dev`,
      );
    }
  });

  it('keeps the query of the redirect address as it is', async () => {
    const { ai, clients } = await app();
    const back = async (redirectUri: string, state: Changes) => {
      clients.set('web', { id: 'web', name: '', redirectUris: [redirectUri] });
      return await ai.deny(query({ redirect_uri: redirectUri, ...state }));
    };
    const tail = 'error=access_denied&iss=https%3A%2F%2Fid.dev';
    const base = 'https://web.dev/cb?a=%20b+c&a=%7E';
    asserts.assertStrictEquals(
      await back(base, { state: null }),
      `${base}&${tail}`,
    );
    asserts.assertStrictEquals(
      await back('https://web.dev/cb?', { state: '' }),
      `https://web.dev/cb?${tail}`,
    );
    // A state that was sent twice is not one that can be returned.
    const request = await ai.authorize(
      query({ redirect_uri: 'https://web.dev/cb?', state: ['a', 'b'] }),
    );
    asserts.assert(!request.ok);
    asserts.assertStrictEquals(
      request.returnUrl,
      'https://web.dev/cb?error=invalid_request&iss=https%3A%2F%2Fid.dev',
    );
  });

  it('answers with the configured spelling of a resource', async () => {
    const { serve } = await app();
    const one = serve({ resources: ['https://api.dev/'] });
    const two = serve({ resources: [MCP, 'https://api.dev/other/'] });
    const asked = async (ai: PactOAuthServer, resource: string | null) => {
      const request = await ai.authorize(query({ resource }));
      return request.ok ? request.resource : request.error;
    };
    for (
      const [ai, resource, expected] of [
        [one, 'HTTPS://Api.Dev', 'https://api.dev/'],
        [one, 'https://api.dev/', 'https://api.dev/'],
        [one, null, 'https://api.dev/'],
        [one, '', 'https://api.dev/'],
        [one, 'https://api.dev//', 'invalid_target'],
        [two, 'https://API.dev/mcp/', MCP],
        [two, 'https://api.dev/other', 'https://api.dev/other/'],
        [two, 'https://api.dev/MCP', 'invalid_target'],
        [two, `${MCP}?a=1`, 'invalid_target'],
        [two, `${MCP}#a`, 'invalid_target'],
        [two, 'https://api.dev', 'invalid_target'],
        [two, null, 'invalid_target'],
      ] as [PactOAuthServer, string | null, string][]
    ) {
      asserts.assertStrictEquals(await asked(ai, resource), expected);
    }
  });

  it('ignores parameters it does not know, however they are named', async () => {
    const { ai } = await app();
    const params = query({ scope: 'a a' });
    for (const name of ['__proto__', 'constructor', 'toString', 'prompt']) {
      params.append(name, 'x');
      params.append(name, 'y');
    }
    const request = await ai.authorize(params);
    asserts.assert(request.ok);
    asserts.assertEquals(request.scopes, ['a']);
  });
});

describe('oauthServer.approve', () => {
  it('stores what was approved and returns a code to the client', async () => {
    const { ai, codes } = await app();
    const url = new URL(
      await ai.approve(query({ resource: 'https://API.dev/mcp/' }), {
        userId: 'ada',
        scopes: ['posts:read', 'posts:read'],
        metadata: { label: 'laptop' },
      }),
    );
    asserts.assertStrictEquals(`${url.origin}${url.pathname}`, CALLBACK);
    asserts.assertEquals([...url.searchParams.keys()], [
      'code',
      'state',
      'iss',
    ]);
    asserts.assertStrictEquals(url.searchParams.get('state'), 'a b&c');
    asserts.assertStrictEquals(url.searchParams.get('iss'), ISSUER);
    const [record] = [...codes.values()];
    const { expiresAt, ...rest } = record!;
    asserts.assertEquals(rest, {
      id: await sha256(url.searchParams.get('code')!),
      issuer: ISSUER,
      clientId: 'web',
      userId: 'ada',
      redirectUri: CALLBACK,
      resource: MCP,
      scopes: ['posts:read'],
      codeChallenge: CHALLENGE,
      refresh: false,
      metadata: { label: 'laptop' },
    });
    near(expiresAt, 60);
    asserts.assertNotStrictEquals(await approved(ai), await approved(ai));
  });

  it('checks the request, the scopes and the person again', async () => {
    const { ai, codes } = await app();
    const attempt = async (
      changes: Changes,
      answer: { userId?: string; scopes?: readonly string[] } = {},
    ) => {
      const error = await asserts.assertRejects(
        () =>
          ai.approve(query(changes), { userId: 'ada', scopes: [], ...answer }),
        PactError,
      );
      return [error.code, error.context.error];
    };
    const invalid = 'OAUTH_REQUEST_INVALID';
    asserts.assertEquals(await attempt({ client_id: 'nobody' }), [
      invalid,
      'invalid_client',
    ]);
    asserts.assertEquals(await attempt({ code_challenge: null }), [
      invalid,
      'invalid_request',
    ]);
    asserts.assertEquals(
      await attempt({ scope: 'posts:read' }, { scopes: ['posts:write'] }),
      [invalid, 'invalid_scope'],
    );
    asserts.assertEquals(
      await attempt({ scope: 'posts:read' }, { scopes: ['offline_access'] }),
      [invalid, 'invalid_scope'],
    );
    asserts.assertEquals(
      await attempt({ scope: null }, { scopes: ['posts read'] }),
      [invalid, 'invalid_scope'],
    );
    for (const userId of ['nobody', 'key', '']) {
      asserts.assertEquals(await attempt({}, { userId }), [
        'INVALID_CREDENTIALS',
        undefined,
      ]);
    }
    asserts.assertStrictEquals(codes.size, 0);
  });

  it('lets the app choose the scopes when the client named none', async () => {
    const { ai, codes } = await app();
    await approved(ai, { scope: null }, ['posts:write']);
    asserts.assertEquals([...codes.values()][0]?.scopes, ['posts:write']);
  });

  it('refuses for the person without storing anything', async () => {
    const { ai, codes } = await app();
    asserts.assertStrictEquals(
      await ai.deny(`${query()}`),
      `${CALLBACK}?error=access_denied&state=a+b%26c&iss=https%3A%2F%2Fid.dev`,
    );
    const error = await asserts.assertRejects(
      () => ai.deny(query({ redirect_uri: 'https://evil.dev' })),
      PactError,
    );
    asserts.assertStrictEquals(error.code, 'OAUTH_REQUEST_INVALID');
    asserts.assertStrictEquals(codes.size, 0);
  });
});

describe('oauthServer.token with a code', () => {
  it('connects the client, whatever a store does to dates', async () => {
    for (const copy of [structuredClone, jsonCopy]) {
      const { ai, connection, tokens } = await app({
        accessTtl: 5,
        refreshTtl: 100,
      }, copy);
      const scopes = ['posts:read', 'offline_access'];
      const code = await approved(
        ai,
        { scope: 'posts:read posts:write offline_access' },
        scopes,
        { label: 'laptop' },
      );
      const reply = await ai.token(`${exchange(code)}`);
      asserts.assertStrictEquals(reply.status, 200);
      asserts.assertEquals(reply.headers, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
      });
      const { access_token, refresh_token, ...rest } = JSON.parse(reply.body);
      asserts.assertEquals(rest, {
        token_type: 'Bearer',
        expires_in: 300,
        scope: 'posts:read offline_access',
      });
      const { id, rotatedAt, expiresAt, ...stored } = connection();
      asserts.assertEquals(stored, {
        issuer: ISSUER,
        clientId: 'web',
        userId: 'ada',
        resource: MCP,
        scopes,
        refreshHash: await sha256(refresh_token),
        previousRefreshHash: null,
        metadata: { label: 'laptop' },
      });
      near(rotatedAt, 0);
      near(expiresAt, 6000);
      const [token] = [...tokens.values()];
      const { expiresAt: tokenExpiry, ...tokenRest } = token!;
      asserts.assertEquals(tokenRest, {
        id: await sha256(access_token),
        connectionId: id,
        userId: 'ada',
        clientId: 'web',
        resource: MCP,
        // `offline_access` is between the client and this server.
        scopes: ['posts:read'],
        metadata: { label: 'laptop' },
      });
      near(tokenExpiry, 300);
    }
  });

  it('issues a refresh token only when one was agreed', async () => {
    const { ai, clients, connections } = await app();
    const issued = async (changes: Changes, scopes: string[]) => {
      connections.clear();
      const code = await approved(ai, changes, scopes);
      const { refresh_token } = JSON.parse(
        (await ai.token(exchange(code))).body,
      );
      const [connection] = [...connections.values()];
      asserts.assertStrictEquals(
        typeof connection?.refreshHash,
        refresh_token === undefined ? 'object' : 'string',
      );
      // Without one, the connection ends with its only access token.
      near(connection!.expiresAt, refresh_token === undefined ? 3600 : 2592e3);
      return refresh_token !== undefined;
    };
    const offline = { scope: 'posts:read offline_access' };
    asserts.assertStrictEquals(await issued({}, ['posts:read']), false);
    // Asked for, but the person did not agree.
    asserts.assertStrictEquals(await issued(offline, ['posts:read']), false);
    asserts.assertStrictEquals(await issued(offline, ['offline_access']), true);
    clients.set('web', {
      ...clients.get('web')!,
      grantTypes: ['refresh_token'],
    });
    asserts.assertStrictEquals(await issued({}, ['posts:read']), true);
  });

  it('burns the code when anything about it is wrong', async () => {
    const { ai, connections, ended, serve, tokens } = await app({
      resources: [MCP, 'https://api.dev/other'],
    });
    const cases: [Changes, string][] = [
      [{ code_verifier: `x${VERIFIER.slice(1)}` }, 'invalid_grant'],
      [{ client_id: 'two' }, 'invalid_grant'],
      [{ client_id: DOCUMENT }, 'invalid_grant'],
      [{ redirect_uri: 'https://web.dev/other' }, 'invalid_grant'],
      [{ resource: 'https://api.dev/other' }, 'invalid_target'],
      [{ resource: 'https://other.dev' }, 'invalid_target'],
    ];
    for (const [changes, error] of cases) {
      const code = await approved(ai);
      asserts.assertStrictEquals(
        refusal(await ai.token(exchange(code, changes))),
        `400 ${error}`,
      );
      asserts.assertStrictEquals(
        refusal(await ai.token(exchange(code))),
        '400 invalid_grant',
      );
    }
    const code = await approved(ai);
    const other = serve({ issuer: 'https://id.dev/two' });
    for (const server of [other, ai]) {
      asserts.assertStrictEquals(
        refusal(await server.token(exchange(code))),
        '400 invalid_grant',
      );
    }
    asserts.assertStrictEquals(connections.size + tokens.size, 0);
    asserts.assertEquals(ended, []);
  });

  it('refuses a code after its minute, or with an unreadable expiry', async () => {
    const { ai, codes } = await app();
    for (const expiresAt of [new Date(), new Date(NaN), '2999-01-01']) {
      const code = await approved(ai);
      const [record] = [...codes.values()];
      codes.set(record!.id, { ...record!, expiresAt: expiresAt as Date });
      asserts.assertStrictEquals(
        refusal(await ai.token(exchange(code))),
        '400 invalid_grant',
      );
    }
  });

  it('accepts an exchange that repeats only what it must', async () => {
    const { ai } = await app();
    const code = await approved(ai);
    const reply = await ai.token(
      exchange(code, { redirect_uri: null, resource: '' }),
    );
    asserts.assertStrictEquals(reply.status, 200);
  });

  it('keeps the code when the request itself is malformed', async () => {
    const { ai } = await app();
    const code = await approved(ai);
    const cases: [Changes, string][] = [
      [{ grant_type: null }, 'invalid_request'],
      [{ grant_type: 'client_credentials' }, 'unsupported_grant_type'],
      [{ grant_type: 'constructor' }, 'unsupported_grant_type'],
      [{ code: null }, 'invalid_request'],
      [{ code: [code, code] }, 'invalid_request'],
      [{ code_verifier: null }, 'invalid_request'],
      [{ code_verifier: VERIFIER.slice(1) }, 'invalid_request'],
      [{ code_verifier: 'a'.repeat(129) }, 'invalid_request'],
      [{ code_verifier: `${VERIFIER}!` }, 'invalid_request'],
      [{ client_id: null }, 'invalid_request'],
      [{ client_id: ['web', 'web'] }, 'invalid_request'],
      [{ resource: [MCP, MCP] }, 'invalid_target'],
    ];
    for (const [changes, error] of cases) {
      asserts.assertStrictEquals(
        refusal(await ai.token(exchange(code, changes))),
        `400 ${error}`,
      );
    }
    asserts.assertStrictEquals((await ai.token(exchange(code))).status, 200);
  });

  it('ends the connection when its code comes back', async () => {
    const { ai, connections, ended, serve, tokens } = await app();
    const code = await approved(ai);
    asserts.assertStrictEquals((await ai.token(exchange(code))).status, 200);
    const again = async (server: PactOAuthServer, changes?: Changes) =>
      refusal(await server.token(exchange(code, changes)));
    // Neither proves that the client which made the request is back.
    asserts.assertStrictEquals(
      await again(ai, { code_verifier: 'x'.repeat(43) }),
      '400 invalid_grant',
    );
    asserts.assertStrictEquals(
      await again(ai, { client_id: 'two' }),
      '400 invalid_grant',
    );
    asserts.assertStrictEquals(
      await again(serve({ issuer: 'https://id.dev/two' })),
      '400 invalid_grant',
    );
    asserts.assertEquals(ended, []);
    asserts.assertStrictEquals(connections.size, 1);
    asserts.assertStrictEquals(await again(ai), '400 invalid_grant');
    asserts.assertEquals(ended, ['CODE_REUSED']);
    asserts.assertStrictEquals(connections.size + tokens.size, 0);
  });

  it('connects only a person who is still active', async () => {
    const { ai, codes, connections, people } = await app();
    const code = await approved(ai);
    people.delete('ada');
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(code))),
      '400 invalid_grant',
    );
    people.add('ada');
    const second = await approved(ai);
    const [record] = [...codes.values()];
    codes.set(record!.id, { ...record!, userId: 'key' });
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(second))),
      '400 invalid_grant',
    );
    asserts.assertStrictEquals(connections.size, 0);
  });

  it('hands out nothing when the connection ends meanwhile', async () => {
    const { ai, connections, hooks } = await app();
    const code = await approved(ai);
    const { saveAccessToken } = hooks;
    hooks.saveAccessToken = async (record) => {
      await saveAccessToken(record);
      connections.clear();
    };
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(code))),
      '400 invalid_grant',
    );
  });
});

describe('oauthServer client authentication', () => {
  it('accepts a registered secret in the header or the form', async () => {
    const { ai, handed } = await app();
    const asked = { client_id: CONFIDENTIAL };
    const header = basic(CONFIDENTIAL, SECRET);
    // A space as a form writes it, and a colon that needs no encoding.
    const plus = `basic ${btoa('back+office%3A1:s%2Bc+%25:ret')}`;
    for (
      const [changes, authorization] of [
        [{ client_id: null }, header],
        [{ client_id: null }, plus],
        [asked, header],
        [{ ...asked, client_secret: SECRET }, null],
        [{ ...asked, client_secret: SECRET }, undefined],
      ] as [Changes, string | null | undefined][]
    ) {
      const code = await approved(ai, asked);
      const reply = await ai.token(exchange(code, changes), authorization);
      asserts.assertStrictEquals(reply.status, 200);
    }
    asserts.assertStrictEquals(JSON.stringify(handed).includes(SECRET), false);
  });

  it('refuses every other one before the code is spent', async () => {
    const { ai, clients, hooks } = await app();
    const code = await approved(ai, { client_id: CONFIDENTIAL });
    const mine = { client_id: CONFIDENTIAL };
    const none = { client_id: null };
    const wrong = '401 invalid_client';
    const cases: [Changes, string | null, string][] = [
      [mine, null, wrong],
      [{ ...mine, client_secret: 'nope' }, null, wrong],
      [{ ...mine, client_secret: await sha256(SECRET) }, null, wrong],
      [none, basic(CONFIDENTIAL, 'nope'), wrong],
      [none, basic(CONFIDENTIAL, ''), wrong],
      [none, basic('nobody', SECRET), wrong],
      [none, 'Basic', wrong],
      [none, 'Basic !!!', wrong],
      [none, `Basic ${btoa('no colon')}`, wrong],
      [none, `Basic ${btoa('%zz:x')}`, wrong],
      [none, 'Bearer abc', wrong],
      [{ client_id: 'nobody' }, null, wrong],
      // A public client has no secret to be checked.
      [{ client_id: 'web', client_secret: 'x' }, null, wrong],
      [none, basic('web', 'x'), wrong],
      [{ client_id: DOCUMENT, client_secret: 'x' }, null, wrong],
      [none, basic(DOCUMENT, 'x'), wrong],
      [
        { ...none, client_secret: SECRET },
        basic(CONFIDENTIAL, SECRET),
        '400 invalid_request',
      ],
      [
        { client_id: 'web' },
        basic(CONFIDENTIAL, SECRET),
        '400 invalid_request',
      ],
    ];
    for (const [changes, authorization, expected] of cases) {
      const reply = await ai.token(exchange(code, changes), authorization);
      asserts.assertStrictEquals(refusal(reply), expected);
      asserts.assertStrictEquals(
        reply.headers['www-authenticate'],
        reply.status === 401 ? `Basic realm="${ISSUER}"` : undefined,
      );
    }
    clients.set(CONFIDENTIAL, {
      ...clients.get(CONFIDENTIAL)!,
      secretHash: '',
    });
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(code, { ...mine, client_secret: '' }))),
      wrong,
    );
    const { getClient } = hooks;
    hooks.getClient = async (id) => ({
      ...(await getClient(id))!,
      id: 'other',
    });
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(code, mine))),
      wrong,
    );
  });

  it('takes an empty password as no secret', async () => {
    const { ai } = await app();
    const code = await approved(ai);
    const reply = await ai.token(
      exchange(code, { client_id: null }),
      basic('web', ''),
    );
    asserts.assertStrictEquals(reply.status, 200);
  });

  it('looks up a registered client, but no https:// one', async () => {
    const all = await app();
    const { ai, clients } = all;
    const web = await approved(ai);
    const { refreshToken } = await connected(all);
    clients.clear();
    asserts.assertStrictEquals(
      refusal(await ai.token(exchange(web))),
      '401 invalid_client',
    );
    asserts.assertStrictEquals(
      (await ai.token(refresh(refreshToken))).status,
      200,
    );
  });
});

describe('oauthServer.token with a refresh token', () => {
  it('replaces the refresh token every time', async () => {
    const all = await app({ refreshTtl: 100 });
    const { ai, amend, connection, tokens } = all;
    const { access, refreshToken } = await connected(all, undefined, { a: 1 });
    const before = connection();
    amend({ expiresAt: new Date(Date.now() + 5000) });
    const reply = await ai.token(refresh(refreshToken));
    const { access_token, refresh_token, ...rest } = JSON.parse(reply.body);
    asserts.assertEquals(rest, {
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'posts:read posts:write',
    });
    asserts.assertNotStrictEquals(access_token, access);
    asserts.assertNotStrictEquals(refresh_token, refreshToken);
    const after = connection();
    asserts.assertEquals(after, {
      ...before,
      refreshHash: await sha256(refresh_token),
      previousRefreshHash: before.refreshHash,
      rotatedAt: after.rotatedAt,
      expiresAt: after.expiresAt,
    });
    near(after.rotatedAt, 0);
    near(after.expiresAt, 6000);
    const token = tokens.get(await sha256(access_token));
    asserts.assertEquals(token?.metadata, { a: 1 });
    asserts.assertStrictEquals(token?.connectionId, after.id);
    asserts.assertStrictEquals(
      (await ai.token(refresh(refresh_token))).status,
      200,
    );
  });

  it('ends the connection when an old one comes back', async () => {
    const all = await app();
    const { ai, connections, ended, tokens } = all;
    const { refreshToken } = await connected(all);
    await ai.token(refresh(refreshToken));
    asserts.assertStrictEquals(
      refusal(await ai.token(refresh(refreshToken))),
      '400 invalid_grant',
    );
    asserts.assertEquals(ended, ['REFRESH_REUSED']);
    asserts.assertStrictEquals(connections.size + tokens.size, 0);
  });

  it('accepts only the one before, and only during the grace', async () => {
    const all = await app({ refreshGrace: 30 });
    const { ai, amend, ended } = all;
    const { refreshToken: first } = await connected(all);
    const next = async (token: string) => {
      const reply = await ai.token(refresh(token));
      return reply.status === 200
        ? JSON.parse(reply.body).refresh_token as string
        : refusal(reply);
    };
    const second = await next(first);
    amend({ rotatedAt: new Date(Date.now() - 29_000) });
    // The reply that carried `second` was lost.
    const third = await next(first);
    asserts.assertStrictEquals(third.startsWith('400'), false);
    // `second` is the one before now, and its holder may still be about.
    const fourth = await next(second);
    asserts.assertStrictEquals(fourth.startsWith('400'), false);
    asserts.assertEquals(ended, []);
    asserts.assertStrictEquals(await next(first), '400 invalid_grant');
    asserts.assertEquals(ended, ['REFRESH_REUSED']);

    const again = await connected(all);
    await next(again.refreshToken);
    for (const rotatedAt of [new Date(Date.now() - 31_000), new Date(NaN)]) {
      ended.length = 0;
      amend({ rotatedAt });
      const before = [...all.connections];
      asserts.assertStrictEquals(
        await next(again.refreshToken),
        '400 invalid_grant',
      );
      asserts.assertEquals(ended, ['REFRESH_REUSED']);
      for (const [id, row] of before) all.connections.set(id, row);
    }
  });

  it('settles two refreshes that arrive together', async () => {
    for (const [refreshGrace, granted] of [[0, 1], [30, 2]]) {
      const all = await app({ refreshGrace });
      const { ai, connections, ended, tokens } = all;
      const { refreshToken } = await connected(all);
      const replies = await Promise.all([
        ai.token(refresh(refreshToken)),
        ai.token(refresh(refreshToken)),
      ]);
      asserts.assertStrictEquals(
        replies.filter((reply) => reply.status === 200).length,
        granted,
      );
      asserts.assertEquals(ended, granted === 2 ? [] : ['REFRESH_REUSED']);
      // Without a grace, not even the winner's access token is left.
      asserts.assertStrictEquals(connections.size, granted === 2 ? 1 : 0);
      asserts.assertStrictEquals(tokens.size, granted === 2 ? 3 : 0);
    }
  });

  it('judges a lost rotation by what is stored then', async () => {
    const all = await app({ refreshGrace: 30 });
    const { ai, connections, ended, hooks } = all;
    const { refreshToken } = await connected(all);
    const { rotateConnection } = hooks;
    const lose = (meanwhile: () => void) => {
      hooks.rotateConnection = (...args) => {
        hooks.rotateConnection = rotateConnection;
        meanwhile();
        return rotateConnection(...args);
      };
    };
    const hash = await sha256(refreshToken);
    // Another process went first: this token is now the one before.
    lose(() => all.amend({ refreshHash: 'other', previousRefreshHash: hash }));
    const reply = await ai.token(refresh(refreshToken));
    asserts.assertStrictEquals(reply.status, 200);
    asserts.assertStrictEquals(all.connection().previousRefreshHash, 'other');
    // The connection was ended by the person.
    lose(() => connections.clear());
    asserts.assertStrictEquals(
      refusal(
        await ai.token(refresh(JSON.parse(reply.body).refresh_token)),
      ),
      '400 invalid_grant',
    );
    asserts.assertEquals(ended, []);
  });

  it('says so when rotateConnection does not do its part', async () => {
    const all = await app({ refreshGrace: 30 });
    const { ai, ended, hooks } = all;
    const { rotateConnection } = hooks;
    // Nothing was returned: once the update was not made, once it was.
    for (
      const hook of [
        () => {},
        async (...args: Parameters<typeof rotateConnection>) => {
          await rotateConnection(...args);
        },
      ]
    ) {
      all.connections.clear();
      const { refreshToken } = await connected(all);
      hooks.rotateConnection = hook as unknown as typeof rotateConnection;
      const error = await asserts.assertRejects(
        () => ai.token(refresh(refreshToken)),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
      asserts.assertStrictEquals(
        error.context.option,
        'hooks.rotateConnection',
      );
    }
    asserts.assertEquals(ended, []);
  });

  it('refuses what is not a live token of this client', async () => {
    const all = await app({ resources: [MCP, 'https://api.dev/other'] });
    const { ai, amend, connection, connections, ended, serve } = all;
    const { access, refreshToken } = await connected(all);
    const { id } = connection();
    const family = refreshToken.slice(refreshToken.lastIndexOf('.') + 1);
    asserts.assertMatch(family, /^[0-9a-f]{64}$/);
    const outcome = async (
      token: string,
      changes: Changes = {},
      server = ai,
    ) => refusal(await server.token(refresh(token, changes)));
    const invalid = '400 invalid_grant';
    asserts.assertStrictEquals(await outcome('nonsense'), invalid);
    asserts.assertStrictEquals(await outcome(access), invalid);
    // The connection's id is on the "connected apps" page and in logs.
    for (const junk of [`junk.${id}`, `${id}.junk`, `pact_rt_junk.${id}`]) {
      asserts.assertStrictEquals(await outcome(junk), invalid);
    }
    asserts.assertStrictEquals(
      await outcome(refreshToken, { client_id: 'web' }),
      invalid,
    );
    asserts.assertStrictEquals(
      await outcome(refreshToken, {}, serve({ issuer: 'https://id.dev/2' })),
      invalid,
    );
    asserts.assertStrictEquals(
      await outcome(refreshToken, { resource: 'https://api.dev/other' }),
      '400 invalid_target',
    );
    // An address this server no longer issues tokens for.
    asserts.assertStrictEquals(
      await outcome(
        refreshToken,
        {},
        serve({ resources: ['https://api.dev'] }),
      ),
      '400 invalid_target',
    );
    asserts.assertStrictEquals(
      await outcome(refreshToken, { refresh_token: null }),
      '400 invalid_request',
    );
    asserts.assertStrictEquals(
      await outcome(refreshToken, { refresh_token: [access, refreshToken] }),
      '400 invalid_request',
    );
    amend({ expiresAt: new Date() });
    asserts.assertStrictEquals(await outcome(refreshToken), invalid);
    asserts.assertEquals(ended, []);
    asserts.assertStrictEquals(connections.size, 1);
    // Whoever holds the family once held a token of this connection.
    amend({ expiresAt: new Date(Date.now() + 60_000) });
    asserts.assertStrictEquals(await outcome(`junk.${family}`), invalid);
    asserts.assertEquals(ended, ['REFRESH_REUSED']);
  });

  it('narrows the scope of one access token and never widens it', async () => {
    const all = await app();
    const { ai, connection, tokens } = all;
    const { refreshToken } = await connected(all);
    const narrow = async (token: string, scope: string) => {
      const reply = await ai.token(refresh(token, { scope }));
      return reply.status === 200 ? JSON.parse(reply.body) : refusal(reply);
    };
    for (const scope of ['posts:read admin', 'a"b', 'posts:read  ']) {
      asserts.assertStrictEquals(
        await narrow(refreshToken, scope),
        '400 invalid_scope',
      );
    }
    // A refused scope spends nothing.
    const body = await narrow(refreshToken, 'posts:read');
    asserts.assertStrictEquals(body.scope, 'posts:read');
    asserts.assertEquals(
      tokens.get(await sha256(body.access_token))?.scopes,
      ['posts:read'],
    );
    asserts.assertEquals(connection().scopes, ['posts:read', 'posts:write']);
    asserts.assertStrictEquals(
      (await narrow(body.refresh_token, 'posts:write')).scope,
      'posts:write',
    );
  });

  it('keeps the connection of a person who is suspended', async () => {
    const all = await app();
    const { ai, ended, people } = all;
    const { refreshToken } = await connected(all);
    people.delete('ada');
    asserts.assertStrictEquals(
      refusal(await ai.token(refresh(refreshToken))),
      '400 invalid_grant',
    );
    asserts.assertEquals(ended, []);
    people.add('ada');
    asserts.assertStrictEquals(
      (await ai.token(refresh(refreshToken))).status,
      200,
    );
  });

  it('leaves no access token behind when the connection ends', async () => {
    const all = await app();
    const { ai, hooks, tokens } = all;
    const { refreshToken } = await connected(all);
    const { rotateConnection } = hooks;
    // Revoked right after the rotation, before the reply.
    hooks.rotateConnection = async (id, ...rest) => {
      const rotated = await rotateConnection(id, ...rest);
      await hooks.deleteConnection(id, 'REVOKED');
      return rotated;
    };
    await ai.token(refresh(refreshToken));
    asserts.assertStrictEquals(tokens.size, 0);
  });
});

describe('oauthServer.revoke', () => {
  it('ends the whole connection for either kind of token', async () => {
    for (const kind of ['access', 'refreshToken'] as const) {
      const all = await app();
      const { ai, connections, ended, tokens } = all;
      const token = (await connected(all))[kind];
      const reply = await ai.revoke(
        // The hint is wrong, and must not matter.
        form({ client_id: DOCUMENT, token, token_type_hint: 'id_token' }),
      );
      asserts.assertStrictEquals(reply.status, 200);
      asserts.assertStrictEquals(reply.body, '');
      asserts.assertStrictEquals(reply.headers['cache-control'], 'no-store');
      asserts.assertEquals(ended, ['REVOKED']);
      asserts.assertStrictEquals(connections.size + tokens.size, 0);
    }
  });

  it("changes nothing for a token that is not the client's", async () => {
    const all = await app();
    const { ai, connection, ended, serve } = all;
    const { access, refreshToken } = await connected(all);
    const { id } = connection();
    const base = { client_id: DOCUMENT };
    for (const token of ['nonsense', `junk.${id}`, `${id}.junk`, id]) {
      const reply = await ai.revoke(form({ ...base, token }));
      asserts.assertStrictEquals(reply.status, 200);
    }
    const other = serve({ issuer: 'https://id.dev/two' });
    for (const token of [access, refreshToken]) {
      asserts.assertStrictEquals(
        (await other.revoke(form({ ...base, token }))).status,
        200,
      );
      asserts.assertStrictEquals(
        refusal(await ai.revoke(form({ client_id: 'web', token }))),
        '400 invalid_grant',
      );
      asserts.assertStrictEquals(
        refusal(await ai.revoke(form({ client_id: 'nobody', token }))),
        '401 invalid_client',
      );
    }
    asserts.assertStrictEquals(
      refusal(await ai.revoke(form(base))),
      '400 invalid_request',
    );
    asserts.assertStrictEquals(
      refusal(await ai.revoke(form(base, { token: [access, access] }))),
      '400 invalid_request',
    );
    asserts.assertStrictEquals(
      refusal(await ai.revoke(form(base, { token: access }), 'Bearer x')),
      '401 invalid_client',
    );
    asserts.assertEquals(ended, []);
  });
});

describe('oauthServer as a whole', () => {
  it('hands its hooks hashes only', async () => {
    const all = await app();
    const { ai, handed } = all;
    const { code, access, refreshToken } = await connected(all);
    const next = JSON.parse((await ai.token(refresh(refreshToken))).body);
    await ai.token(exchange(code, { client_id: DOCUMENT }));
    await ai.revoke(
      form({ client_id: DOCUMENT, token: next.refresh_token }),
    );
    const everything = JSON.stringify(handed);
    asserts.assert(everything.includes(await sha256(refreshToken)));
    const family = refreshToken.slice(refreshToken.lastIndexOf('.') + 1);
    for (
      const raw of [
        code,
        access,
        refreshToken,
        family,
        next.access_token,
        next.refresh_token,
        VERIFIER,
      ]
    ) {
      asserts.assertStrictEquals(everything.includes(raw), false);
    }
  });

  it('lets a failing hook fail the call', async () => {
    const all = await app();
    const { ai, hooks } = all;
    const code = await approved(ai);
    hooks.consumeCode = () => {
      throw new TypeError('storage down');
    };
    await asserts.assertRejects(
      () => ai.token(exchange(code)),
      TypeError,
      'storage down',
    );
  });

  it('issues tokens that the middleware accepts at their address', async () => {
    const all = await app();
    const { ai, pact } = all;
    const { access, refreshToken } = await connected(all, ['posts:read']);
    const { authenticate, authorize } = createPactMiddleware(pact, {
      oauth: { resources: [MCP] },
    });
    const enter = (token: string) =>
      authenticate({
        method: 'POST',
        path: '/mcp',
        header: (name) => name === 'authorization' ? `Bearer ${token}` : null,
      });
    const verdict = await enter(access);
    asserts.assert(verdict.ok && verdict.auth);
    asserts.assertStrictEquals(verdict.auth.via, 'OAUTH');
    asserts.assertStrictEquals(verdict.auth.token?.clientId, DOCUMENT);
    asserts.assertStrictEquals(
      await authorize('Post', 'READ')(verdict.auth),
      undefined,
    );
    asserts.assertStrictEquals(
      (await authorize('Post', 'EDIT')(verdict.auth))?.status,
      403,
    );
    asserts.assertStrictEquals((await enter(refreshToken)).ok, false);
    await ai.revoke(form({ client_id: DOCUMENT, token: refreshToken }));
    asserts.assertStrictEquals((await enter(access)).ok, false);
  });
});
