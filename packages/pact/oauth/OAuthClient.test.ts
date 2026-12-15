/**
 * @fileoverview Tests for the OAuth flows through the pact surface:
 * hardened redirect URLs, callback verification, JIT provisioning, and
 * config validation. Token/userinfo exchanges are stubbed on the
 * RESTler seam — no network.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { issueJWT } from '@tundralibs/crypt/JWT';
import { Pact } from '../mod.ts';
import { PactError } from '../errors/mod.ts';
import { OAuthClient } from './mod.ts';
import type { PactOAuthProfile, PactStoredUser } from '../types/mod.ts';

const byId = new Map<string, PactStoredUser>();
const links = new Map<string, string>();
const identifiers = new Map<string, string>();
let created = 0;

// A pre-existing local account whose email a hostile provider might echo.
byId.set('victim', { id: 'victim', status: 'ACTIVE', grants: '{}' });
identifiers.set('taken@example.dev', 'victim');

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  hooks: {
    getUser: (q) => {
      if (q.by === 'ID') return byId.get(q.id) ?? null;
      if (q.by === 'IDENTIFIER') {
        const id = identifiers.get(q.identifier);
        return id === undefined ? null : byId.get(id) ?? null;
      }
      const id = links.get(`${q.provider}:${q.subject}`);
      return id === undefined ? null : byId.get(id) ?? null;
    },
    createUser: (input) => {
      created++;
      const user: PactStoredUser = {
        id: `ou${created}`,
        status: input.status,
        grants: input.grants,
        metadata: input.metadata,
      };
      byId.set(user.id, user);
      if (input.oauth !== undefined) {
        links.set(`${input.oauth.provider}:${input.oauth.subject}`, user.id);
      }
      return user;
    },
  },
  options: {
    cache: { ttl: { session: 5 } }, // cache-only sessions for the store
    oauth: {
      google: {
        kind: 'GOOGLE',
        clientId: 'cid',
        clientSecret: 'sec',
        redirectUri: 'https://app.example.dev/cb',
        autoProvision: true,
        // Hostile config must not override the generated params.
        authParams: { state: 'evil', redirect_uri: 'https://evil.example' },
      },
      plain: {
        kind: 'GITHUB',
        clientId: 'gh',
        redirectUri: 'https://app.example.dev/gh',
      },
      ms: {
        kind: 'MICROSOFT',
        clientId: 'ms-cid',
        redirectUri: 'https://app.example.dev/ms',
        tenant: 'contoso',
      },
      apple: {
        kind: 'APPLE',
        clientId: 'app.example.svc',
        redirectUri: 'https://app.example.dev/apple',
      },
      jitv: {
        kind: 'GOOGLE',
        clientId: 'jitv-cid',
        redirectUri: 'https://app.example.dev/jitv',
        autoProvision: true,
      },
    },
  },
});

// Offline stub on the RESTler seam: POST = token exchange, GET = userinfo.
function stubClient(name: string, userinfo: Record<string, unknown>): void {
  // deno-lint-ignore no-explicit-any
  const client = (pact as any).__oauth.get(name);
  client._makeRequest = (opts: { method: string }) => {
    if (opts.method === 'POST') {
      return { status: 200, body: { access_token: 'at-123' } };
    }
    return { status: 200, body: userinfo };
  };
}
stubClient('google', { sub: 'g-1', email: 'ada@gmail.test', name: 'Ada' });
stubClient('plain', { id: 777, login: 'octo' });
stubClient('jitv', {
  sub: 'evil-1',
  email: 'taken@example.dev',
  email_verified: true,
});

async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  const error = await asserts.assertRejects(() => p, PactError);
  asserts.assertStrictEquals(error.code, code);
}

describe('oauthRedirect', () => {
  it('should build a hardened authorization URL', async () => {
    const r = await pact.oauthRedirect('google');
    const url = new URL(r.url);
    asserts.assertStrictEquals(url.origin, 'https://accounts.google.com');
    const q = url.searchParams;
    asserts.assertStrictEquals(q.get('client_id'), 'cid');
    asserts.assertStrictEquals(
      q.get('redirect_uri'),
      'https://app.example.dev/cb',
      'authParams must not override redirect_uri',
    );
    asserts.assertStrictEquals(q.get('state'), r.state);
    asserts.assertNotStrictEquals(r.state, 'evil');
    asserts.assertExists(q.get('code_challenge'));
    asserts.assertStrictEquals(q.get('code_challenge_method'), 'S256');
    asserts.assertStrictEquals(q.get('nonce'), r.nonce ?? null);
    asserts.assert(r.codeVerifier.length >= 32);
  });

  it('should omit the nonce for a non-OIDC provider', async () => {
    const gh = await pact.oauthRedirect('plain');
    asserts.assertStrictEquals(gh.nonce, undefined);
  });

  it('should substitute the tenant and apply apple quirks', async () => {
    const ms = await pact.oauthRedirect('ms');
    const msUrl = new URL(ms.url);
    asserts.assertStrictEquals(
      msUrl.origin,
      'https://login.microsoftonline.com',
    );
    asserts.assert(msUrl.pathname.startsWith('/contoso/'));
    const apple = await pact.oauthRedirect('apple');
    const appleUrl = new URL(apple.url);
    asserts.assertStrictEquals(appleUrl.origin, 'https://appleid.apple.com');
    asserts.assertStrictEquals(
      appleUrl.searchParams.get('response_mode'),
      'form_post',
    );
    asserts.assertExists(apple.nonce);
  });

  it('should throw UNKNOWN_PROVIDER for an unconfigured instance', async () => {
    await expectCode(pact.oauthRedirect('nope'), 'UNKNOWN_PROVIDER');
  });
});

describe('oauthLogin', () => {
  it('should fail closed on a state mismatch before any exchange', async () => {
    await expectCode(
      pact.oauthLogin('google', { code: 'c', state: 'bad' }, {
        state: 'good',
        codeVerifier: 'v',
      }),
      'OAUTH_STATE_MISMATCH',
    );
  });

  it('should JIT-provision on first login and reuse the link after', async () => {
    const first = await pact.oauthLogin('google', { code: 'c', state: 's1' }, {
      state: 's1',
      codeVerifier: 'v',
    });
    asserts.assertStrictEquals(first.profile.email, 'ada@gmail.test');
    asserts.assertStrictEquals(first.principal.id, 'ou1');
    asserts.assertStrictEquals(created, 1);
    asserts.assert(first.session.token.startsWith('pact_st_'));
    const again = await pact.oauthLogin('google', { code: 'c2', state: 's2' }, {
      state: 's2',
      codeVerifier: 'v',
    });
    asserts.assertStrictEquals(again.principal.id, 'ou1');
    asserts.assertStrictEquals(created, 1, 'repeat login must reuse the link');
    asserts.assertStrictEquals(again.profile.provider, 'google');
  });

  it('should throw OAUTH_UNLINKED without autoProvision', async () => {
    await expectCode(
      pact.oauthLogin('plain', { code: 'c', state: 'x' }, {
        state: 'x',
        codeVerifier: 'v',
      }),
      'OAUTH_UNLINKED',
    );
  });

  it('should refuse JIT that would claim an existing local identifier', async () => {
    await expectCode(
      pact.oauthLogin('jitv', { code: 'c', state: 'q' }, {
        state: 'q',
        codeVerifier: 'v',
      }),
      'USER_EXISTS',
    );
  });

  it('should map a schema-failing token response to OAUTH_EXCHANGE_FAILED', async () => {
    // deno-lint-ignore no-explicit-any
    const client = (pact as any).__oauth.get('plain');
    const original = client._makeRequest;
    client._makeRequest = () => ({ status: 200, body: { ok: true } });
    try {
      await expectCode(
        pact.oauthLogin('plain', { code: 'c', state: 'z' }, {
          state: 'z',
          codeVerifier: 'v',
        }),
        'OAUTH_EXCHANGE_FAILED',
      );
    } finally {
      client._makeRequest = original;
    }
  });
});

describe('provider config validation', () => {
  it('should reject a malformed provider config at construction', () => {
    const cases = [
      { kind: 'GOOGLE', clientId: '', redirectUri: 'not-a-url' },
      { kind: 'toString', clientId: 'x', redirectUri: 'https://a/cb' },
      { kind: 'OIDC', clientId: 'x', redirectUri: 'https://a/cb' }, // no issuer
      {
        kind: 'OIDC',
        clientId: 'x',
        redirectUri: 'https://a/cb',
        issuer: 'https://idp.example',
        discoveryHosts: ['IdP.Other.example'],
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        redirectUri: 'https://a/cb',
        discoveryHosts: ['github.com'],
      },
    ] as const;
    for (const bad of cases) {
      const error = asserts.assertThrows(
        () =>
          Pact.create({
            bits: { READ: 1n },
            modulePermissions: { Post: ['READ'] },
            // deno-lint-ignore no-explicit-any
            options: { oauth: { bad: bad as any } },
          }),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
    }
  });
});

describe('runtime OAuth provider mutation', () => {
  // A dedicated instance, isolated from the module-level `pact` the
  // flow tests above share — these tests mutate provider config, and
  // must never leak that into a test that runs later in this file.
  function freshPact() {
    return Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: { getUser: () => null },
      options: {
        oauth: {
          google: {
            kind: 'GOOGLE',
            clientId: 'cid',
            redirectUri: 'https://app.example.dev/cb',
          },
        },
      },
    });
  }

  it('oauthProviders lists exactly what the constructor configured', () => {
    const pact = freshPact();
    asserts.assertEquals(pact.oauthProviders, ['google']);
  });

  it('updateOAuth adds a new provider, validated the same way as construction', () => {
    const pact = freshPact();
    pact.updateOAuth('github', {
      kind: 'GITHUB',
      clientId: 'gh',
      redirectUri: 'https://app.example.dev/gh',
    });
    asserts.assertEquals([...pact.oauthProviders].sort(), ['github', 'google']);
  });

  it('updateOAuth on an existing name replaces it, not duplicates it', () => {
    const pact = freshPact();
    pact.updateOAuth('google', {
      kind: 'GOOGLE',
      clientId: 'a-different-client-id',
      redirectUri: 'https://app.example.dev/cb2',
    });
    asserts.assertEquals(pact.oauthProviders, ['google']);
  });

  it('a bad updateOAuth config throws INVALID_OPTION and never registers', () => {
    const pact = freshPact();
    const error = asserts.assertThrows(
      () =>
        pact.updateOAuth('bad', {
          kind: 'GOOGLE',
          clientId: '',
          redirectUri: 'not-a-url',
          // deno-lint-ignore no-explicit-any
        } as any),
      PactError,
    );
    asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
    asserts.assertEquals(pact.oauthProviders, ['google']);
  });

  it('removeOAuth removes a provider and reports whether it existed', () => {
    const pact = freshPact();
    asserts.assertStrictEquals(pact.removeOAuth('google'), true);
    asserts.assertEquals(pact.oauthProviders, []);
    asserts.assertStrictEquals(pact.removeOAuth('google'), false);
  });

  it('a removed provider fails UNKNOWN_PROVIDER exactly like one never configured', async () => {
    const pact = freshPact();
    pact.removeOAuth('google');
    const error = await asserts.assertRejects(
      () => pact.oauthRedirect('google'),
      PactError,
    );
    asserts.assertStrictEquals(error.code, 'UNKNOWN_PROVIDER');
  });
});

describe('oauthLogin per-tenant provisioning', () => {
  /** Two tenants' IdPs asserting the same verified email. */
  function tenantPact(
    oauthIdentifier?: (id: string, profile: PactOAuthProfile) => string,
  ) {
    const users = new Map<string, PactStoredUser>();
    const idents = new Map<string, string>();
    const linked = new Map<string, string>();
    const provider = (redirectUri: string) => ({
      kind: 'GOOGLE' as const,
      clientId: 'cid',
      redirectUri,
      autoProvision: true,
    });
    const p = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: {
        getUser: (q) => {
          const id = q.by === 'ID'
            ? q.id
            : q.by === 'IDENTIFIER'
            ? idents.get(q.identifier)
            : linked.get(`${q.provider}|${q.subject}`);
          return id === undefined ? null : users.get(id) ?? null;
        },
        createUser: (input) => {
          const user: PactStoredUser = {
            id: `u${users.size + 1}`,
            status: input.status,
            grants: input.grants,
          };
          users.set(user.id, user);
          idents.set(input.identifier, user.id);
          linked.set(
            `${input.oauth!.provider}|${input.oauth!.subject}`,
            user.id,
          );
          return user;
        },
        ...(oauthIdentifier === undefined ? {} : { oauthIdentifier }),
      },
      options: {
        cache: { ttl: { session: 5 } },
        oauth: {
          'acme:gw': provider('https://app.example.dev/acme'),
          'globex:gw': provider('https://app.example.dev/globex'),
        },
      },
    });
    for (const name of ['acme:gw', 'globex:gw']) {
      // deno-lint-ignore no-explicit-any
      (p as any).__oauth.get(name)._makeRequest = (o: { method: string }) =>
        o.method === 'POST' ? { status: 200, body: { access_token: 'at' } } : {
          status: 200,
          body: { sub: 'same-sub', email: 'ada@x.test', email_verified: true },
        };
    }
    const login = (name: string) =>
      p.oauthLogin(name, { code: 'c', state: 's' }, {
        state: 's',
        codeVerifier: 'v',
      });
    return { login, idents };
  }

  it('collides across tenants without the hook', async () => {
    const { login } = tenantPact();
    await login('acme:gw');
    await expectCode(login('globex:gw'), 'USER_EXISTS');
  });

  it('provisions one account per tenant through oauthIdentifier', async () => {
    const { login, idents } = tenantPact((id, profile) =>
      `${profile.provider.split(':')[0]}::${id}`
    );
    const acme = await login('acme:gw');
    const globex = await login('globex:gw');
    asserts.assertNotStrictEquals(acme.principal.id, globex.principal.id);
    asserts.assertEquals([...idents.keys()], [
      'acme::ada@x.test',
      'globex::ada@x.test',
    ]);
  });

  it('rejects an empty identifier from the hook', async () => {
    const { login } = tenantPact(() => '');
    await expectCode(login('acme:gw'), 'INVALID_OPTION');
  });
});

describe('OIDC discovery host guard', () => {
  /** An OIDC client whose discovery document declares `endpoints`. */
  function discovering(
    endpoints: Record<string, string>,
    discoveryHosts?: string[],
  ): OAuthClient {
    const client = new OAuthClient('sso', {
      kind: 'OIDC',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      issuer: 'https://login.acme.example',
      ...(discoveryHosts === undefined ? {} : { discoveryHosts }),
    });
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = () => ({ status: 200, body: endpoints });
    return client;
  }
  const SAME_HOST = {
    authorization_endpoint: 'https://login.acme.example/authorize',
    token_endpoint: 'https://auth.login.acme.example/token',
    jwks_uri: 'https://login.acme.example/keys',
  };

  it('accepts endpoints on the issuer host or a subdomain of it', async () => {
    const { url } = await discovering(SAME_HOST).authorizationUrl();
    asserts.assert(url.startsWith('https://login.acme.example/authorize?'));
  });

  it('refuses an authorization, token, userinfo or JWKS endpoint on another host', async () => {
    for (
      const [field, kind] of [
        ['authorization_endpoint', 'authorization'],
        ['token_endpoint', 'token'],
        ['userinfo_endpoint', 'userinfo'],
        ['jwks_uri', 'jwks'],
      ]
    ) {
      const client = discovering({
        ...SAME_HOST,
        [field!]: 'https://evillogin.acme.example/x',
      });
      const error = await asserts.assertRejects(
        () => client.authorizationUrl(),
        PactError,
      );
      asserts.assertStrictEquals(error.code, 'OAUTH_EXCHANGE_FAILED');
      asserts.assertStringIncludes(
        error.message,
        `${kind} endpoint on 'evillogin.acme.example'`,
      );
    }
  });

  it('accepts a host listed in discoveryHosts', async () => {
    const client = discovering(
      { ...SAME_HOST, token_endpoint: 'https://tokens.acme-cdn.example/t' },
      ['tokens.acme-cdn.example'],
    );
    asserts.assert((await client.authorizationUrl()).url !== '');
  });

  it('does not refresh discovery TTL when a post-TTL refetch returns an untrusted endpoint', async () => {
    let calls = 0;
    const client = new OAuthClient('sso', {
      kind: 'OIDC',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      issuer: 'https://login.acme.example',
    });
    // deno-lint-ignore no-explicit-any
    const c = client as any;
    c._makeRequest = () => {
      calls++;
      return {
        status: 200,
        body: calls === 2
          ? { ...SAME_HOST, token_endpoint: 'https://evil.example/token' }
          : SAME_HOST,
      };
    };
    await client.authorizationUrl();
    asserts.assertStrictEquals(calls, 1);
    // Force discovery TTL expiry; the untrusted refetch throws and must NOT
    // re-stamp __discoveredAt as fresh.
    c.__discoveredAt = 0;
    await expectCode(client.authorizationUrl(), 'OAUTH_EXCHANGE_FAILED');
    asserts.assertStrictEquals(calls, 2);
    // Next call must still retry discovery (calls becomes 3).
    await client.authorizationUrl();
    asserts.assertStrictEquals(calls, 3);
  });
});

describe('GOOGLE and MICROSOFT id_token JWKS verification', () => {
  async function makeKey(kid: string) {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return {
      privateKey: pair.privateKey,
      jwk: { ...jwk, kid, use: 'sig', alg: 'ES256' },
    };
  }

  it('verifies GOOGLE id_tokens under REQUIRED for both documented iss spellings', async () => {
    const key = await makeKey('g-1');
    const seenUrls: string[] = [];
    const client = new OAuthClient('google', {
      kind: 'GOOGLE',
      clientId: 'g-client',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    // deno-lint-ignore no-explicit-any
    const c = client as any;
    c._fetch = (url: string) => {
      seenUrls.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ keys: [key.jwk] }), { status: 200 }),
      );
    };
    const now = Math.floor(Date.now() / 1000);
    for (const iss of ['https://accounts.google.com', 'accounts.google.com']) {
      const idToken = await issueJWT(
        'ES256',
        { sub: 'g-42', iss, aud: 'g-client', exp: now + 300, nonce: 'n1' },
        key.privateKey,
        { kid: 'g-1' },
      );
      c._makeRequest = (opts: { method: string }) =>
        opts.method === 'POST'
          ? { status: 200, body: { access_token: 'at', id_token: idToken } }
          : { status: 200, body: { sub: 'g-42', email: 'a@g.test' } };
      const profile = await client.callback({
        code: 'c',
        state: 's',
        expectedState: 's',
        verifier: 'v',
        expectedNonce: 'n1',
      });
      asserts.assertStrictEquals(profile.id, 'g-42');
    }
    asserts.assertStrictEquals(
      seenUrls[0],
      'https://www.googleapis.com/oauth2/v3/certs',
    );
  });

  it('verifies MICROSOFT id_tokens under REQUIRED, pinning iss for concrete tenants and allowing tenant GUIDs on common', async () => {
    const key = await makeKey('ms-1');
    const now = Math.floor(Date.now() / 1000);
    const makeClient = (tenant?: string) => {
      const seenUrls: string[] = [];
      const client = new OAuthClient('ms', {
        kind: 'MICROSOFT',
        clientId: 'ms-client',
        redirectUri: 'https://app.example.dev/cb',
        idToken: 'REQUIRED',
        ...(tenant === undefined ? {} : { tenant }),
      });
      // deno-lint-ignore no-explicit-any
      const c = client as any;
      c._fetch = (url: string) => {
        seenUrls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ keys: [key.jwk] }), { status: 200 }),
        );
      };
      return { client, c, seenUrls };
    };

    // Concrete tenant GUID pins exact iss + tid and exposes idTokenClaims.
    const contosoGuid = '11111111-2222-3333-4444-555555555555';
    const otherGuid = '22222222-3333-4444-5555-666666666666';
    const single = makeClient(contosoGuid);
    const goodSingle = await issueJWT(
      'ES256',
      {
        sub: 'm-1',
        iss: `https://login.microsoftonline.com/${contosoGuid}/v2.0`,
        tid: contosoGuid,
        xms_edov: 1,
        preferred_username: 'ada@contoso.example',
        aud: 'ms-client',
        exp: now + 300,
        nonce: 'n2',
      },
      key.privateKey,
      { kid: 'ms-1' },
    );
    single.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: goodSingle } }
        : { status: 200, body: { sub: 'm-1', email: 'ada@contoso.example' } };
    const singleProfile = await single.client.callback({
      code: 'c',
      state: 's',
      expectedState: 's',
      verifier: 'v',
      expectedNonce: 'n2',
    });
    asserts.assertStrictEquals(singleProfile.id, 'm-1');
    asserts.assertFalse(singleProfile.emailVerified);
    asserts.assertStrictEquals(singleProfile.idTokenClaims?.tid, contosoGuid);
    asserts.assertStrictEquals(singleProfile.idTokenClaims?.xms_edov, 1);
    asserts.assertStrictEquals(
      singleProfile.idTokenClaims?.preferred_username,
      'ada@contoso.example',
    );
    asserts.assertStrictEquals(
      single.seenUrls[0],
      `https://login.microsoftonline.com/${contosoGuid}/discovery/v2.0/keys`,
    );

    const wrongTenant = await issueJWT(
      'ES256',
      {
        sub: 'm-1',
        iss: `https://login.microsoftonline.com/${otherGuid}/v2.0`,
        tid: otherGuid,
        aud: 'ms-client',
        exp: now + 300,
        nonce: 'n2',
      },
      key.privateKey,
      { kid: 'ms-1' },
    );
    single.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: wrongTenant } }
        : { status: 200, body: { sub: 'm-1' } };
    await expectCode(
      single.client.callback({
        code: 'c',
        state: 's',
        expectedState: 's',
        verifier: 'v',
        expectedNonce: 'n2',
      }),
      'OAUTH_IDTOKEN_INVALID',
    );

    // Domain-style tenant ('contoso.onmicrosoft.com') verifies iss against
    // the token's tenant GUID in `tid` rather than pinning iss to the domain.
    const domainTenant = makeClient('contoso.onmicrosoft.com');
    domainTenant.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: goodSingle } }
        : { status: 200, body: { sub: 'm-1', email: 'ada@contoso.example' } };
    const domainProfile = await domainTenant.client.callback({
      code: 'c',
      state: 's',
      expectedState: 's',
      verifier: 'v',
      expectedNonce: 'n2',
    });
    asserts.assertStrictEquals(domainProfile.idTokenClaims?.tid, contosoGuid);
    asserts.assertStrictEquals(
      domainTenant.seenUrls[0],
      'https://login.microsoftonline.com/contoso.onmicrosoft.com/discovery/v2.0/keys',
    );

    // Multi-tenant `common` verifies signature against /common/.../keys,
    // requires `tid`, and enforces `iss === https://login.microsoftonline.com/{tid}/v2.0`.
    const multi = makeClient();
    multi.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: wrongTenant } }
        : { status: 200, body: { sub: 'm-1' } };
    const multiProfile = await multi.client.callback({
      code: 'c',
      state: 's',
      expectedState: 's',
      verifier: 'v',
      expectedNonce: 'n2',
    });
    asserts.assertStrictEquals(multiProfile.id, 'm-1');
    asserts.assertStrictEquals(multiProfile.idTokenClaims?.tid, otherGuid);
    asserts.assertStrictEquals(
      multi.seenUrls[0],
      'https://login.microsoftonline.com/common/discovery/v2.0/keys',
    );

    // Missing tid or iss/tid mismatch on `common` must be rejected.
    for (
      const badClaims of [
        {
          sub: 'm-1',
          iss: 'https://login.microsoftonline.com/other-tid/v2.0',
          aud: 'ms-client',
          exp: now + 300,
          nonce: 'n2',
        },
        {
          sub: 'm-1',
          iss: 'https://evil.example/v2.0',
          tid: 'other-tid',
          aud: 'ms-client',
          exp: now + 300,
          nonce: 'n2',
        },
      ]
    ) {
      const badTok = await issueJWT('ES256', badClaims, key.privateKey, {
        kid: 'ms-1',
      });
      multi.c._makeRequest = (opts: { method: string }) =>
        opts.method === 'POST'
          ? { status: 200, body: { access_token: 'at', id_token: badTok } }
          : { status: 200, body: { sub: 'm-1' } };
      await expectCode(
        multi.client.callback({
          code: 'c',
          state: 's',
          expectedState: 's',
          verifier: 'v',
          expectedNonce: 'n2',
        }),
        'OAUTH_IDTOKEN_INVALID',
      );
    }

    // `organizations` rejects personal MSA tid; `consumers` requires it.
    const msaTid = '9188040d-6c67-4c5b-b112-36a304b66dad';
    const msaTok = await issueJWT(
      'ES256',
      {
        sub: 'm-msa',
        iss: `https://login.microsoftonline.com/${msaTid}/v2.0`,
        tid: msaTid,
        aud: 'ms-client',
        exp: now + 300,
        nonce: 'n3',
      },
      key.privateKey,
      { kid: 'ms-1' },
    );
    const orgs = makeClient('organizations');
    orgs.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: msaTok } }
        : { status: 200, body: { sub: 'm-msa' } };
    await expectCode(
      orgs.client.callback({ code: 'c', verifier: 'v', expectedNonce: 'n3' }),
      'OAUTH_IDTOKEN_INVALID',
    );
    const consumers = makeClient('consumers');
    consumers.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: msaTok } }
        : { status: 200, body: { sub: 'm-msa' } };
    asserts.assertStrictEquals(
      (await consumers.client.callback({
        code: 'c',
        verifier: 'v',
        expectedNonce: 'n3',
      })).idTokenClaims?.tid,
      msaTid,
    );
    consumers.c._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: wrongTenant } }
        : { status: 200, body: { sub: 'm-1' } };
    await expectCode(
      consumers.client.callback({
        code: 'c',
        verifier: 'v',
        expectedNonce: 'n2',
      }),
      'OAUTH_IDTOKEN_INVALID',
    );
  });
});

describe('verifyOAuth, email trust and verified-email linking', () => {
  const EXPECTED = { state: 's', codeVerifier: 'v' };
  const PARAMS = { code: 'c', state: 's' };

  /**
   * A pact over one provider whose stubbed GETs answer by path, plus the
   * links and sessions it writes.
   */
  function world(
    config: Record<string, unknown>,
    gets: Record<string, unknown>,
    hooks: { linkOAuth?: boolean } = {},
  ) {
    const users = new Map<string, PactStoredUser>([
      ['acct', { id: 'acct', status: 'ACTIVE', grants: '{}' }],
    ]);
    const identifiers = new Map([['ada@example.dev', 'acct']]);
    const linked = new Map<string, string>();
    const p = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: {
        getUser: (q) => {
          if (q.by === 'ID') return users.get(q.id) ?? null;
          if (q.by === 'IDENTIFIER') {
            return users.get(identifiers.get(q.identifier) ?? '') ?? null;
          }
          return users.get(linked.get(`${q.provider}:${q.subject}`) ?? '') ??
            null;
        },
        ...(hooks.linkOAuth === false ? {} : {
          linkOAuth: (userId, link) => {
            linked.set(`${link.provider}:${link.subject}`, userId);
          },
        }),
      },
      options: {
        cache: { ttl: { session: 5 } },
        oauth: {
          idp: {
            clientId: 'cid',
            redirectUri: 'https://app.example.dev/cb',
            ...config,
          } as never,
        },
      },
    });
    // deno-lint-ignore no-explicit-any
    const client = (p as any).__oauth.get('idp');
    client._makeRequest = (opts: { method: string; path: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at' } }
        : { status: 200, body: gets[opts.path] };
    return { pact: p, linked };
  }

  it('returns the identity without a session; null for an unlinked one', async () => {
    const { pact: p, linked } = world({ kind: 'GITHUB' }, {
      '/user': { id: 7, login: 'octo' },
    });
    const unlinked = await p.verifyOAuth('idp', PARAMS, EXPECTED);
    asserts.assertStrictEquals(unlinked.principal, null);
    asserts.assertStrictEquals(unlinked.profile.id, '7');
    linked.set('idp:7', 'acct');
    const known = await p.verifyOAuth('idp', PARAMS, EXPECTED);
    asserts.assertStrictEquals(known.principal?.id, 'acct');
    asserts.assertFalse(known.mfaRequired);
  });

  it("takes GitHub's verified primary address from /user/emails", async () => {
    const { pact: p } = world({ kind: 'GITHUB' }, {
      '/user': { id: 7, login: 'octo', email: 'public@example.dev' },
      '/user/emails': [
        { email: 'old@example.dev', primary: false, verified: true },
        { email: 'Ada@Example.dev', primary: true, verified: true },
      ],
    });
    const { profile } = await p.verifyOAuth('idp', PARAMS, EXPECTED);
    asserts.assertStrictEquals(profile.email, 'Ada@Example.dev');
    asserts.assert(profile.emailVerified);
    const unverified = world({ kind: 'GITHUB' }, {
      '/user': { id: 7, email: 'public@example.dev' },
      '/user/emails': [
        { email: 'public@example.dev', primary: true, verified: false },
      ],
    });
    const plain = await unverified.pact.verifyOAuth('idp', PARAMS, EXPECTED);
    asserts.assertFalse(plain.profile.emailVerified);
  });

  it('emailTrust overrides the provider claim either way', async () => {
    const gets = {
      '/v1/userinfo': { sub: 'g1', email: 'a@x.dev', email_verified: false },
    };
    const always = world({ kind: 'GOOGLE', emailTrust: 'ALWAYS' }, gets);
    asserts.assert(
      (await always.pact.verifyOAuth('idp', PARAMS, EXPECTED)).profile
        .emailVerified,
    );
    const never = world({ kind: 'GOOGLE', emailTrust: 'NEVER' }, {
      '/v1/userinfo': { sub: 'g1', email: 'a@x.dev', email_verified: true },
    });
    asserts.assertFalse(
      (await never.pact.verifyOAuth('idp', PARAMS, EXPECTED)).profile
        .emailVerified,
    );
    asserts.assertThrows(
      () => world({ kind: 'GOOGLE', emailTrust: 'SOMETIMES' }, gets),
      PactError,
    );
  });

  it('linkVerifiedEmail links a verified address to its account and never an unverified one', async () => {
    const verified = {
      '/v1/userinfo': {
        sub: 'g1',
        email: 'ada@example.dev',
        email_verified: true,
      },
    };
    const { pact: p, linked } = world(
      { kind: 'GOOGLE', linkVerifiedEmail: true },
      verified,
    );
    const first = await p.oauthLogin('idp', PARAMS, EXPECTED);
    asserts.assertStrictEquals(first.principal.id, 'acct');
    asserts.assertEquals([...linked], [['idp:g1', 'acct']]);

    const unverified = world({ kind: 'GOOGLE', linkVerifiedEmail: true }, {
      '/v1/userinfo': {
        sub: 'g2',
        email: 'ada@example.dev',
        email_verified: false,
      },
    });
    await expectCode(
      unverified.pact.oauthLogin('idp', PARAMS, EXPECTED),
      'OAUTH_UNLINKED',
    );
    asserts.assertEquals(unverified.linked.size, 0);

    const hookless = world(
      { kind: 'GOOGLE', linkVerifiedEmail: true },
      verified,
      { linkOAuth: false },
    );
    await expectCode(
      hookless.pact.verifyOAuth('idp', PARAMS, EXPECTED),
      'MISSING_HOOK',
    );
  });
});

describe('clientAuth BASIC and dynamic clientSecret callbacks', () => {
  it('sends RFC 6749 §2.3.1 Authorization: Basic and omits body credentials', async () => {
    const client = new OAuthClient('basic', {
      kind: 'GITHUB',
      clientId: 'id:with space!',
      clientSecret: 'sec/ret+*(1)',
      clientAuth: 'BASIC',
      redirectUri: 'https://app.example.dev/cb',
    });
    let seenHeaders: Record<string, string> | undefined;
    let seenPayload: Record<string, unknown> | undefined;
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: {
      method: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    }) => {
      if (opts.method === 'POST') {
        seenHeaders = opts.headers;
        seenPayload = opts.payload;
        return { status: 200, body: { access_token: 'at' } };
      }
      return { status: 200, body: { id: 1, login: 'octo' } };
    };
    const profile = await client.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(profile.id, '1');
    const expectedBasic = `Basic ${
      btoa('id%3Awith+space%21:sec%2Fret%2B%2A%281%29')
    }`;
    asserts.assertStrictEquals(seenHeaders?.Authorization, expectedBasic);
    asserts.assertStrictEquals(seenPayload?.client_id, undefined);
    asserts.assertStrictEquals(seenPayload?.client_secret, undefined);
  });

  it('falls back to body client_id when clientAuth is BASIC on a public client', async () => {
    const client = new OAuthClient('pub', {
      kind: 'X',
      clientId: 'pub-cid',
      redirectUri: 'https://app.example.dev/cb',
    });
    let seenHeaders: Record<string, string> | undefined;
    let seenPayload: Record<string, unknown> | undefined;
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: {
      method: string;
      headers?: Record<string, string>;
      payload?: Record<string, unknown>;
    }) => {
      if (opts.method === 'POST') {
        seenHeaders = opts.headers;
        seenPayload = opts.payload;
        return { status: 200, body: { access_token: 'at' } };
      }
      return { status: 200, body: { data: { id: '42', username: 'xuser' } } };
    };
    const profile = await client.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(profile.id, '42');
    asserts.assertStrictEquals(seenHeaders?.Authorization, undefined);
    asserts.assertStrictEquals(seenPayload?.client_id, 'pub-cid');
    asserts.assertStrictEquals(seenPayload?.client_secret, undefined);
  });

  it('invokes a dynamic clientSecret callback per exchange and fails closed on errors/empty output', async () => {
    let calls = 0;
    const seenSecrets: unknown[] = [];
    const client = new OAuthClient('apple-dyn', {
      kind: 'GITHUB',
      clientId: 'cid',
      clientSecret: async () => await Promise.resolve(`jwt-${++calls}`),
      redirectUri: 'https://app.example.dev/cb',
    });
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: {
      method: string;
      payload?: Record<string, unknown>;
    }) => {
      if (opts.method === 'POST') {
        seenSecrets.push(opts.payload?.client_secret);
        return { status: 200, body: { access_token: 'at' } };
      }
      return { status: 200, body: { id: 9, login: 'ada' } };
    };
    await client.callback({ code: 'c1', verifier: 'v1' });
    await client.callback({ code: 'c2', verifier: 'v2' });
    asserts.assertEquals(seenSecrets, ['jwt-1', 'jwt-2']);

    for (
      const badSecret of [
        () => '',
        () => {
          throw new Error('vault down');
        },
      ]
    ) {
      const broken = new OAuthClient('broken', {
        kind: 'GITHUB',
        clientId: 'cid',
        clientSecret: badSecret,
        redirectUri: 'https://app.example.dev/cb',
      });
      await expectCode(
        broken.callback({ code: 'c', verifier: 'v' }),
        'OAUTH_EXCHANGE_FAILED',
      );
    }
  });
});

describe('CUSTOM plain-OAuth2 and custom profile normalizer', () => {
  it('routes CUSTOM endpoints, omits empty scope/nonce, and supports custom profile mapping', async () => {
    const client = new OAuthClient('corp', {
      kind: 'CUSTOM',
      clientId: 'c-id',
      clientSecret: 'c-sec',
      redirectUri: 'https://app.example.dev/cb',
      endpoints: {
        authorization: 'https://auth.internal.example/authorize',
        token: 'https://auth.internal.example/token',
        userinfo: 'https://api.internal.example/me',
      },
      profile: (raw) => ({
        id: typeof raw.emp_id === 'string' ? raw.emp_id : undefined,
        email: typeof raw.work_mail === 'string' ? raw.work_mail : undefined,
        emailVerified: true,
        name: typeof raw.full_name === 'string' ? raw.full_name : undefined,
      }),
    });
    const redirect = await client.authorizationUrl();
    const url = new URL(redirect.url);
    asserts.assertStrictEquals(
      `${url.origin}${url.pathname}`,
      'https://auth.internal.example/authorize',
    );
    asserts.assertStrictEquals(url.searchParams.get('scope'), null);
    asserts.assertStrictEquals(redirect.nonce, undefined);

    const seenTargets: string[] = [];
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: {
      baseURL: string;
      path: string;
      method: string;
    }) => {
      seenTargets.push(`${opts.method} ${opts.baseURL}${opts.path}`);
      if (opts.method === 'POST') {
        return { status: 200, body: { access_token: 'at' } };
      }
      return {
        status: 200,
        body: {
          emp_id: 'E-99',
          work_mail: 'ada@corp.example',
          full_name: 'Ada',
        },
      };
    };
    const profile = await client.callback({ code: 'c', verifier: 'v' });
    asserts.assertEquals(seenTargets, [
      'POST https://auth.internal.example/token',
      'GET https://api.internal.example/me',
    ]);
    asserts.assertStrictEquals(profile.id, 'E-99');
    asserts.assertStrictEquals(profile.email, 'ada@corp.example');
    asserts.assertStrictEquals(profile.name, 'Ada');
    asserts.assert(profile.emailVerified);
    asserts.assertStrictEquals(await client.logoutUrl(), null);
  });

  it('uses fallback normalizer for CUSTOM without profile override', async () => {
    const client = new OAuthClient('plain-custom', {
      kind: 'CUSTOM',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      scopes: ['read'],
      endpoints: {
        authorization: 'https://idp.example/auth',
        token: 'https://idp.example/token',
        userinfo: 'https://idp.example/userinfo',
      },
    });
    const redirect = await client.authorizationUrl();
    asserts.assertStrictEquals(
      new URL(redirect.url).searchParams.get('scope'),
      'read',
    );
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST' ? { status: 200, body: { access_token: 'at' } } : {
        status: 200,
        body: {
          id: 55,
          login: 'octocat',
          avatar_url: 'https://idp.example/a.png',
        },
      };
    const profile = await client.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(profile.id, '55');
    asserts.assertStrictEquals(profile.name, 'octocat');
    asserts.assertStrictEquals(profile.avatar, 'https://idp.example/a.png');
  });
});

describe('allowedDomains and Google Workspace hd enforcement', () => {
  function clientWithUserinfo(
    config: Record<string, unknown>,
    userinfo: Record<string, unknown>,
  ): OAuthClient {
    const client = new OAuthClient('dom', {
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      ...config,
    } as never);
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at' } }
        : { status: 200, body: userinfo };
    return client;
  }

  it('allows verified email in allowedDomains and rejects other or unverified emails', async () => {
    const ok = clientWithUserinfo(
      { kind: 'LINKEDIN', allowedDomains: ['Acme.Example'] },
      { sub: 'u1', email: 'Ada@ACME.example', email_verified: true },
    );
    asserts.assertStrictEquals(
      (await ok.callback({ code: 'c', verifier: 'v' })).id,
      'u1',
    );

    const wrongDomain = clientWithUserinfo(
      { kind: 'LINKEDIN', allowedDomains: ['acme.example'] },
      { sub: 'u2', email: 'bob@other.example', email_verified: true },
    );
    await expectCode(
      wrongDomain.callback({ code: 'c', verifier: 'v' }),
      'OAUTH_DOMAIN_NOT_ALLOWED',
    );

    const unverified = clientWithUserinfo(
      { kind: 'LINKEDIN', allowedDomains: ['acme.example'] },
      { sub: 'u3', email: 'ada@acme.example', email_verified: false },
    );
    await expectCode(
      unverified.callback({ code: 'c', verifier: 'v' }),
      'OAUTH_DOMAIN_NOT_ALLOWED',
    );
  });

  it('requires Google Workspace hd claim to match allowedDomains', async () => {
    const workspace = clientWithUserinfo(
      { kind: 'GOOGLE', allowedDomains: ['acme.example'] },
      {
        sub: 'g1',
        email: 'ada@acme.example',
        email_verified: true,
        hd: 'acme.example',
      },
    );
    asserts.assertStrictEquals(
      (await workspace.callback({ code: 'c', verifier: 'v' })).id,
      'g1',
    );

    // Personal Google account registered with an org email lacks `hd`.
    const unmanaged = clientWithUserinfo(
      { kind: 'GOOGLE', allowedDomains: ['acme.example'] },
      { sub: 'g2', email: 'ada@acme.example', email_verified: true },
    );
    await expectCode(
      unmanaged.callback({ code: 'c', verifier: 'v' }),
      'OAUTH_DOMAIN_NOT_ALLOWED',
    );

    const wrongHd = clientWithUserinfo(
      { kind: 'GOOGLE', allowedDomains: ['acme.example'] },
      {
        sub: 'g3',
        email: 'ada@acme.example',
        email_verified: true,
        hd: 'evil.example',
      },
    );
    await expectCode(
      wrongHd.callback({ code: 'c', verifier: 'v' }),
      'OAUTH_DOMAIN_NOT_ALLOWED',
    );
  });
});

describe('oauthLogoutUrl (OIDC RP-Initiated Logout)', () => {
  it('builds logout URLs from OIDC discovery and MICROSOFT preset, and returns null when absent', async () => {
    const p = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      options: {
        oauth: {
          oidc: {
            kind: 'OIDC',
            issuer: 'https://idp.example',
            clientId: 'oidc-cid',
            redirectUri: 'https://app.example.dev/cb',
          },
          ms: {
            kind: 'MICROSOFT',
            tenant: 'contoso',
            clientId: 'ms-cid',
            redirectUri: 'https://app.example.dev/ms',
          },
          gh: {
            kind: 'GITHUB',
            clientId: 'gh-cid',
            redirectUri: 'https://app.example.dev/gh',
          },
        },
      },
    });
    // deno-lint-ignore no-explicit-any
    (p as any).__oauth.get('oidc')._makeRequest = () => ({
      status: 200,
      body: {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        end_session_endpoint: 'https://idp.example/logout',
      },
    });

    const oidcUrl = await p.oauthLogoutUrl('oidc', {
      idTokenHint: 'idt-1',
      postLogoutRedirectUri: 'https://app.example.dev/signed-out',
      state: 'bye-1',
    });
    asserts.assertExists(oidcUrl);
    const parsedOidc = new URL(oidcUrl);
    asserts.assertStrictEquals(
      `${parsedOidc.origin}${parsedOidc.pathname}`,
      'https://idp.example/logout',
    );
    asserts.assertStrictEquals(
      parsedOidc.searchParams.get('client_id'),
      'oidc-cid',
    );
    asserts.assertStrictEquals(
      parsedOidc.searchParams.get('id_token_hint'),
      'idt-1',
    );
    asserts.assertStrictEquals(
      parsedOidc.searchParams.get('post_logout_redirect_uri'),
      'https://app.example.dev/signed-out',
    );
    asserts.assertStrictEquals(parsedOidc.searchParams.get('state'), 'bye-1');

    const msUrl = await p.oauthLogoutUrl('ms', {
      postLogoutRedirectUri: 'https://app.example.dev/',
    });
    asserts.assertExists(msUrl);
    asserts.assert(
      msUrl.startsWith(
        'https://login.microsoftonline.com/contoso/oauth2/v2.0/logout?',
      ),
    );

    asserts.assertStrictEquals(await p.oauthLogoutUrl('gh'), null);
    await expectCode(p.oauthLogoutUrl('missing'), 'UNKNOWN_PROVIDER');
  });

  it('builds Cognito logout URL with logout_uri (omitting id_token_hint)', async () => {
    const cognito = new OAuthClient('cog-out', {
      kind: 'COGNITO',
      region: 'eu-west-1',
      userPoolId: 'eu-west-1_Ab12',
      domain: 'acme.auth.eu-west-1.amazoncognito.com',
      clientId: 'cog-cid',
      redirectUri: 'https://app.example.dev/cb',
      fetch: () =>
        Promise.resolve(
          Response.json({
            authorization_endpoint:
              'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/authorize',
            token_endpoint:
              'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/token',
          }),
        ),
    });
    const url = await cognito.logoutUrl({
      idTokenHint: 'idt-ignored',
      postLogoutRedirectUri: 'https://app.example.dev/signed-out',
      state: 's1',
    });
    asserts.assertExists(url);
    const parsed = new URL(url);
    asserts.assertStrictEquals(
      `${parsed.origin}${parsed.pathname}`,
      'https://acme.auth.eu-west-1.amazoncognito.com/logout',
    );
    asserts.assertStrictEquals(parsed.searchParams.get('client_id'), 'cog-cid');
    asserts.assertStrictEquals(
      parsed.searchParams.get('logout_uri'),
      'https://app.example.dev/signed-out',
    );
    asserts.assertStrictEquals(
      parsed.searchParams.get('post_logout_redirect_uri'),
      null,
    );
    asserts.assertStrictEquals(parsed.searchParams.get('id_token_hint'), null);
    asserts.assertStrictEquals(parsed.searchParams.get('state'), 's1');

    // AWS Cognito /logout requires logout_uri — omitting postLogoutRedirectUri fails closed.
    await expectCode(cognito.logoutUrl(), 'INVALID_OPTION');
  });

  it('rejects an untrusted end_session_endpoint in OIDC discovery', async () => {
    const client = new OAuthClient('evil-logout', {
      kind: 'OIDC',
      issuer: 'https://idp.example',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
    });
    // deno-lint-ignore no-explicit-any
    (client as any)._makeRequest = () => ({
      status: 200,
      body: {
        authorization_endpoint: 'https://idp.example/authorize',
        token_endpoint: 'https://idp.example/token',
        end_session_endpoint: 'https://attacker.example/logout',
      },
    });
    await expectCode(client.logoutUrl(), 'OAUTH_EXCHANGE_FAILED');
  });
});

describe('enterprise OIDC presets (OKTA, AUTH0, COGNITO, KEYCLOAK)', () => {
  async function ecKeyset(kid: string) {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return {
      privateKey: pair.privateKey,
      jwks: { keys: [{ ...pub, kid, alg: 'ES256', use: 'sig' }] },
    };
  }

  it('discovers OKTA (org and custom authServer), AUTH0, COGNITO, and KEYCLOAK with JWKS verification', async () => {
    const { privateKey, jwks } = await ecKeyset('ent-1');
    const now = Math.floor(Date.now() / 1000);
    const sign = (iss: string, aud: string, nonce: string, sub = 'u-ent') =>
      issueJWT(
        'ES256',
        { sub, iss, aud, nonce, exp: now + 300 },
        privateKey,
        { kid: 'ent-1' },
      );

    // OKTA org server (no authServer)
    const oktaOrg = new OAuthClient('okta-org', {
      kind: 'OKTA',
      domain: 'acme.okta.com',
      clientId: 'ok-1',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const oktaOrgPaths: string[] = [];
    const oktaOrgToken = await sign('https://acme.okta.com', 'ok-1', 'n-ok');
    // deno-lint-ignore no-explicit-any
    (oktaOrg as any)._fetch = () =>
      Promise.resolve(new Response(JSON.stringify(jwks), { status: 200 }));
    // deno-lint-ignore no-explicit-any
    (oktaOrg as any)._makeRequest = (
      opts: { baseURL: string; path: string; method: string },
    ) => {
      oktaOrgPaths.push(`${opts.baseURL}${opts.path}`);
      if (opts.path.endsWith('/openid-configuration')) {
        return {
          status: 200,
          body: {
            authorization_endpoint: 'https://acme.okta.com/oauth2/v1/authorize',
            token_endpoint: 'https://acme.okta.com/oauth2/v1/token',
            userinfo_endpoint: 'https://acme.okta.com/oauth2/v1/userinfo',
            jwks_uri: 'https://acme.okta.com/oauth2/v1/keys',
            end_session_endpoint: 'https://acme.okta.com/oauth2/v1/logout',
          },
        };
      }
      if (opts.method === 'POST') {
        return {
          status: 200,
          body: { access_token: 'at', id_token: oktaOrgToken },
        };
      }
      return {
        status: 200,
        body: {
          sub: 'u-ent',
          email: 'ada@acme.example',
          email_verified: true,
        },
      };
    };
    const oktaProfile = await oktaOrg.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'n-ok',
    });
    asserts.assertStrictEquals(oktaProfile.id, 'u-ent');
    asserts.assertStrictEquals(
      oktaOrgPaths[0],
      'https://acme.okta.com/.well-known/openid-configuration',
    );
    asserts.assert(
      (await oktaOrg.logoutUrl())?.startsWith(
        'https://acme.okta.com/oauth2/v1/logout?',
      ),
    );

    // OKTA custom authServer
    const oktaCustom = new OAuthClient('okta-def', {
      kind: 'OKTA',
      domain: 'acme.okta.com',
      authServer: 'default',
      clientId: 'ok-2',
      redirectUri: 'https://app.example.dev/cb',
    });
    let customDiscoveryUrl = '';
    // deno-lint-ignore no-explicit-any
    (oktaCustom as any)._makeRequest = (
      opts: { baseURL: string; path: string },
    ) => {
      customDiscoveryUrl = `${opts.baseURL}${opts.path}`;
      return {
        status: 200,
        body: {
          authorization_endpoint:
            'https://acme.okta.com/oauth2/default/v1/authorize',
          token_endpoint: 'https://acme.okta.com/oauth2/default/v1/token',
        },
      };
    };
    await oktaCustom.authorizationUrl();
    asserts.assertStrictEquals(
      customDiscoveryUrl,
      'https://acme.okta.com/oauth2/default/.well-known/openid-configuration',
    );

    // AUTH0 pins trailing-slash issuer `https://{domain}/`
    const auth0 = new OAuthClient('auth0', {
      kind: 'AUTH0',
      domain: 'acme.us.auth0.com',
      clientId: 'a0-cid',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const auth0Token = await sign(
      'https://acme.us.auth0.com/',
      'a0-cid',
      'n0',
      'auth0|1',
    );
    // deno-lint-ignore no-explicit-any
    (auth0 as any)._fetch = () =>
      Promise.resolve(new Response(JSON.stringify(jwks), { status: 200 }));
    // deno-lint-ignore no-explicit-any
    (auth0 as any)._makeRequest = (
      opts: { path: string; method: string },
    ) => {
      if (opts.path.endsWith('/openid-configuration')) {
        return {
          status: 200,
          body: {
            authorization_endpoint: 'https://acme.us.auth0.com/authorize',
            token_endpoint: 'https://acme.us.auth0.com/oauth/token',
            userinfo_endpoint: 'https://acme.us.auth0.com/userinfo',
            jwks_uri: 'https://acme.us.auth0.com/.well-known/jwks.json',
          },
        };
      }
      if (opts.method === 'POST') {
        return {
          status: 200,
          body: { access_token: 'at', id_token: auth0Token },
        };
      }
      return { status: 200, body: { sub: 'auth0|1', email: 'a@b.c' } };
    };
    asserts.assertStrictEquals(
      (await auth0.callback({ code: 'c', verifier: 'v', expectedNonce: 'n0' }))
        .id,
      'auth0|1',
    );

    // COGNITO auto-trusts Hosted UI domain and accepts string 'true' email_verified
    const cognito = new OAuthClient('cog', {
      kind: 'COGNITO',
      region: 'eu-west-1',
      userPoolId: 'eu-west-1_Ab12',
      domain: 'acme.auth.eu-west-1.amazoncognito.com',
      clientId: 'cog-cid',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const cogToken = await sign(
      'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Ab12',
      'cog-cid',
      'nc',
      'cog-sub',
    );
    // deno-lint-ignore no-explicit-any
    (cognito as any)._fetch = () =>
      Promise.resolve(new Response(JSON.stringify(jwks), { status: 200 }));
    // deno-lint-ignore no-explicit-any
    (cognito as any)._makeRequest = (
      opts: { path: string; method: string },
    ) => {
      if (opts.path.endsWith('/openid-configuration')) {
        return {
          status: 200,
          body: {
            authorization_endpoint:
              'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/authorize',
            token_endpoint:
              'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/token',
            userinfo_endpoint:
              'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/userInfo',
            jwks_uri:
              'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Ab12/.well-known/jwks.json',
          },
        };
      }
      if (opts.method === 'POST') {
        return {
          status: 200,
          body: { access_token: 'at', id_token: cogToken },
        };
      }
      return {
        status: 200,
        body: {
          sub: 'cog-sub',
          email: 'ada@acme.example',
          email_verified: 'true',
          'cognito:username': 'ada',
        },
      };
    };
    const cogProfile = await cognito.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'nc',
    });
    asserts.assertStrictEquals(cogProfile.id, 'cog-sub');
    asserts.assert(cogProfile.emailVerified);
    asserts.assertStrictEquals(cogProfile.name, 'ada');

    // COGNITO still refuses an unlisted third host
    const cognitoBad = new OAuthClient('cog-bad', {
      kind: 'COGNITO',
      region: 'eu-west-1',
      userPoolId: 'eu-west-1_Ab12',
      domain: 'acme.auth.eu-west-1.amazoncognito.com',
      clientId: 'cog-cid',
      redirectUri: 'https://app.example.dev/cb',
    });
    // deno-lint-ignore no-explicit-any
    (cognitoBad as any)._makeRequest = () => ({
      status: 200,
      body: {
        authorization_endpoint: 'https://evil.example/authorize',
        token_endpoint:
          'https://acme.auth.eu-west-1.amazoncognito.com/oauth2/token',
      },
    });
    await expectCode(cognitoBad.authorizationUrl(), 'OAUTH_EXCHANGE_FAILED');

    // KEYCLOAK strips trailing slash on baseUrl and falls back to preferred_username
    const kc = new OAuthClient('kc', {
      kind: 'KEYCLOAK',
      baseUrl: 'https://sso.acme.example/auth/',
      realm: 'corp',
      clientId: 'kc-cid',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const kcToken = await sign(
      'https://sso.acme.example/auth/realms/corp',
      'kc-cid',
      'nk',
      'kc-1',
    );
    let kcDiscovery = '';
    // deno-lint-ignore no-explicit-any
    (kc as any)._fetch = () =>
      Promise.resolve(new Response(JSON.stringify(jwks), { status: 200 }));
    // deno-lint-ignore no-explicit-any
    (kc as any)._makeRequest = (
      opts: { baseURL: string; path: string; method: string },
    ) => {
      if (opts.path.endsWith('/openid-configuration')) {
        kcDiscovery = `${opts.baseURL}${opts.path}`;
        return {
          status: 200,
          body: {
            authorization_endpoint:
              'https://sso.acme.example/auth/realms/corp/protocol/openid-connect/auth',
            token_endpoint:
              'https://sso.acme.example/auth/realms/corp/protocol/openid-connect/token',
            userinfo_endpoint:
              'https://sso.acme.example/auth/realms/corp/protocol/openid-connect/userinfo',
            jwks_uri:
              'https://sso.acme.example/auth/realms/corp/protocol/openid-connect/certs',
          },
        };
      }
      if (opts.method === 'POST') {
        return { status: 200, body: { access_token: 'at', id_token: kcToken } };
      }
      return {
        status: 200,
        body: { sub: 'kc-1', preferred_username: 'ada.l' },
      };
    };
    const kcProfile = await kc.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'nk',
    });
    asserts.assertStrictEquals(
      kcDiscovery,
      'https://sso.acme.example/auth/realms/corp/.well-known/openid-configuration',
    );
    asserts.assertStrictEquals(kcProfile.name, 'ada.l');
  });
});

describe('social and developer presets (GITLAB, SLACK, LINKEDIN, X)', () => {
  async function ecKeyset(kid: string) {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return {
      privateKey: pair.privateKey,
      jwks: { keys: [{ ...pub, kid, alg: 'ES256', use: 'sig' }] },
    };
  }

  it('supports default and self-hosted GITLAB with JWKS verification', async () => {
    const { privateKey, jwks } = await ecKeyset('gl-1');
    const now = Math.floor(Date.now() / 1000);
    const gl = new OAuthClient('gl', {
      kind: 'GITLAB',
      baseUrl: 'https://git.acme.example/',
      clientId: 'gl-cid',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const redirect = await gl.authorizationUrl();
    asserts.assert(
      redirect.url.startsWith('https://git.acme.example/oauth/authorize?'),
    );
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'gl-1',
        iss: 'https://git.acme.example',
        aud: 'gl-cid',
        nonce: 'n',
        exp: now + 300,
      },
      privateKey,
      { kid: 'gl-1' },
    );
    let seenJwks = '';
    // deno-lint-ignore no-explicit-any
    (gl as any)._fetch = (input: RequestInfo | URL) => {
      seenJwks = typeof input === 'string' ? input : input.toString();
      return Promise.resolve(
        new Response(JSON.stringify(jwks), { status: 200 }),
      );
    };
    // deno-lint-ignore no-explicit-any
    (gl as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: idToken } }
        : { status: 200, body: { sub: 'gl-1', nickname: 'ada' } };
    const profile = await gl.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'n',
    });
    asserts.assertStrictEquals(
      seenJwks,
      'https://git.acme.example/oauth/discovery/keys',
    );
    asserts.assertStrictEquals(profile.name, 'ada');

    const defaultGl = new OAuthClient('gl-def', {
      kind: 'GITLAB',
      clientId: 'gl-cid',
      redirectUri: 'https://app.example.dev/cb',
    });
    asserts.assert(
      (await defaultGl.authorizationUrl()).url.startsWith(
        'https://gitlab.com/oauth/authorize?',
      ),
    );
  });

  it('handles SLACK OIDC JWKS and HTTP 200 { ok: false } failures', async () => {
    const { privateKey, jwks } = await ecKeyset('sl-1');
    const now = Math.floor(Date.now() / 1000);
    const slack = new OAuthClient('slack', {
      kind: 'SLACK',
      clientId: 'sl-cid',
      clientSecret: 'sl-sec',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'U123',
        iss: 'https://slack.com',
        aud: 'sl-cid',
        nonce: 'ns',
        exp: now + 300,
      },
      privateKey,
      { kid: 'sl-1' },
    );
    // deno-lint-ignore no-explicit-any
    (slack as any)._fetch = () =>
      Promise.resolve(new Response(JSON.stringify(jwks), { status: 200 }));
    // deno-lint-ignore no-explicit-any
    (slack as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? {
          status: 200,
          body: { ok: true, access_token: 'at', id_token: idToken },
        }
        : {
          status: 200,
          body: {
            ok: true,
            sub: 'U123',
            email: 'ada@acme.example',
            email_verified: true,
            'https://slack.com/user_image_192': 'https://slack.com/img.png',
          },
        };
    const profile = await slack.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'ns',
    });
    asserts.assertStrictEquals(profile.id, 'U123');
    asserts.assertStrictEquals(profile.avatar, 'https://slack.com/img.png');

    // HTTP 200 token failure `{ ok: false }`
    // deno-lint-ignore no-explicit-any
    (slack as any)._makeRequest = () => ({
      status: 200,
      body: { ok: false, error: 'invalid_code' },
    });
    const tokErr = await asserts.assertRejects(
      () => slack.callback({ code: 'bad', verifier: 'v' }),
      PactError,
    );
    asserts.assertStrictEquals(tokErr.code, 'OAUTH_EXCHANGE_FAILED');
    asserts.assertStrictEquals(tokErr.context.error, 'invalid_code');

    // HTTP 200 userinfo failure `{ ok: false }`
    // deno-lint-ignore no-explicit-any
    (slack as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? {
          status: 200,
          body: { ok: true, access_token: 'at', id_token: idToken },
        }
        : { status: 200, body: { ok: false, error: 'token_revoked' } };
    const uiErr = await asserts.assertRejects(
      () => slack.callback({ code: 'c', verifier: 'v' }),
      PactError,
    );
    asserts.assertStrictEquals(uiErr.code, 'OAUTH_PROFILE_FAILED');
    asserts.assertStrictEquals(uiErr.context.error, 'token_revoked');
  });

  it('verifies LINKEDIN OIDC id_token against https://www.linkedin.com/oauth and rejects bare origin', async () => {
    const { privateKey, jwks } = await ecKeyset('li-1');
    const now = Math.floor(Date.now() / 1000);
    const li = new OAuthClient('li', {
      kind: 'LINKEDIN',
      clientId: 'li-cid',
      clientSecret: 'li-sec',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
    });
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'li-sub',
        iss: 'https://www.linkedin.com/oauth',
        aud: 'li-cid',
        nonce: 'nl',
        exp: now + 300,
      },
      privateKey,
      { kid: 'li-1' },
    );
    let seenJwks = '';
    // deno-lint-ignore no-explicit-any
    (li as any)._fetch = (input: RequestInfo | URL) => {
      seenJwks = typeof input === 'string' ? input : input.toString();
      return Promise.resolve(
        new Response(JSON.stringify(jwks), { status: 200 }),
      );
    };
    // deno-lint-ignore no-explicit-any
    (li as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: idToken } }
        : {
          status: 200,
          body: {
            sub: 'li-sub',
            name: 'Ada Lovelace',
            email: 'ada@example.dev',
            email_verified: true,
          },
        };
    const profile = await li.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'nl',
    });
    asserts.assertStrictEquals(
      seenJwks,
      'https://www.linkedin.com/oauth/openid/jwks',
    );
    asserts.assertStrictEquals(profile.id, 'li-sub');
    asserts.assert(profile.emailVerified);

    const wrongIss = await issueJWT(
      'ES256',
      {
        sub: 'li-sub',
        iss: 'https://www.linkedin.com',
        aud: 'li-cid',
        nonce: 'nl',
        exp: now + 300,
      },
      privateKey,
      { kid: 'li-1' },
    );
    // deno-lint-ignore no-explicit-any
    (li as any)._makeRequest = (opts: { method: string }) =>
      opts.method === 'POST'
        ? { status: 200, body: { access_token: 'at', id_token: wrongIss } }
        : { status: 200, body: { sub: 'li-sub' } };
    await expectCode(
      li.callback({ code: 'c', verifier: 'v', expectedNonce: 'nl' }),
      'OAUTH_IDTOKEN_INVALID',
    );
  });

  it('configures X with Basic client auth, tweet.read/users.read/users.email scopes, and confirmed_email field', async () => {
    const x = new OAuthClient('x', {
      kind: 'X',
      clientId: 'x-cid',
      clientSecret: 'x-sec',
      redirectUri: 'https://app.example.dev/cb',
    });
    const redirect = await x.authorizationUrl();
    const redirectUrl = new URL(redirect.url);
    asserts.assertStrictEquals(
      `${redirectUrl.origin}${redirectUrl.pathname}`,
      'https://x.com/i/oauth2/authorize',
    );
    asserts.assertStrictEquals(
      redirectUrl.searchParams.get('scope'),
      'tweet.read users.read users.email',
    );
    asserts.assertStrictEquals(redirect.nonce, undefined);

    let seenAuthHeader: string | undefined;
    let seenUserinfoUrl = '';
    let seenUserFields: string | undefined;
    // deno-lint-ignore no-explicit-any
    (x as any)._makeRequest = (opts: {
      method: string;
      baseURL: string;
      path: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
    }) => {
      if (opts.method === 'POST') {
        seenAuthHeader = opts.headers?.Authorization;
        return { status: 200, body: { access_token: 'at' } };
      }
      seenUserinfoUrl = `${opts.baseURL}${opts.path}`;
      seenUserFields = opts.query?.['user.fields'];
      return {
        status: 200,
        body: {
          data: {
            id: '987',
            name: 'Ada',
            username: 'ada_x',
            confirmed_email: 'ada@x.example',
            profile_image_url: 'https://pbs.twimg.com/a.jpg',
          },
        },
      };
    };
    const profile = await x.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(seenAuthHeader, `Basic ${btoa('x-cid:x-sec')}`);
    asserts.assertStrictEquals(seenUserinfoUrl, 'https://api.x.com/2/users/me');
    asserts.assertStrictEquals(
      seenUserFields,
      'profile_image_url,confirmed_email',
    );
    asserts.assertStrictEquals(profile.id, '987');
    asserts.assertStrictEquals(profile.email, 'ada@x.example');
    asserts.assertStrictEquals(profile.name, 'Ada');
    asserts.assertStrictEquals(profile.avatar, 'https://pbs.twimg.com/a.jpg');

    // Dropping users.email from scopes omits confirmed_email from user.fields.
    let noEmailFields: string | undefined;
    const xNoEmail = new OAuthClient('x-no-email', {
      kind: 'X',
      clientId: 'x-cid',
      clientSecret: 'x-sec',
      scopes: ['tweet.read', 'users.read'],
      redirectUri: 'https://app.example.dev/cb',
    });
    // deno-lint-ignore no-explicit-any
    (xNoEmail as any)._makeRequest = (opts: {
      method: string;
      query?: Record<string, string>;
    }) => {
      if (opts.method === 'POST') {
        return { status: 200, body: { access_token: 'at' } };
      }
      noEmailFields = opts.query?.['user.fields'];
      return { status: 200, body: { data: { id: '987', username: 'ada_x' } } };
    };
    await xNoEmail.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(noEmailFields, 'profile_image_url');
  });
});

describe('extended provider config validation', () => {
  it('rejects malformed or cross-kind options eagerly at construction', () => {
    const cases: Record<string, unknown>[] = [
      // clientSecret / clientAuth / profile / allowedDomains
      {
        kind: 'GITHUB',
        clientId: 'x',
        clientSecret: '',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        clientSecret: 42,
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        clientAuth: 'JWT',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        profile: 'not-a-fn',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GOOGLE',
        clientId: 'x',
        allowedDomains: [],
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GOOGLE',
        clientId: 'x',
        allowedDomains: ['@acme.com'],
        redirectUri: 'https://a/cb',
      },
      // Cross-kind option leaks
      {
        kind: 'GOOGLE',
        clientId: 'x',
        tenant: 'contoso',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'OKTA',
        clientId: 'x',
        domain: 'acme.okta.com',
        issuer: 'https://acme.okta.com',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'AUTH0',
        clientId: 'x',
        domain: 'acme.us.auth0.com',
        authServer: 'default',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GOOGLE',
        clientId: 'x',
        domain: 'acme.com',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        endpoints: {
          authorization: 'https://a/a',
          token: 'https://a/t',
          userinfo: 'https://a/u',
        },
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITLAB',
        clientId: 'x',
        discoveryHosts: ['gitlab.com'],
        redirectUri: 'https://a/cb',
      },
      // Missing / invalid preset-specific fields
      { kind: 'OKTA', clientId: 'x', redirectUri: 'https://a/cb' },
      {
        kind: 'OKTA',
        clientId: 'x',
        domain: 'acme.okta.com',
        authServer: '../evil',
        redirectUri: 'https://a/cb',
      },
      { kind: 'AUTH0', clientId: 'x', redirectUri: 'https://a/cb' },
      {
        kind: 'COGNITO',
        clientId: 'x',
        region: 'eu-west-1',
        userPoolId: 'eu-west-1_Ab12',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'COGNITO',
        clientId: 'x',
        region: 'EU_WEST',
        userPoolId: 'eu-west-1_Ab12',
        domain: 'acme.auth.eu-west-1.amazoncognito.com',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'KEYCLOAK',
        clientId: 'x',
        baseUrl: 'http://sso.acme.com',
        realm: 'corp',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'KEYCLOAK',
        clientId: 'x',
        baseUrl: 'https://sso.acme.com?q=1',
        realm: 'corp',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'KEYCLOAK',
        clientId: 'x',
        baseUrl: 'https://sso.acme.com',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITLAB',
        clientId: 'x',
        baseUrl: 'http://git.acme.com',
        redirectUri: 'https://a/cb',
      },
      { kind: 'CUSTOM', clientId: 'x', redirectUri: 'https://a/cb' },
      {
        kind: 'CUSTOM',
        clientId: 'x',
        redirectUri: 'https://a/cb',
        endpoints: {
          authorization: 'http://a/auth',
          token: 'https://a/token',
          userinfo: 'https://a/me',
        },
      },
      {
        kind: 'GOOGLE',
        clientId: 'x',
        fetch: 'not-a-fn',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'GITHUB',
        clientId: 'x',
        trustDiscoveryEndpoint: () => true,
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'OIDC',
        issuer: 'https://idp.example',
        clientId: 'x',
        trustDiscoveryEndpoint: 'not-a-fn',
        redirectUri: 'https://a/cb',
      },
      // Unsafe or unusable MICROSOFT multi-tenant combinations
      {
        kind: 'MICROSOFT',
        clientId: 'x',
        emailTrust: 'ALWAYS',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        tenant: 'organizations',
        clientId: 'x',
        emailTrust: 'ALWAYS',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        tenant: 'consumers',
        clientId: 'x',
        emailTrust: 'ALWAYS',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        clientId: 'x',
        allowedDomains: ['corp.example'],
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        tenant: 'organizations',
        clientId: 'x',
        allowedDomains: ['corp.example'],
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        tenant: '9188040d-6c67-4c5b-b112-36a304b66dad',
        clientId: 'x',
        emailTrust: 'ALWAYS',
        redirectUri: 'https://a/cb',
      },
      {
        kind: 'MICROSOFT',
        tenant: '9188040D-6C67-4C5B-B112-36A304B66DAD',
        clientId: 'x',
        allowedDomains: ['corp.example'],
        redirectUri: 'https://a/cb',
      },
    ];
    for (const bad of cases) {
      const err = asserts.assertThrows(
        () => new OAuthClient('bad', bad as never),
        PactError,
      );
      asserts.assertStrictEquals(err.code, 'INVALID_OPTION');
    }
    // Single-tenant MICROSOFT GUID + emailTrust 'ALWAYS' + allowedDomains is valid.
    new OAuthClient('ok-ms', {
      kind: 'MICROSOFT',
      tenant: '11111111-2222-3333-4444-555555555555',
      clientId: 'x',
      emailTrust: 'ALWAYS',
      allowedDomains: ['corp.example'],
      redirectUri: 'https://a/cb',
    });
  });
});

describe('custom fetch transport, User-Agent, extraParams, AUTO clientAuth, OIDC §5.3.4, and trustDiscoveryEndpoint', () => {
  async function ecKeyset(kid: string) {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    return {
      privateKey: pair.privateKey,
      jwks: { keys: [{ ...pub, kid, alg: 'ES256', use: 'sig' }] },
    };
  }

  it('routes every OIDC and GitHub outbound call through config.fetch with User-Agent', async () => {
    const { privateKey, jwks } = await ecKeyset('f-1');
    const now = Math.floor(Date.now() / 1000);
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'u-fetch',
        iss: 'https://sso.acme.example',
        aud: 'cid',
        nonce: 'nf',
        email: 'ada@acme.example',
        email_verified: true,
        name: 'Ada Lovelace',
        exp: now + 300,
      },
      privateKey,
      { kid: 'f-1' },
    );

    const seen: { url: string; ua: string | null; auth: string | null }[] = [];
    const customFetch = (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === 'string'
        ? input
        : input instanceof URL
        ? input.toString()
        : input.url;
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        ua: headers.get('user-agent'),
        auth: headers.get('authorization'),
      });
      if (url === 'https://sso.acme.example/.well-known/openid-configuration') {
        return Promise.resolve(
          Response.json({
            authorization_endpoint: 'https://sso.acme.example/authorize',
            token_endpoint: 'https://sso.acme.example/token',
            userinfo_endpoint: 'https://sso.acme.example/userinfo',
            jwks_uri: 'https://sso.acme.example/jwks',
          }),
        );
      }
      if (url === 'https://sso.acme.example/token') {
        return Promise.resolve(
          Response.json({ access_token: 'at-1', id_token: idToken }),
        );
      }
      if (url === 'https://sso.acme.example/jwks') {
        return Promise.resolve(Response.json(jwks));
      }
      if (url === 'https://sso.acme.example/userinfo') {
        // Deliberately omit email/name so OIDC fallback from verified idTokenClaims is exercised.
        return Promise.resolve(Response.json({ sub: 'u-fetch' }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    };

    const oidc = new OAuthClient('tenant-oidc', {
      kind: 'OIDC',
      issuer: 'https://sso.acme.example',
      clientId: 'cid',
      clientSecret: 'sec',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
      fetch: customFetch,
    });
    const profile = await oidc.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'nf',
    });
    asserts.assertStrictEquals(profile.id, 'u-fetch');
    asserts.assertStrictEquals(profile.email, 'ada@acme.example');
    asserts.assert(profile.emailVerified);
    asserts.assertStrictEquals(profile.name, 'Ada Lovelace');
    asserts.assertStrictEquals(profile.idTokenClaims?.sub, 'u-fetch');
    asserts.assertEquals(
      seen.map((s) => s.url),
      [
        'https://sso.acme.example/.well-known/openid-configuration',
        'https://sso.acme.example/token',
        'https://sso.acme.example/jwks',
        'https://sso.acme.example/userinfo',
      ],
    );
    // Default OIDC preserves client_secret_post for backward compatibility.
    asserts.assertStrictEquals(seen[1]!.auth, null);
    for (const req of seen) {
      asserts.assertStrictEquals(req.ua, 'tundralibs-pact');
    }

    // GitHub /user + /user/emails also route through config.fetch with User-Agent.
    const ghSeen: { url: string; ua: string | null }[] = [];
    const gh = new OAuthClient('gh-fetch', {
      kind: 'GITHUB',
      clientId: 'gh-cid',
      clientSecret: 'gh-sec',
      redirectUri: 'https://app.example.dev/cb',
      fetch: (input, init) => {
        const url = typeof input === 'string'
          ? input
          : input instanceof URL
          ? input.toString()
          : input.url;
        ghSeen.push({ url, ua: new Headers(init?.headers).get('user-agent') });
        if (url === 'https://github.com/login/oauth/access_token') {
          return Promise.resolve(Response.json({ access_token: 'gh-at' }));
        }
        if (url === 'https://api.github.com/user') {
          return Promise.resolve(Response.json({ id: 7, login: 'octo' }));
        }
        if (url === 'https://api.github.com/user/emails') {
          return Promise.resolve(
            Response.json([
              { email: 'ada@gh.example', primary: true, verified: true },
            ]),
          );
        }
        return Promise.resolve(new Response('not found', { status: 404 }));
      },
    });
    const ghProfile = await gh.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(ghProfile.email, 'ada@gh.example');
    asserts.assert(ghProfile.emailVerified);
    asserts.assertStrictEquals(ghSeen.length, 3);
    for (const req of ghSeen) {
      asserts.assertStrictEquals(req.ua, 'tundralibs-pact');
    }
  });

  it('merges per-request extraParams on authorizationUrl and oauthRedirect without overriding security params', async () => {
    const p = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      options: {
        oauth: {
          google: {
            kind: 'GOOGLE',
            clientId: 'cid',
            redirectUri: 'https://app.example.dev/cb',
            authParams: { prompt: 'consent', access_type: 'offline' },
          },
        },
      },
    });
    const r = await p.oauthRedirect('google', {
      login_hint: 'ada@acme.example',
      hd: 'acme.example',
      prompt: 'select_account',
      state: 'evil',
      nonce: 'evil',
      redirect_uri: 'https://evil.example/cb',
      code_challenge: 'evil',
    });
    const q = new URL(r.url).searchParams;
    asserts.assertStrictEquals(q.get('login_hint'), 'ada@acme.example');
    asserts.assertStrictEquals(q.get('hd'), 'acme.example');
    asserts.assertStrictEquals(q.get('prompt'), 'select_account');
    asserts.assertStrictEquals(q.get('access_type'), 'offline');
    asserts.assertStrictEquals(q.get('state'), r.state);
    asserts.assertNotStrictEquals(r.state, 'evil');
    asserts.assertStrictEquals(q.get('nonce'), r.nonce ?? null);
    asserts.assertStrictEquals(
      q.get('redirect_uri'),
      'https://app.example.dev/cb',
    );
    asserts.assertNotStrictEquals(q.get('code_challenge'), 'evil');
  });

  it('negotiates token_endpoint_auth_methods_supported under clientAuth AUTO and respects POST override', async () => {
    const run = async (
      methods: string[] | undefined,
      clientAuth?: 'AUTO' | 'POST' | 'BASIC',
    ) => {
      let seenAuth: string | null = null;
      let seenBody = '';
      const client = new OAuthClient('neg', {
        kind: 'OIDC',
        issuer: 'https://idp.example',
        clientId: 'cid',
        clientSecret: 'sec',
        redirectUri: 'https://app.example.dev/cb',
        ...(clientAuth !== undefined ? { clientAuth } : {}),
        fetch: async (input, init) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url.endsWith('/openid-configuration')) {
            return Response.json({
              authorization_endpoint: 'https://idp.example/auth',
              token_endpoint: 'https://idp.example/token',
              userinfo_endpoint: 'https://idp.example/userinfo',
              ...(methods !== undefined
                ? { token_endpoint_auth_methods_supported: methods }
                : {}),
            });
          }
          if (url.endsWith('/token')) {
            seenAuth = new Headers(init?.headers).get('authorization');
            seenBody = typeof init?.body === 'string'
              ? init.body
              : await new Response(init?.body).text();
            return Response.json({ access_token: 'at' });
          }
          return Response.json({ sub: 'u1' });
        },
      });
      await client.callback({ code: 'c', verifier: 'v' });
      return { seenAuth, seenBody };
    };

    // Default OIDC (no clientAuth) keeps client_secret_post even if discovery lists Basic.
    const defaultOidc = await run([
      'client_secret_basic',
      'client_secret_post',
    ]);
    asserts.assertStrictEquals(defaultOidc.seenAuth, null);
    asserts.assertStringIncludes(defaultOidc.seenBody, 'client_secret=sec');

    // Explicit clientAuth: 'AUTO' follows RFC 8414 §2 negotiation.
    const autoOmitted = await run(undefined, 'AUTO');
    asserts.assertStrictEquals(
      autoOmitted.seenAuth,
      `Basic ${btoa('cid:sec')}`,
    );
    asserts.assertFalse(autoOmitted.seenBody.includes('client_secret='));

    const postOnly = await run(['client_secret_post'], 'AUTO');
    asserts.assertStrictEquals(postOnly.seenAuth, null);
    asserts.assertStringIncludes(postOnly.seenBody, 'client_secret=sec');

    const both = await run(
      ['client_secret_post', 'client_secret_basic'],
      'AUTO',
    );
    asserts.assertStrictEquals(both.seenAuth, `Basic ${btoa('cid:sec')}`);
    asserts.assertFalse(both.seenBody.includes('client_secret='));

    const forcedPost = await run(['client_secret_basic'], 'POST');
    asserts.assertStrictEquals(forcedPost.seenAuth, null);
    asserts.assertStringIncludes(forcedPost.seenBody, 'client_secret=sec');
  });

  it('skips id_token claim fallback when a custom profile normalizer is configured', async () => {
    const { privateKey, jwks } = await ecKeyset('cp-1');
    const now = Math.floor(Date.now() / 1000);
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'u-custom',
        iss: 'https://accounts.google.com',
        aud: 'g-cid',
        email: 'ada@acme.example',
        email_verified: true,
        exp: now + 300,
      },
      privateKey,
      { kid: 'cp-1' },
    );
    const client = new OAuthClient('g-custom', {
      kind: 'GOOGLE',
      clientId: 'g-cid',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
      // Expects a nested object present ONLY on userinfo (would throw TypeError
      // on raw id_token claims) AND deliberately returns emailVerified: false.
      profile: (raw) => ({
        id: typeof raw.sub === 'string' ? raw.sub : undefined,
        email: 'ada@acme.example',
        emailVerified: false,
        name: (raw.nested as { display: string }).display,
      }),
      fetch: (input) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url === 'https://oauth2.googleapis.com/token') {
          return Promise.resolve(
            Response.json({ access_token: 'at', id_token: idToken }),
          );
        }
        if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
          return Promise.resolve(Response.json(jwks));
        }
        return Promise.resolve(
          Response.json({ sub: 'u-custom', nested: { display: 'Ada L.' } }),
        );
      },
    });
    const profile = await client.callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(profile.id, 'u-custom');
    asserts.assertStrictEquals(profile.name, 'Ada L.');
    asserts.assertStrictEquals(profile.email, 'ada@acme.example');
    asserts.assertFalse(profile.emailVerified);
    asserts.assertStrictEquals(profile.idTokenClaims?.email_verified, true);
  });

  it('enforces OIDC Core §5.3.4 sub match and never copies id_token emailVerified onto a different userinfo email', async () => {
    const { privateKey, jwks } = await ecKeyset('sub-1');
    const now = Math.floor(Date.now() / 1000);
    const idToken = await issueJWT(
      'ES256',
      {
        sub: 'u-real',
        iss: 'https://accounts.google.com',
        aud: 'g-cid',
        email: 'verified@acme.example',
        email_verified: true,
        hd: 'acme.example',
        exp: now + 300,
      },
      privateKey,
      { kid: 'sub-1' },
    );

    const makeGoogle = (
      userinfo: Record<string, unknown>,
      allowedDomains?: string[],
    ) =>
      new OAuthClient('g', {
        kind: 'GOOGLE',
        clientId: 'g-cid',
        redirectUri: 'https://app.example.dev/cb',
        idToken: 'REQUIRED',
        ...(allowedDomains !== undefined ? { allowedDomains } : {}),
        fetch: (input) => {
          const url = typeof input === 'string' ? input : input.toString();
          if (url === 'https://oauth2.googleapis.com/token') {
            return Promise.resolve(
              Response.json({ access_token: 'at', id_token: idToken }),
            );
          }
          if (url === 'https://www.googleapis.com/oauth2/v3/certs') {
            return Promise.resolve(Response.json(jwks));
          }
          return Promise.resolve(Response.json(userinfo));
        },
      });

    // Mismatched sub between id_token and userinfo fails closed.
    await expectCode(
      makeGoogle({ sub: 'u-other' }).callback({ code: 'c', verifier: 'v' }),
      'OAUTH_PROFILE_FAILED',
    );

    // Different email in userinfo without email_verified does not inherit id_token's email_verified.
    const diffEmail = await makeGoogle({
      sub: 'u-real',
      email: 'other@acme.example',
    }).callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(diffEmail.email, 'other@acme.example');
    asserts.assertFalse(diffEmail.emailVerified);
    asserts.assertStrictEquals(diffEmail.idTokenClaims?.hd, 'acme.example');

    // Google allowedDomains accepts hd from verified idTokenClaims when userinfo omits hd,
    // and rejects a mismatch between userinfo hd and id_token hd.
    const fromIdHd = await makeGoogle(
      { sub: 'u-real', email: 'verified@acme.example', email_verified: true },
      ['acme.example'],
    ).callback({ code: 'c', verifier: 'v' });
    asserts.assertStrictEquals(fromIdHd.id, 'u-real');

    await expectCode(
      makeGoogle(
        {
          sub: 'u-real',
          email: 'verified@acme.example',
          email_verified: true,
          hd: 'other.example',
        },
        ['acme.example'],
      ).callback({ code: 'c', verifier: 'v' }),
      'OAUTH_DOMAIN_NOT_ALLOWED',
    );
  });

  it('consults trustDiscoveryEndpoint for cross-host https endpoints but never allows plaintext http', async () => {
    const seenKinds: string[] = [];
    const ok = new OAuthClient('vanity', {
      kind: 'OIDC',
      issuer: 'https://sso.customer.example',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      trustDiscoveryEndpoint: (url, kind) => {
        seenKinds.push(`${kind}:${url.hostname}`);
        return url.hostname.endsWith('.okta.com');
      },
      fetch: () =>
        Promise.resolve(
          Response.json({
            authorization_endpoint: 'https://customer.okta.com/oauth2/auth',
            token_endpoint: 'https://customer.okta.com/oauth2/token',
            jwks_uri: 'https://customer.okta.com/oauth2/keys',
          }),
        ),
    });
    const redirect = await ok.authorizationUrl();
    asserts.assert(
      redirect.url.startsWith('https://customer.okta.com/oauth2/auth?'),
    );
    asserts.assertEquals(seenKinds, [
      'authorization:customer.okta.com',
      'token:customer.okta.com',
      'jwks:customer.okta.com',
    ]);

    // Plaintext http:// is rejected unconditionally without invoking the callback.
    let calledForHttp = false;
    const httpBad = new OAuthClient('http-bad', {
      kind: 'OIDC',
      issuer: 'https://sso.customer.example',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      trustDiscoveryEndpoint: () => {
        calledForHttp = true;
        return true;
      },
      fetch: () =>
        Promise.resolve(
          Response.json({
            authorization_endpoint: 'http://customer.okta.com/oauth2/auth',
            token_endpoint: 'https://customer.okta.com/oauth2/token',
          }),
        ),
    });
    await expectCode(httpBad.authorizationUrl(), 'OAUTH_EXCHANGE_FAILED');
    asserts.assertFalse(calledForHttp);

    // A throwing callback fails closed as OAUTH_EXCHANGE_FAILED.
    const throwsCb = new OAuthClient('throws-cb', {
      kind: 'OIDC',
      issuer: 'https://sso.customer.example',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
      trustDiscoveryEndpoint: () => {
        throw new Error('policy error');
      },
      fetch: () =>
        Promise.resolve(
          Response.json({
            authorization_endpoint: 'https://other.example/auth',
            token_endpoint: 'https://other.example/token',
          }),
        ),
    });
    await expectCode(throwsCb.authorizationUrl(), 'OAUTH_EXCHANGE_FAILED');
  });

  it('hardens missing id_token under REQUIRED, invalid idToken policy, empty expectedState, and dot path segments', async () => {
    asserts.assertThrows(
      () =>
        new OAuthClient('bad-policy', {
          kind: 'GOOGLE',
          clientId: 'cid',
          redirectUri: 'https://app.example.dev/cb',
          idToken: 'required' as unknown as 'REQUIRED',
        }),
      PactError,
    );

    asserts.assertThrows(
      () =>
        new OAuthClient('bad-ms', {
          kind: 'MICROSOFT',
          tenant: '..',
          clientId: 'cid',
          redirectUri: 'https://app.example.dev/cb',
        }),
      PactError,
    );
    asserts.assertThrows(
      () =>
        new OAuthClient('bad-okta', {
          kind: 'OKTA',
          domain: 'acme.okta.com',
          authServer: '..',
          clientId: 'cid',
          redirectUri: 'https://app.example.dev/cb',
        }),
      PactError,
    );
    asserts.assertThrows(
      () =>
        new OAuthClient('bad-kc', {
          kind: 'KEYCLOAK',
          baseUrl: 'https://sso.example.dev',
          realm: '.',
          clientId: 'cid',
          redirectUri: 'https://app.example.dev/cb',
        }),
      PactError,
    );

    const gh = new OAuthClient('gh-state', {
      kind: 'GITHUB',
      clientId: 'cid',
      redirectUri: 'https://app.example.dev/cb',
    });
    const stateErr = await asserts.assertRejects(
      () =>
        gh.callback({
          code: 'c',
          state: '',
          expectedState: '',
          verifier: 'v',
        }),
      PactError,
    );
    asserts.assertStrictEquals(stateErr.code, 'OAUTH_STATE_MISMATCH');

    const google = new OAuthClient('g-noid', {
      kind: 'GOOGLE',
      clientId: 'cid',
      clientSecret: 'sec',
      redirectUri: 'https://app.example.dev/cb',
      idToken: 'REQUIRED',
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ access_token: 'at' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        ),
    });
    const noIdErr = await asserts.assertRejects(
      () => google.callback({ code: 'c', verifier: 'v' }),
      PactError,
    );
    asserts.assertStrictEquals(noIdErr.code, 'OAUTH_IDTOKEN_INVALID');

    // Without REQUIRED, a nonce alone does not demand an id_token: the
    // login falls back to userinfo (custom scopes may omit `openid`).
    const googlePref = new OAuthClient('g-nonce', {
      kind: 'GOOGLE',
      clientId: 'cid',
      clientSecret: 'sec',
      redirectUri: 'https://app.example.dev/cb',
      fetch: (_input, init) =>
        Promise.resolve(
          new Response(
            JSON.stringify(
              init?.method === 'POST'
                ? { access_token: 'at' }
                : { sub: 'g-9', email: 'ada@gmail.test' },
            ),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          ),
        ),
    });
    const profile = await googlePref.callback({
      code: 'c',
      verifier: 'v',
      expectedNonce: 'n-123',
    });
    asserts.assertStrictEquals(profile.id, 'g-9');
  });
});
