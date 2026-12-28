/**
 * @fileoverview `pactAuth()` against a REAL `@tundralibs/pact` instance with
 * in-memory hooks: every carrier (Bearer header / custom prefix / cookie,
 * Basic, ApiKey header + two-header form), the optional-vs-required rule,
 * the "present but invalid is 401, never anonymous" rule, the typed guard
 * (401 with challenge / 403 / boot-time catalog check), the signed HMAC
 * exchange both ways, encrypted payloads both ways, transports, the
 * session handlers (`login` / `logout` / `refresh` / `me`).
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { signHMAC, verifyHMAC } from '@tundralibs/crypt';
import {
  Pact,
  type PactAuthContext,
  type PactStoredApiKey,
  type PactStoredSession,
  type PactStoredUser,
} from '@tundralibs/pact';
import { contentDigest } from '@tundralibs/pact/middleware';
import { Application } from '../Application.ts';
import { openapi } from '../endpoints/openapi.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import { SOCKETContext } from '../context/SOCKETContext.ts';
import { RapidError } from '../errors/mod.ts';
import { html, template } from '../ui/html.ts';
import { unmaskToken } from '../utils/csrfMask.ts';
import { csrf } from './csrf.ts';
import { pactAuth, type PactAuthOptions } from './pact.ts';

const PASSWORD = 'correct horse battery staple';

/** A real pact with in-memory persistence; one registered user. */
async function makePact(
  session?: {
    strategy: 'JWT';
    secret: string;
    refresh?: { ttl?: number; grace?: number };
  },
) {
  const users = new Map<string, PactStoredUser>();
  const byIdentifier = new Map<string, string>();
  const apiKeys = new Map<string, PactStoredApiKey>();
  const sessions = new Map<string, PactStoredSession>();
  const pact = Pact.create({
    name: 'rapid-adapter-test',
    bits: { READ: 1n, EDIT: 2n },
    modulePermissions: { Posts: ['READ', 'EDIT'], Admin: ['READ'] },
    ...(session !== undefined ? { options: { session } } : {}),
    hooks: {
      getUser: (q) => {
        if (q.by === 'ID') return users.get(q.id) ?? null;
        if (q.by === 'IDENTIFIER') {
          return users.get(byIdentifier.get(q.identifier) ?? '') ?? null;
        }
        return null;
      },
      createUser: (input) => {
        const id = `u-${users.size + 1}`;
        const user: PactStoredUser = {
          id,
          status: input.status,
          ...(input.passwordHash !== undefined
            ? { passwordHash: input.passwordHash }
            : {}),
          grants: input.grants,
        };
        users.set(id, user);
        byIdentifier.set(input.identifier, id);
        return user;
      },
      getApiKey: (id) => apiKeys.get(id) ?? null,
      saveApiKey: (key) => {
        apiKeys.set(key.id, key);
      },
      revokeApiKey: (id) => {
        apiKeys.delete(id);
      },
      saveSession: (s) => {
        sessions.set(s.id, s);
      },
      getSession: (id) => sessions.get(id) ?? null,
      deleteSession: (id) => {
        sessions.delete(id);
      },
      deleteSessions: (userId) => {
        for (const [k, s] of sessions) {
          if (s.userId === userId) sessions.delete(k);
        }
      },
    },
  });
  await pact.register({
    identifier: 'ada',
    password: PASSWORD,
    grants: { Posts: 3n, Admin: 1n },
  });
  return pact;
}

type TestPact = Awaited<ReturnType<typeof makePact>>;

/** An app with the pact binding bound and guarded + echoing routes. */
async function makeApp(pact: TestPact, options: PactAuthOptions = {}) {
  const { binding, authorize } = pactAuth(pact, options);
  const app = await Application.initialize({
    name: 'pact-adapter',
    server: { port: 0, hostname: '127.0.0.1' },
    logger: { handlers: [] },
  });
  app.auth(binding);
  app.get('/whoami', (ctx) => {
    const auth = ctx.auth as PactAuthContext | undefined;
    return {
      content: auth === undefined
        ? { anonymous: true }
        : { id: auth.principal.id, kind: auth.principal.kind, via: auth.via },
    };
  });
  app.get(
    '/read',
    authorize('Posts', 'READ'),
    () => ({ content: { ok: true } }),
  );
  app.get(
    '/edit',
    authorize('Posts', 'EDIT'),
    () => ({ content: { ok: true } }),
  );
  app.post('/echo', async (ctx) => ({
    status: 201,
    content: { got: await ctx.payload },
  }));
  return { app, authorize };
}

const get = (
  app: Application,
  path: string,
  headers: Record<string, string> = {},
) => app.fetch(new Request(`http://app${path}`, { headers }));

describe('rapid.middlewares.pact binding (app.auth)', () => {
  it('identifies once per request and judges access strings by grant: anonymous 401, lacking grant 403, unknown clause denied, signed-in any identity', async () => {
    const pact = await makePact();
    await pact.register({
      identifier: 'bob',
      password: PASSWORD,
      grants: { Posts: 1n }, // READ only
    });
    const { binding } = pactAuth(pact);
    const app = await Application.initialize({
      name: 'pact-binding',
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'r' }));
    app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'e' }));
    app.get('/either', { access: 'Posts:EDIT|Admin:READ' }, () => ({
      content: 'x',
    }));
    app.get('/me', { access: 'signed-in' }, (ctx) => ({
      content: (ctx.auth as PactAuthContext).principal.id,
    }));
    app.get('/typo', { access: 'Posts:DELETE|Nope:READ' }, () => ({
      content: 'never',
    }));
    const bearer = async (identifier: string) => ({
      authorization: `Bearer ${
        (await pact.login({ identifier, password: PASSWORD })).session.token
      }`,
    });
    const ada = await bearer('ada');
    const bob = await bearer('bob');

    asserts.assertEquals((await get(app, '/read')).status, 401);
    asserts.assertEquals((await get(app, '/read', bob)).status, 200);
    asserts.assertEquals((await get(app, '/edit', bob)).status, 403);
    asserts.assertEquals((await get(app, '/edit', ada)).status, 200);
    asserts.assertEquals((await get(app, '/either', ada)).status, 200);
    asserts.assertEquals((await get(app, '/either', bob)).status, 403);
    asserts.assertEquals(await (await get(app, '/me', ada)).text(), 'u-1');
    asserts.assertEquals((await get(app, '/me')).status, 401);
    // A clause this instance does not know is never granted, even to ada.
    asserts.assertEquals((await get(app, '/typo', ada)).status, 403);
    // A presented credential that fails is a refusal — 401, never anonymous.
    asserts.assertEquals(
      (await get(app, '/read', { authorization: 'Bearer nope' })).status,
      401,
    );
  });
});

describe('rapid.middlewares.pact binding — the challenge on a guarded action', () => {
  const ALL = 'Bearer, Basic, ApiKey';
  const challengeOf = (res: Response) => res.headers.get('www-authenticate');

  it('a caller without a credential gets the challenge of the surface asked; a 403, a public action and challenge: false send none', async () => {
    const pact = await makePact();
    await pact.register({
      identifier: 'bob',
      password: PASSWORD,
      grants: { Posts: 1n }, // READ only
    });
    const guarded = async (options: PactAuthOptions) => {
      const app = await Application.initialize({
        name: 'pact-challenge',
        server: { api: { prefix: '/api' } },
        logger: { handlers: [] },
      });
      app.auth(pactAuth(pact, options).binding);
      app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'e' }));
      app.get('/open', () => ({ content: 'o' }));
      return app;
    };
    const app = await guarded({
      surfaces: { api: { schemes: ['BEARER', 'APIKEY'] } },
    });
    const anonymous = await get(app, '/edit');
    asserts.assertEquals(anonymous.status, 401);
    asserts.assertEquals(challengeOf(anonymous), ALL);
    asserts.assertEquals((await anonymous.json()).details, {
      access: 'Posts:EDIT',
    });
    asserts.assertEquals(
      challengeOf(await get(app, '/api/edit')),
      'Bearer, ApiKey',
    );
    asserts.assertEquals(challengeOf(await get(app, '/open')), null);
    const { session } = await pact.login({
      identifier: 'bob',
      password: PASSWORD,
    });
    const forbidden = await get(app, '/edit', {
      authorization: `Bearer ${session.token}`,
    });
    asserts.assertEquals(forbidden.status, 403);
    asserts.assertEquals(challengeOf(forbidden), null);

    const quiet = await get(await guarded({ challenge: false }), '/edit');
    asserts.assertEquals(quiet.status, 401);
    asserts.assertEquals(challengeOf(quiet), null);
  });

  it('a page and a fragment send none, so no browser opens its password box; the same route as JSON does', async () => {
    const pact = await makePact();
    const app = await Application.initialize({
      name: 'pact-challenge-pages',
      server: { api: { prefix: '/api' } },
      ui: { prefer: 'html' },
      logger: { handlers: [] },
    });
    app.auth(pactAuth(pact).binding);
    const page = template<{ name: string }>((d) => html`<p>${d.name}</p>`);
    const reply = () => ({ content: { name: 'ada' } });
    app.get('/page', { access: 'signed-in', template: page }, reply);
    app.get(
      '/data',
      {
        access: 'signed-in',
        template: { render: page, prefer: 'json' },
      },
      reply,
    );
    app.get('/home', {
      template: page,
      compose: { tile: '/data' },
    }, reply);
    const challenges = async (
      path: string,
      headers: Record<string, string> = {},
    ) => {
      const res = await get(app, path, headers);
      return [res.status, challengeOf(res)];
    };
    asserts.assertEquals(await challenges('/page'), [401, null]);
    asserts.assertEquals(await challenges('/data', { 'rapid-swap': '1' }), [
      401,
      null,
    ]);
    asserts.assertEquals(await challenges('/data'), [401, ALL]);
    asserts.assertEquals(await challenges('/api/page'), [401, ALL]);
    // A refused part is a tile of a page that answers 200.
    asserts.assertEquals(await challenges('/home'), [200, null]);
  });

  it('a wrapped binding redirects pages and keeps the challenge for the rest', async () => {
    const { binding } = pactAuth(await makePact());
    const app = await Application.initialize({
      name: 'pact-challenge-wrapped',
      ui: { prefer: 'html' },
      logger: { handlers: [] },
    });
    app.auth({
      ...binding,
      authorize: (ctx, access) =>
        access === 'verified' ? false : binding.authorize(ctx, access),
      onDenied: async (ctx, access) => {
        if (access === 'verified') return { redirect: '/verify' };
        await binding.onDenied?.(ctx, access);
        if (ctx.auth === undefined) return { redirect: '/login' };
      },
    });
    const page = template<{ name: string }>((d) => html`<p>${d.name}</p>`);
    const reply = () => ({ content: { name: 'ada' } });
    app.get('/page', { access: 'signed-in', template: page }, reply);
    app.get('/data', { access: 'signed-in' }, reply);
    app.get('/edit', { access: 'verified', template: page }, reply);
    const outcome = async (path: string) => {
      const res = await get(app, path);
      return [res.status, res.headers.get('location'), challengeOf(res)];
    };
    asserts.assertEquals(await outcome('/page'), [302, '/login', null]);
    asserts.assertEquals(await outcome('/data'), [401, null, ALL]);
    asserts.assertEquals(await outcome('/edit'), [302, '/verify', null]);
  });

  it('the openapi filter asks without refusing, so the document sends none', async () => {
    const pact = await makePact();
    const app = await Application.initialize({
      name: 'pact-challenge-openapi',
      logger: { handlers: [] },
    });
    app.auth(pactAuth(pact).binding);
    app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'e' }));
    app.get('/openapi.json', openapi({ expose: 'ALL', filter: 'access' }));
    const res = await get(app, '/openapi.json');
    asserts.assertEquals([res.status, challengeOf(res)], [200, null]);
    asserts.assertEquals((await res.json()).paths['/edit'], undefined);
  });
});

describe('rapid.middlewares.pact binding — tenant and surfaces', () => {
  it('a tenant resolver scopes access strings and authorize() to <tenant>::<Module>, global grants still counting', async () => {
    const pact = await makePact();
    await pact.register({
      identifier: 'tina',
      password: PASSWORD,
      grants: { 'acme::Posts': 2n }, // EDIT in acme only
    });
    const { binding, authorize } = pactAuth(pact, {
      tenant: (ctx) => ctx.type === 'HTTP' ? ctx.params['org'] ?? null : null,
    });
    const app = await Application.initialize({
      name: 'pact-tenant',
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.get('/:org:/edit', { access: 'Posts:EDIT' }, () => ({ content: 'e' }));
    app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'e' }));
    app.get(
      '/:org:/guarded',
      authorize('Posts', 'EDIT'),
      () => ({ content: 'g' }),
    );
    const bearer = async (identifier: string) => ({
      authorization: `Bearer ${
        (await pact.login({ identifier, password: PASSWORD })).session.token
      }`,
    });
    const tina = await bearer('tina');
    const ada = await bearer('ada'); // global Posts: READ + EDIT

    asserts.assertEquals((await get(app, '/acme/edit', tina)).status, 200);
    asserts.assertEquals((await get(app, '/other/edit', tina)).status, 403);
    asserts.assertEquals((await get(app, '/edit', tina)).status, 403);
    asserts.assertEquals((await get(app, '/other/edit', ada)).status, 200);
    asserts.assertEquals((await get(app, '/acme/guarded', tina)).status, 200);
    asserts.assertEquals((await get(app, '/other/guarded', tina)).status, 403);
    asserts.assertEquals((await get(app, '/acme/guarded')).status, 401);
  });

  it('surfaces narrow the schemes and the session cookie per surface', async () => {
    const pact = await makePact();
    const { key, secret } = await pact.issueApiKey({ grants: { Posts: 1n } });
    const { binding } = pactAuth(pact, {
      bearer: { cookie: 'sid' },
      surfaces: { api: { cookie: false, schemes: ['BEARER', 'APIKEY'] } },
    });
    const app = await Application.initialize({
      name: 'pact-surfaces',
      server: { api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'r' }));
    const { session } = await pact.login({
      identifier: 'ada',
      password: PASSWORD,
    });
    const cookie = { cookie: `sid=${session.token}` };
    asserts.assertEquals((await get(app, '/read', cookie)).status, 200);
    asserts.assertEquals((await get(app, '/api/read', cookie)).status, 401);
    asserts.assertEquals(
      (await get(app, '/api/read', {
        authorization: `Bearer ${session.token}`,
      })).status,
      200,
    );
    asserts.assertEquals(
      (await get(app, '/api/read', {
        authorization: `ApiKey ${key}:${secret}`,
      })).status,
      200,
    );
    // BASIC is accepted on the ui surface only.
    const basic = {
      authorization: `Basic ${btoa(`ada:${PASSWORD}`)}`,
    };
    asserts.assertEquals((await get(app, '/read', basic)).status, 200);
    asserts.assertEquals((await get(app, '/api/read', basic)).status, 401);
  });

  it('refuses a surfaces option naming an unknown surface, a scheme the top level lacks, or a cookie there is none of', async () => {
    const pact = await makePact();
    for (
      const surfaces of [
        { admin: {} },
        { api: { schemes: ['HMAC'] } },
        { ui: { cookie: true } },
      ]
    ) {
      const error = asserts.assertThrows(
        () => pactAuth(pact, { surfaces: surfaces as never }),
        RapidError,
      );
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
    }
  });
});

const TEXT = new TextDecoder();

/** Headers for a request signed over pact's default template. */
async function signed(
  secret: string,
  key: string,
  method: string,
  target: string,
  body: string | null,
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const timestamp = extra['x-timestamp'] ??
    String(Math.floor(Date.now() / 1000));
  const payload = `${method}\n${target}\n${timestamp}\n${await contentDigest(
    body,
  )}`;
  return {
    'x-key-id': key,
    'x-signature': await signHMAC(payload, secret),
    'x-timestamp': timestamp,
    ...extra,
  };
}

describe('rapid.middlewares.pactAuth()', () => {
  it('Bearer session token → ctx.auth is the PactAuthContext; a bad token is 401 with a challenge, never anonymous', async () => {
    const pact = await makePact();
    const { app } = await makeApp(pact);
    const { session } = await pact.login({
      identifier: 'ada',
      password: PASSWORD,
    });
    const ok = await get(app, '/whoami', {
      authorization: `Bearer ${session.token}`,
    });
    asserts.assertEquals(await ok.json(), {
      id: 'u-1',
      kind: 'USER',
      via: 'SESSION',
    });
    const bad = await get(app, '/whoami', { authorization: 'Bearer nope' });
    asserts.assertEquals(bad.status, 401);
    asserts.assertEquals(
      bad.headers.get('www-authenticate'),
      'Bearer, Basic, ApiKey',
    );
    const body = await bad.json();
    asserts.assertEquals(body.code, 'RAPID_UNAUTHENTICATED');
    asserts.assertEquals(body.message, 'invalid credential'); // no pact code on the wire
    await app.stop();
  });

  it('no credential: anonymous by default, 401 with optional: false', async () => {
    const pact = await makePact();
    const { app } = await makeApp(pact);
    const anon = await get(app, '/whoami');
    asserts.assertEquals(await anon.json(), { anonymous: true });
    await app.stop();
    const { app: strict } = await makeApp(pact, {
      optional: false,
      realm: 'api',
    });
    const r = await get(strict, '/whoami');
    asserts.assertEquals(r.status, 401);
    asserts.assertEquals(
      r.headers.get('www-authenticate'),
      'Bearer realm="api", Basic realm="api", ApiKey realm="api"',
    );
    asserts.assertEquals((await r.json()).details, {
      schemes: ['BEARER', 'BASIC', 'APIKEY'],
    });
    await strict.stop();
  });

  it('authorize: 401 + challenge when anonymous, 403 when the grant is missing, 200 when held', async () => {
    const pact = await makePact();
    const { app } = await makeApp(pact);
    const anon = await get(app, '/read');
    asserts.assertEquals(anon.status, 401);
    asserts.assertEquals(
      anon.headers.get('www-authenticate'),
      'Bearer, Basic, ApiKey',
    );
    await anon.body?.cancel();
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const headers = { authorization: `ApiKey ${key}:${secret}` };
    const read = await get(app, '/read', headers);
    asserts.assertEquals(await read.json(), { ok: true });
    const edit = await get(app, '/edit', headers);
    asserts.assertEquals(edit.status, 403);
    asserts.assertEquals((await edit.json()).details, {
      module: 'Posts',
      permission: 'EDIT',
    });
    await app.stop();
  });

  it('authorize() checks the catalog at the CALL site, and a bad option is RAPID_CONFIG at build', async () => {
    const pact = await makePact();
    const { authorize } = pactAuth(pact);
    asserts.assertThrows(
      () => authorize('Nope' as never, 'READ'),
      RapidError,
      "'Nope' is not a module",
    );
    asserts.assertThrows(
      () => authorize('Admin', 'EDIT'),
      RapidError,
      "'EDIT' is not a permission of module 'Admin'",
    );
    asserts.assertThrows(
      () => pactAuth(pact, { hmac: { template: '${@path}' } }),
      RapidError,
      'hmac.template',
    );
  });

  it('Basic, the two-header API-key carrier, a custom Bearer prefix, and the bearer cookie all resolve', async () => {
    const pact = await makePact();
    const { session } = await pact.login({
      identifier: 'ada',
      password: PASSWORD,
    });
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const { app } = await makeApp(pact, {
      apiKey: { keyHeader: 'x-api-key', secretHeader: 'x-api-secret' },
      bearer: { prefix: 'Token', cookie: 'sid' },
    });
    const basic = await get(app, '/whoami', {
      authorization: `Basic ${btoa(`ada:${PASSWORD}`)}`,
    });
    asserts.assertEquals((await basic.json()).via, 'BASIC');
    const split = await get(app, '/whoami', {
      'x-api-key': key,
      'x-api-secret': secret,
    });
    asserts.assertEquals(await split.json(), {
      id: key,
      kind: 'APIKEY',
      via: 'APIKEY',
    });
    const custom = await get(app, '/whoami', {
      authorization: `Token ${session.token}`,
    });
    asserts.assertEquals((await custom.json()).via, 'SESSION');
    // A custom prefix replaces `Bearer`: the standard word is now absent → anonymous.
    const standard = await get(app, '/whoami', {
      authorization: `Bearer ${session.token}`,
    });
    asserts.assertEquals(await standard.json(), { anonymous: true });
    const cookie = await get(app, '/whoami', {
      cookie: `sid=${session.token}`,
    });
    asserts.assertEquals((await cookie.json()).via, 'SESSION');
    // A STALE cookie is the one credential treated as anonymous — and it is
    // cleared, so a logged-out browser can reach /login again.
    const badCookie = await get(app, '/whoami', { cookie: 'sid=nope' });
    asserts.assertEquals(await badCookie.json(), { anonymous: true });
    asserts.assertMatch(
      badCookie.headers.get('set-cookie') ?? '',
      /sid=;.*(Max-Age=0|Expires=)/,
    );
    await app.stop();
  });

  it('HMAC: a replayed signed nonce is a 401 that names the reason', async () => {
    const pact = await makePact();
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const { app } = await makeApp(pact, {
      hmac: {
        template:
          '${@method}\n${@path}${@query}\n${x-timestamp}\n${x-nonce}\n${content-digest}',
      },
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const payload = `GET\n/whoami\n${timestamp}\nn-1\n${await contentDigest(
      null,
    )}`;
    const headers = {
      'x-key-id': key,
      'x-signature': await signHMAC(payload, secret),
      'x-timestamp': timestamp,
      'x-nonce': 'n-1',
    };
    asserts.assertEquals((await get(app, '/whoami', headers)).status, 200);
    const replay = await get(app, '/whoami', headers);
    asserts.assertEquals(replay.status, 401);
    asserts.assertEquals((await replay.json()).details, {
      reason: 'NONCE_REUSED',
    });
  });

  it('HMAC: verifies the default template over the raw body, rejects a stale timestamp, and signs the JSON response', async () => {
    const pact = await makePact();
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const { app } = await makeApp(pact, { hmac: { maxSkew: 60 } });
    const body = '{"n":1}';
    const ok = await app.fetch(
      new Request('http://app/echo?x=1', {
        method: 'POST',
        headers: {
          ...await signed(secret, key, 'POST', '/echo?x=1', body),
          'content-type': 'application/json',
        },
        body,
      }),
    );
    asserts.assertEquals(ok.status, 201);
    const text = await ok.text();
    asserts.assertEquals(JSON.parse(text), { got: { n: 1 } });
    asserts.assertEquals(ok.headers.get('content-type'), 'application/json');
    const ts = ok.headers.get('x-timestamp')!;
    asserts.assert(
      await verifyHMAC(
        `201\n${ts}\n${await contentDigest(text)}`,
        ok.headers.get('x-signature')!,
        secret,
      ),
      'the response signature covers the bytes sent',
    );
    // Signed for another target, or with a body the digest does not match.
    const other = await get(
      app,
      '/read',
      await signed(secret, key, 'GET', '/whoami', null),
    );
    asserts.assertEquals(other.status, 401);
    asserts.assertEquals(
      other.headers.get('www-authenticate'),
      'Bearer, Basic, ApiKey, HMAC',
    );
    asserts.assertStrictEquals(other.headers.get('x-signature'), null);
    await other.body?.cancel();
    const stale = await get(
      app,
      '/whoami',
      await signed(secret, key, 'GET', '/whoami', null, {
        'x-timestamp': '1700000000',
      }),
    );
    asserts.assertEquals(stale.status, 401);
    asserts.assertEquals((await stale.json()).details, {
      reason: 'STALE_TIMESTAMP',
    });
    // A plain API-key caller is not signed back.
    const plain = await get(app, '/whoami', {
      authorization: `ApiKey ${key}:${secret}`,
    });
    asserts.assertStrictEquals(plain.headers.get('x-signature'), null);
    await plain.body?.cancel();
    await app.stop();
  });

  it('encryption: a JWE body reaches the handler decrypted through ctx.payload and the reply comes back as a JWE', async () => {
    const pact = await makePact();
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const { app } = await makeApp(pact, { encryption: {} });
    const jwe = await pact.encryptFor(key, '{"card":"4111"}');
    const ok = await app.fetch(
      new Request('http://app/echo', {
        method: 'POST',
        headers: {
          authorization: `ApiKey ${key}:${secret}`,
          'content-type': 'application/jose',
        },
        body: jwe,
      }),
    );
    asserts.assertEquals(ok.status, 201);
    asserts.assertEquals(ok.headers.get('content-type'), 'application/jose');
    const plaintext = TEXT.decode(await pact.decryptFor(key, await ok.text()));
    asserts.assertEquals(JSON.parse(plaintext), { got: { card: '4111' } });
    // A plaintext caller gets a plaintext reply; a broken JWE is a 400.
    const plain = await get(app, '/whoami', {
      authorization: `ApiKey ${key}:${secret}`,
    });
    asserts.assertEquals(plain.headers.get('content-type'), 'application/json');
    await plain.body?.cancel();
    const broken = await app.fetch(
      new Request('http://app/echo', {
        method: 'POST',
        headers: {
          authorization: `ApiKey ${key}:${secret}`,
          'content-type': 'application/jose',
        },
        body: 'not.a.jwe',
      }),
    );
    asserts.assertEquals(broken.status, 400);
    asserts.assertEquals((await broken.json()).details, {
      reason: 'ENCRYPTION_INVALID',
    });
    await app.stop();
    void secret;
  });

  it('a socket upgrade without credentials is anonymous, and a guard on it fails CLOSED', async () => {
    const pact = await makePact();
    const { binding, authorize } = pactAuth(pact);
    const make = async (name: string) => {
      const app = await Application.initialize({
        name,
        server: { port: 0 },
        logger: { handlers: [] },
      });
      app.auth(binding);
      return app;
    };
    const open = await make('pact-socket-open');
    open.socket('j', () => ({ content: 'ran' }));
    asserts.assertEquals(await withSocket(open, (call) => call('j')), {
      ok: true,
      content: 'ran',
    });
    const guarded = await make('pact-socket-guarded');
    let ran = false;
    guarded.use(authorize('Admin', 'READ'));
    guarded.socket('j', () => {
      ran = true;
      return { content: 'ran' };
    });
    asserts.assertEquals(await withSocket(guarded, (call) => call('j')), {
      ok: false,
      code: 'RAPID_UNAUTHENTICATED',
    });
    asserts.assertEquals(ran, false);
  });

  it('login() / me() / logout(): one cookie name, one 401 for every failure, a minimal principal, idempotent logout', async () => {
    const pact = await makePact();
    const { binding, login, logout, me } = pactAuth(pact, {
      bearer: { cookie: 'session' },
      session: { cookie: { secure: false } },
    });
    const app = await Application.initialize({
      name: 'pact-session',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.post('/login', login());
    app.post('/logout', logout());
    app.get('/me', me());
    app.get('/anon', (ctx) => ({
      content: { anonymous: ctx.auth === undefined },
    }));
    const post = (path: string, body?: unknown, cookie?: string) =>
      app.fetch(
        new Request(`http://app${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(cookie !== undefined ? { cookie } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const malformed = await post('/login', { user: 'ada' });
    asserts.assertEquals(malformed.status, 400);
    await malformed.body?.cancel();
    for (
      const creds of [{ identifier: 'ada', password: 'nope' }, {
        identifier: 'nobody',
        password: 'nope',
      }]
    ) {
      const res = await post('/login', creds);
      asserts.assertEquals(res.status, 401);
      const body = await res.json();
      asserts.assertEquals(body.code, 'RAPID_UNAUTHENTICATED');
      asserts.assertEquals(body.message, 'invalid credentials'); // no account oracle
    }
    const ok = await post('/login', { identifier: 'ada', password: PASSWORD });
    asserts.assertEquals(ok.status, 200);
    const body = await ok.json();
    asserts.assertEquals(body.principal, { id: 'u-1' });
    asserts.assertEquals(typeof body.token, 'string');
    asserts.assert(body.expiresAt.endsWith('Z'));
    asserts.assertEquals(body.refreshToken, undefined); // OPAQUE strategy
    const setCookie = ok.headers.get('set-cookie') ?? '';
    asserts.assertStringIncludes(setCookie, `session=${body.token}`);
    asserts.assertStringIncludes(setCookie, 'HttpOnly');
    asserts.assertStringIncludes(setCookie, 'SameSite=Lax');
    asserts.assertMatch(setCookie, /Max-Age=\d+/);

    const anon = await app.fetch(new Request('http://app/me'));
    asserts.assertEquals(anon.status, 401);
    await anon.body?.cancel();
    const who = await get(app, '/me', { cookie: `session=${body.token}` });
    asserts.assertEquals(await who.json(), {
      principal: { id: 'u-1' },
      via: 'SESSION',
    });

    const out = await post('/logout', undefined, `session=${body.token}`);
    asserts.assertEquals(out.status, 204);
    asserts.assertMatch(
      out.headers.get('set-cookie') ?? '',
      /session=;.*(Max-Age=0|Expires=)/,
    );
    const after = await get(app, '/me', { cookie: `session=${body.token}` });
    asserts.assertEquals(after.status, 401); // the session is gone
    await after.body?.cancel();
    const again = await post('/logout', undefined, `session=${body.token}`);
    asserts.assertEquals(again.status, 204); // idempotent
    await again.body?.cancel();
    // A STALE cookie is cleared and the request continues anonymous — the
    // browser keeps sending it, and a 401 would lock the user out of /login.
    const stale = await get(app, '/anon', { cookie: `session=${body.token}` });
    asserts.assertEquals(await stale.json(), { anonymous: true });
    asserts.assertMatch(
      stale.headers.get('set-cookie') ?? '',
      /session=;.*(Max-Age=0|Expires=)/,
    );
    const relogin = await post(
      '/login',
      { identifier: 'ada', password: PASSWORD },
      `session=${body.token}`,
    );
    asserts.assertEquals(relogin.status, 200);
    await relogin.body?.cancel();
    await app.stop();
  });

  it('refresh(): rotates a JWT session from the body or the refresh cookie; a reused token is 401; OPAQUE is RAPID_CONFIG', async () => {
    // grace: 0 — pact honours a reused refresh token inside the grace window
    // by design; the test wants the reuse verdict immediately.
    const jwt = await makePact({
      strategy: 'JWT',
      secret: 'a'.repeat(40),
      refresh: { grace: 0 },
    });
    const { login, refresh } = pactAuth(jwt, {
      bearer: { cookie: 'session' },
      session: { cookie: { secure: false }, refreshCookie: 'refresh' },
    });
    const app = await Application.initialize({
      name: 'pact-refresh',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.post('/login', login());
    app.post('/refresh', refresh());
    const post = (
      path: string,
      headers: Record<string, string> = {},
      body?: unknown,
    ) =>
      app.fetch(
        new Request(`http://app${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
    const ok = await post('/login', {}, {
      identifier: 'ada',
      password: PASSWORD,
    });
    const first = await ok.json();
    asserts.assertEquals(first.refreshToken, undefined); // rides the cookie instead
    const cookies = ok.headers.get('set-cookie') ?? '';
    asserts.assertStringIncludes(cookies, 'refresh=');
    const refreshToken = /refresh=([^;]+)/.exec(cookies)![1]!;

    const rotated = await post('/refresh', {
      cookie: `refresh=${refreshToken}`,
    });
    asserts.assertEquals(rotated.status, 200);
    const second = await rotated.json();
    // Rotation is proven by the OLD refresh token being refused below — two
    // JWTs minted in the same second for the same session are byte-identical.
    asserts.assertEquals(typeof second.token, 'string');
    asserts.assertStringIncludes(
      rotated.headers.get('set-cookie') ?? '',
      'refresh=',
    );
    // Leave pact's concurrent-refresh window (`grace: 0` still spans the
    // rotation's own millisecond) before presenting the old token again.
    await new Promise((r) => setTimeout(r, 10));
    const reused = await post('/refresh', {
      cookie: `refresh=${refreshToken}`,
    });
    asserts.assertEquals(reused.status, 401);
    await reused.body?.cancel();
    const missing = await post('/refresh');
    asserts.assertEquals(missing.status, 400);
    await missing.body?.cancel();
    await app.stop();

    // Body form, and the OPAQUE strategy has no refresh at all.
    const opaque = await makePact();
    const bodyForm = pactAuth(opaque, {});
    const app2 = await Application.initialize({
      name: 'pact-refresh-opaque',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app2.post('/refresh', bodyForm.refresh());
    const res = await app2.fetch(
      new Request('http://app/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: 'x' }),
      }),
    );
    asserts.assertEquals(res.status, 500);
    asserts.assertEquals((await res.json()).code, 'RAPID_CONFIG');
    await app2.stop();
  });
});

describe('rapid.middlewares.pactAuth() — login in the API document', () => {
  it('declares the two body fields login() reads, under their configured names', async () => {
    const { login } = pactAuth(await makePact(), {
      session: { fields: { identifier: 'username' } },
    });
    const app = await Application.initialize({
      name: 'pact-docs',
      logger: { handlers: [] },
    });
    app.post('/login', login());
    app.get('/openapi.json', openapi({ expose: 'ALL' }));
    const doc = await (await get(app, '/openapi.json')).json();
    asserts.assertEquals(doc.paths['/login'].post.requestBody, {
      required: true,
      content: {
        'application/json': {
          schema: {
            type: 'object',
            properties: {
              username: { type: 'string' },
              password: { type: 'string' },
            },
            required: ['username', 'password'],
          },
        },
      },
    });
    await app.stop();
  });
});

describe('rapid.middlewares.pactAuth() — carriers', () => {
  it('a bearer cookie never shadows a header credential: a valid API key wins over a stale OR live cookie', async () => {
    const pact = await makePact();
    const { session } = await pact.login({
      identifier: 'ada',
      password: PASSWORD,
    });
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n },
    });
    const { app } = await makeApp(pact, {
      apiKey: { keyHeader: 'x-api-key', secretHeader: 'x-api-secret' },
      bearer: { cookie: 'sid' },
    });
    try {
      const stale = await get(app, '/whoami', {
        'x-api-key': key,
        'x-api-secret': secret,
        cookie: 'sid=expired',
      });
      asserts.assertEquals(await stale.json(), {
        id: key,
        kind: 'APIKEY',
        via: 'APIKEY',
      });
      const live = await get(app, '/whoami', {
        'x-api-key': key,
        'x-api-secret': secret,
        cookie: `sid=${session.token}`,
      });
      asserts.assertEquals((await live.json()).via, 'APIKEY');
      // A WRONG api key is still a 401 — the cookie does not rescue it.
      const wrong = await get(app, '/whoami', {
        'x-api-key': key,
        'x-api-secret': 'nope',
        cookie: `sid=${session.token}`,
      });
      asserts.assertEquals(wrong.status, 401);
      await wrong.body?.cancel();
    } finally {
      await app.stop();
    }
  });

  it('refresh(): a dead refresh cookie is cleared on the 401 and its lifetime follows session.refreshMaxAge', async () => {
    const jwt = await makePact({ strategy: 'JWT', secret: 'a'.repeat(40) });
    const { login, refresh } = pactAuth(jwt, {
      bearer: { cookie: 'session' },
      session: {
        cookie: { secure: false },
        refreshCookie: 'refresh',
        refreshMaxAge: 3600,
      },
    });
    const app = await Application.initialize({
      name: 'pact-refresh-cookie',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.post('/login', login());
    app.post('/refresh', refresh());
    try {
      const ok = await app.fetch(
        new Request('http://app/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ identifier: 'ada', password: PASSWORD }),
        }),
      );
      const refreshCookie = ok.headers.getSetCookie().find((c) =>
        c.startsWith('refresh=')
      ) ?? '';
      asserts.assertMatch(refreshCookie, /Max-Age=3600/);
      await ok.body?.cancel();
      const dead = await app.fetch(
        new Request('http://app/refresh', {
          method: 'POST',
          headers: { cookie: 'refresh=not-a-token' },
        }),
      );
      asserts.assertEquals(dead.status, 401);
      asserts.assertMatch(
        dead.headers.getSetCookie().find((c) => c.startsWith('refresh=')) ??
          '',
        /refresh=;.*(Max-Age=0|Expires=)/,
      );
      await dead.body?.cancel();
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.middlewares.pactAuth() — clearing the cookies', () => {
  it('every clear carries the Secure its cookie is set with', async () => {
    const jwt = await makePact({ strategy: 'JWT', secret: 'a'.repeat(40) });
    const { binding, logout, refresh } = pactAuth(jwt, {
      bearer: { cookie: 'session' },
      session: { refreshCookie: 'refresh' },
    });
    const app = await Application.initialize({
      name: 'pact-clear-secure',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.get('/anon', () => ({ content: {} }));
    app.post('/logout', logout());
    app.post('/refresh', refresh());
    const clears = async (method: string, path: string, cookie: string) => {
      const res = await app.fetch(
        new Request(`http://app${path}`, { method, headers: { cookie } }),
      );
      await res.body?.cancel();
      const lines = res.headers.getSetCookie().filter((c) =>
        /^[^=]+=;/.test(c)
      );
      for (const line of lines) asserts.assertMatch(line, /; Secure/, path);
      return lines.map((c) => c.split('=')[0]);
    };
    try {
      asserts.assertEquals(await clears('GET', '/anon', 'session=stale'), [
        'session',
      ]);
      asserts.assertEquals(await clears('POST', '/logout', ''), [
        'session',
        'refresh',
      ]);
      asserts.assertEquals(
        await clears('POST', '/refresh', 'refresh=not-a-token'),
        ['refresh'],
      );
    } finally {
      await app.stop();
    }
  });

  it('a __Host- / __Secure- cookie name that cannot be Secure is RAPID_CONFIG at build', async () => {
    const pact = await makePact();
    for (
      const session of [
        { cookie: { secure: false } },
        { cookie: { path: '/app' } },
      ]
    ) {
      const error = asserts.assertThrows(
        () => pactAuth(pact, { bearer: { cookie: '__Host-session' }, session }),
        RapidError,
      );
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
    }
    const refresh = asserts.assertThrows(
      () =>
        pactAuth(pact, {
          bearer: { cookie: 'session' },
          session: { cookie: { secure: false }, refreshCookie: '__Secure-r' },
        }),
      RapidError,
    );
    asserts.assertEquals(refresh.code, 'RAPID_CONFIG');
  });
});

describe('rapid.middlewares.pactAuth() — csrf() follows the bearer cookie', () => {
  /**
   * pactAuth + csrf bound to its cookie, driven by a minimal cookie jar the
   * way a browser would: every response's Set-Cookie lands in the jar, and
   * the page's form token is the one `view.csrfToken` rendered.
   */
  async function browser(cookie = 'session') {
    const pact = await makePact();
    const { binding, login, logout } = pactAuth(pact, {
      bearer: { cookie },
      // A __Host- name must be Secure; the jar below does not check scheme.
      session: { cookie: { secure: cookie.startsWith('__Host-') } },
    });
    const app = await Application.initialize({
      name: 'pact-csrf',
      secret: 'test-secret-0123456789-abcdefghijklmnop',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.auth(binding);
    app.use(csrf({ session: cookie, secure: false }));
    const Form = template<unknown>(
      (_d, view) => html`<i>${view.csrfToken ?? ''}</i>`,
      'Form',
    );
    app.get('/login', { template: { render: Form, prefer: 'html' } }, () => ({
      content: {},
    }));
    app.post('/login', login());
    app.post('/logout', logout());
    const jar = new Map<string, string>();
    const send = async (
      method: string,
      path: string,
      token?: string,
      body?: unknown,
    ) => {
      const res = await app.fetch(
        new Request(`http://app${path}`, {
          method,
          headers: {
            cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
            'content-type': 'application/json',
            ...(token !== undefined ? { 'x-csrf-token': token } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
      const set = res.headers.getSetCookie();
      for (const line of set) {
        const [name, value] = line.split(';')[0]!.split('=') as [
          string,
          string,
        ];
        // As a browser does: a __Host- cookie without Secure is ignored,
        // a clear included.
        if (name.startsWith('__Host-') && !line.includes('; Secure')) continue;
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
      return { res, set: set.map((line) => line.split('=')[0]) };
    };
    /** GET /login → the form token the page rendered. */
    const formToken = async () => {
      const page = await send('GET', '/login');
      return { ...page, token: (await page.res.text()).slice(3, -4) };
    };
    const creds = { identifier: 'ada', password: PASSWORD };
    return { app, pact, jar, send, formToken, creds };
  }

  it('a stale bearer cookie cleared on GET /login leaves a form token the first POST /login accepts', async () => {
    const { app, pact, jar, send, formToken, creds } = await browser();
    try {
      const signedIn = await send(
        'POST',
        '/login',
        (await formToken()).token,
        creds,
      );
      asserts.assertEquals(signedIn.res.status, 200);
      await signedIn.res.body?.cancel();
      await pact.logout(jar.get('session')!); // ended elsewhere

      const page = await formToken();
      asserts.assertEquals(jar.has('session'), false); // the stale cookie was cleared
      asserts.assertEquals(unmaskToken(page.token), jar.get('csrf'));
      const first = await send('POST', '/login', page.token, creds);
      asserts.assertEquals(first.res.status, 200);
      await first.res.body?.cancel();
    } finally {
      await app.stop();
    }
  });

  it('a __Host- bearer cookie is cleared with Secure, so the browser drops it when stale and on logout', async () => {
    const { app, pact, jar, send, formToken, creds } = await browser(
      '__Host-session',
    );
    try {
      const signIn = async () => {
        const { res } = await send(
          'POST',
          '/login',
          (await formToken()).token,
          creds,
        );
        asserts.assertEquals(res.status, 200);
        await res.body?.cancel();
      };
      await signIn();
      await pact.logout(jar.get('__Host-session')!); // ended elsewhere
      await signIn(); // GET /login clears the stale cookie, so csrf passes
      const out = await send('POST', '/logout', jar.get('csrf'));
      asserts.assertEquals(out.res.status, 204);
      await out.res.body?.cancel();
      asserts.assertEquals(jar.has('__Host-session'), false);
    } finally {
      await app.stop();
    }
  });

  it('a JSON login re-binds the token, so the next state-changing request passes; logout re-binds it back', async () => {
    const { app, jar, send, formToken, creds } = await browser();
    try {
      const page = await formToken();
      asserts.assertEquals(page.set, ['csrf']); // no session cookie: nothing cleared
      const signedIn = await send('POST', '/login', page.token, creds);
      asserts.assertEquals(signedIn.res.status, 200);
      await signedIn.res.body?.cancel();

      // A live session changes nothing: the token already matches it.
      const live = await formToken();
      asserts.assertEquals(live.set, []);
      asserts.assertEquals(unmaskToken(live.token), jar.get('csrf'));

      const out = await send('POST', '/logout', jar.get('csrf'));
      asserts.assertEquals(out.res.status, 204);
      await out.res.body?.cancel();
      const again = await send('POST', '/login', jar.get('csrf'), creds);
      asserts.assertEquals(again.res.status, 200);
      await again.res.body?.cancel();
    } finally {
      await app.stop();
    }
  });

  it('a token bound to a session that ended elsewhere still logs out — the check uses the cookie the request carried', async () => {
    const { app, pact, jar, send, formToken, creds } = await browser();
    try {
      const signedIn = await send(
        'POST',
        '/login',
        (await formToken()).token,
        creds,
      );
      await signedIn.res.body?.cancel();
      await pact.logout(jar.get('session')!);
      const out = await send('POST', '/logout', jar.get('csrf'));
      asserts.assertEquals(out.res.status, 204);
      await out.res.body?.cancel();
      const next = await send('POST', '/login', jar.get('csrf'), creds);
      asserts.assertEquals(next.res.status, 200);
      await next.res.body?.cancel();
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.middlewares.pactAuth() — the SOCKET branch', () => {
  // A socket frame authenticates from its UPGRADE request's headers. The
  // shipped rpc client cannot set upgrade headers (WHATWG WebSocket), so
  // the branch is driven through a directly built SOCKETContext whose
  // fake connection carries them — the same shape the transport builds.
  const frame = (
    app: Application,
    headers: Record<string, string>,
    command = 'who',
  ) =>
    new SOCKETContext(app, {
      connection: { id: 'conn-1', query: {}, headers: new Headers(headers) },
      command,
      payload: {},
      frameId: 'f-1',
    });
  const run = async (
    middleware: (
      ctx: SOCKETContext,
      next: () => Promise<void>,
    ) => Promise<void>,
    ctx: SOCKETContext,
  ): Promise<{ reached: boolean; error?: RapidError }> => {
    let reached = false;
    try {
      await middleware(ctx, () => {
        reached = true;
        return Promise.resolve();
      });
      return { reached };
    } catch (error) {
      return { reached, error: error as RapidError };
    }
  };

  it('a bearer token or basic credential on the upgrade sets ctx.auth; a bad one is 401; none is anonymous, or 401 under optional: false', async () => {
    const pact = await makePact();
    const { session } = await pact.login({
      identifier: 'ada',
      password: PASSWORD,
    });
    const app = await Application.initialize({
      name: 'pact-socket',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    try {
      const { binding } = pactAuth(pact, { bearer: { cookie: 'sid' } });
      const identify = (headers: Record<string, string>) =>
        binding.authenticate(frame(app, headers)) as Promise<
          PactAuthContext | undefined
        >;
      asserts.assertEquals(
        (await identify({ authorization: `Bearer ${session.token}` }))?.via,
        'SESSION',
      );
      asserts.assertEquals(
        (await identify({
          authorization: `Basic ${btoa(`ada:${PASSWORD}`)}`,
        }))?.via,
        'BASIC',
      );
      // The bearer COOKIE on the upgrade request works too (a browser tab).
      asserts.assertEquals(
        (await identify({ cookie: `sid=${session.token}` }))?.via,
        'SESSION',
      );
      const bad = await asserts.assertRejects(
        () => identify({ authorization: 'Bearer nope' }),
        RapidError,
      );
      asserts.assertEquals(bad.code, 'RAPID_UNAUTHENTICATED');
      asserts.assertEquals(await identify({}), undefined);

      const required = pactAuth(pact, { optional: false }).binding;
      const refused = await asserts.assertRejects(
        () => Promise.resolve(required.authenticate(frame(app, {}))),
        RapidError,
      );
      asserts.assertEquals(refused.code, 'RAPID_UNAUTHENTICATED');
    } finally {
      await app.stop();
    }
  });

  it('HMAC is never accepted on a frame (nothing to sign), and authorize gates the command by grant', async () => {
    const pact = await makePact();
    const { key, secret } = await pact.issueApiKey({
      userId: 'u-1',
      grants: { Posts: 1n }, // READ only
    });
    const app = await Application.initialize({
      name: 'pact-socket-authz',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    try {
      const { binding, authorize } = pactAuth(pact, {
        apiKey: { keyHeader: 'x-api-key', secretHeader: 'x-api-secret' },
        hmac: {},
      });
      // Valid HMAC material for HTTP is just absent headers to the socket core.
      const signedHeaders = await signed(secret, key, 'GET', '/', null);
      const hmac = frame(app, signedHeaders);
      asserts.assertEquals(await binding.authenticate(hmac), undefined);

      const apiKey = frame(app, { 'x-api-key': key, 'x-api-secret': secret });
      const identity = await binding.authenticate(apiKey) as PactAuthContext;
      asserts.assertEquals(identity.via, 'APIKEY');
      // What the transport's prelude does with the answer, for the guard below.
      apiKey._setAuth(identity as unknown as Record<string, unknown>);
      const read = await run(authorize('Posts', 'READ'), apiKey);
      asserts.assertEquals(read.reached, true);
      const edit = await run(authorize('Posts', 'EDIT'), apiKey);
      asserts.assertEquals(edit.reached, false);
      asserts.assertEquals(edit.error?.code, 'RAPID_ACCESS_DENIED');
      const anonymous = frame(app, {});
      const denied = await run(authorize('Posts', 'READ'), anonymous);
      asserts.assertEquals(denied.error?.code, 'RAPID_UNAUTHENTICATED');
    } finally {
      await app.stop();
    }
  });
});
