/**
 * @fileoverview The neutral core: verdict shapes, the shared challenge
 * (realm, off), the never-anonymous rule, the call-site catalog check on
 * the typed guard, the signed HMAC exchange (freshness, response
 * signature, nonce echo), public-key SIGNATURE requests, key-bound
 * payload encryption both ways, and OAuth access tokens at a resource.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { sha256 } from '@tundralibs/crypt/digest';
import { signEd25519, signHMAC, verifyHMAC } from '@tundralibs/crypt/sign';
import { createPactMiddleware } from './core.ts';
import { contentDigest } from './template.ts';
import { decryptJwe, encryptJwe } from '../jwe.ts';
import { Pact, PactError } from '../mod.ts';
import { serializeGrants } from '../grants.ts';
import type { PactStoredSigningKey } from '../types/mod.ts';
import type {
  PactMiddlewareOptions,
  PactMiddlewareRequest,
  PactProtectedResource,
} from './types/mod.ts';

const pact = Pact.create({
  bits: { READ: 1n, EDIT: 2n },
  modulePermissions: { Post: ['READ', 'EDIT'], Admin: ['READ'] },
  hooks: {
    getApiKey: (id) => {
      if (id === 'boom') throw new TypeError('backend down');
      return id === 'k1'
        ? {
          id: 'k1',
          status: 'ACTIVE',
          secret: 's1',
          grants: serializeGrants({ Post: 1n }),
        }
        : null;
    },
  },
});

const TEXT = new TextDecoder();

const req = (
  headers: Record<string, string> = {},
  extra: Partial<PactMiddlewareRequest> = {},
): PactMiddlewareRequest => ({
  method: 'GET',
  path: '/x',
  header: (name: string) => headers[name.toLowerCase()] ?? null,
  ...extra,
});

/** The default request template with the nonce signed. */
const NONCE_TEMPLATE =
  '${@method}\n${@path}${@query}\n${x-timestamp}\n${x-nonce}\n${content-digest}';

/** A request signed as a client would, over the default template. */
async function signed(
  input: {
    method?: string;
    path?: string;
    query?: string;
    body?: string | null;
    timestamp?: number;
    nonce?: string;
    /** Sign over {@link NONCE_TEMPLATE} instead of the default. */
    signNonce?: boolean;
    secret?: string;
    keyId?: string;
    /** The signature header's value; an HMAC under `secret` by default. */
    sign?: (payload: string) => Promise<string>;
    headers?: Record<string, string>;
  } = {},
): Promise<PactMiddlewareRequest> {
  const method = input.method ?? 'POST';
  const path = input.path ?? '/orders';
  const query = input.query ?? '';
  const body = input.body === undefined ? '{"sku":"a1"}' : input.body;
  const timestamp = String(input.timestamp ?? Math.floor(Date.now() / 1000));
  const nonceLine = input.signNonce === true ? `${input.nonce ?? ''}\n` : '';
  const payload =
    `${method}\n${path}${query}\n${timestamp}\n${nonceLine}${await contentDigest(
      body,
    )}`;
  const headers: Record<string, string> = {
    'x-key-id': input.keyId ?? 'k1',
    'x-signature': input.sign === undefined
      ? await signHMAC(payload, input.secret ?? 's1')
      : await input.sign(payload),
    'x-timestamp': timestamp,
    ...(input.nonce === undefined ? {} : { 'x-nonce': input.nonce }),
    ...input.headers,
  };
  let reads = 0;
  return req(headers, {
    method,
    path,
    query,
    body: () => {
      reads++;
      if (reads > 1) throw new Error('body read twice');
      return Promise.resolve(body);
    },
  });
}

describe('createPactMiddleware', () => {
  it('authenticates a valid credential, denies an invalid one, and never downgrades an invalid one to anonymous', async () => {
    const core = createPactMiddleware(pact, { optional: true });
    const ok = await core.authenticate(req({ authorization: 'ApiKey k1:s1' }));
    asserts.assert(ok.ok && ok.auth?.principal.id === 'k1');
    const none = await core.authenticate(req());
    asserts.assertEquals(none, { ok: true, auth: undefined });
    const bad = await core.authenticate(
      req({ authorization: 'ApiKey k1:wrong' }),
    );
    asserts.assert(!bad.ok);
    asserts.assertEquals(bad.denial.status, 401);
    asserts.assertEquals(bad.denial.body, { error: 'INVALID_CREDENTIALS' });
  });

  it('every 401 carries the shared WWW-Authenticate challenge — realm when set, nothing when challenges are off', async () => {
    const plain = createPactMiddleware(pact);
    asserts.assertEquals(plain.challenge, 'Bearer, Basic, ApiKey');
    const none = await plain.authenticate(req());
    asserts.assert(!none.ok);
    asserts.assertEquals(none.denial.headers, {
      'www-authenticate': 'Bearer, Basic, ApiKey',
    });

    const realm = createPactMiddleware(pact, {
      schemes: ['BEARER', 'HMAC'],
      realm: 'api "quoted"',
    });
    asserts.assertEquals(
      realm.challenge,
      'Bearer realm="api quoted", HMAC realm="api quoted"',
    );

    const off = createPactMiddleware(pact, { challenge: false });
    const denied = await off.authenticate(req());
    asserts.assert(!denied.ok);
    asserts.assertEquals(denied.denial.headers, {});
    // A 403 never carries a challenge.
    const guard = plain.authorize('Post', 'EDIT');
    const ok = await plain.authenticate(req({ authorization: 'ApiKey k1:s1' }));
    asserts.assert(ok.ok);
    const forbidden = await guard(ok.auth);
    asserts.assertEquals(forbidden?.status, 403);
    asserts.assertEquals(forbidden?.headers, {});
  });

  it('authorize: 401 without a context, 403 without the grant, undefined when held', async () => {
    const core = createPactMiddleware(pact);
    const read = core.authorize('Post', 'READ');
    const edit = core.authorize('Post', 'EDIT');
    const anon = await read(undefined);
    asserts.assertEquals(anon?.status, 401);
    asserts.assertEquals(anon?.body, { error: 'NO_CREDENTIALS' });
    const ok = await core.authenticate(req({ authorization: 'ApiKey k1:s1' }));
    asserts.assert(ok.ok);
    asserts.assertEquals(await read(ok.auth), undefined);
    asserts.assertEquals((await edit(ok.auth))?.body, {
      error: 'PERMISSION_DENIED',
    });
  });

  it('authorize checks the catalog when the guard is BUILT — a typo is a boot error, not a first-request surprise', () => {
    const core = createPactMiddleware(pact);
    asserts.assertThrows(
      () => core.authorize('Nope' as never, 'READ'),
      PactError,
      "Module 'Nope' is not defined",
    );
    asserts.assertThrows(
      () => core.authorize('Admin', 'EDIT'),
      PactError,
      "Permission 'EDIT' is not allowed for module 'Admin'",
    );
  });

  it('a non-pact error from a hook is THROWN, not turned into a verdict', async () => {
    const core = createPactMiddleware(pact);
    await asserts.assertRejects(
      () => core.authenticate(req({ authorization: 'ApiKey boom:x' })),
      TypeError,
      'backend down',
    );
  });

  it('a plain API-key caller gets no respond() — nothing would sign or encrypt', async () => {
    const core = createPactMiddleware(pact, { hmac: {}, encryption: {} });
    const ok = await core.authenticate(
      req(
        { authorization: 'ApiKey k1:s1', 'content-type': 'application/json' },
        {
          body: () => Promise.resolve('{"plain":true}'),
        },
      ),
    );
    asserts.assert(ok.ok);
    asserts.assertStrictEquals(ok.respond, undefined);
    asserts.assertStrictEquals(ok.body, undefined);
  });

  it('the guard 401 carries the challenge like the authenticate 401', async () => {
    const core = createPactMiddleware(pact, { realm: 'r' });
    const denial = await core.authorize('Post', 'READ')(undefined);
    asserts.assertEquals(denial?.headers, {
      'www-authenticate': 'Bearer realm="r", Basic realm="r", ApiKey realm="r"',
    });
  });

  it('an API key on the Basic carrier is limited to its owner like any other', async () => {
    const limited = Pact.create({
      bits: { READ: 1n, EDIT: 2n },
      modulePermissions: { Post: ['READ', 'EDIT'] },
      hooks: {
        getPrincipal: (id) =>
          id === 'u1' ? { kind: 'USER', id, grants: { Post: 1n } } : null,
        getApiKey: (id) => ({
          id,
          userId: 'u1',
          status: 'ACTIVE',
          secret: 's1',
          grants: serializeGrants({ Post: 3n }),
        }),
      },
      options: { ownerLimit: { keys: true } },
    });
    const core = createPactMiddleware(limited, {
      basic: { credential: 'apiKey' },
    });
    const ok = await core.authenticate(
      req({ authorization: `Basic ${btoa('k1:s1')}` }),
    );
    asserts.assert(ok.ok && ok.auth?.via === 'APIKEY');
    asserts.assertEquals(ok.auth.principal.grants, { Post: 1n });
  });

  it('schemes listing HMAC without an hmac block uses the defaults end to end', async () => {
    const core = createPactMiddleware(pact, { schemes: ['HMAC'] });
    asserts.assertStrictEquals(core.challenge, 'HMAC');
    const ok = await core.authenticate(await signed());
    asserts.assert(ok.ok && ok.auth?.via === 'HMAC');
    const bearer = await core.authenticate(req({ authorization: 'Bearer t' }));
    asserts.assert(!bearer.ok && bearer.denial.body.error === 'NO_CREDENTIALS');
  });
});

describe('createPactMiddleware — HMAC', () => {
  it('verifies the default template over method, target, timestamp, and body digest; the body is read once', async () => {
    const core = createPactMiddleware(pact, { hmac: {} });
    const ok = await core.authenticate(await signed({ query: '?expand=1' }));
    asserts.assert(ok.ok && ok.auth?.via === 'HMAC');
    asserts.assertStrictEquals(ok.body, undefined);
    asserts.assert(ok.respond !== undefined);
    // Any covered component changing after signing fails verification.
    const tampered = await signed();
    const bad = await core.authenticate({ ...tampered, path: '/orders/2' });
    asserts.assert(!bad.ok);
    asserts.assertEquals(bad.denial.body, { error: 'INVALID_CREDENTIALS' });
    const other = await signed();
    const swapped = await core.authenticate({
      ...other,
      body: () => Promise.resolve('{"sku":"zz"}'),
    });
    asserts.assert(!swapped.ok);
  });

  it('rejects an HMAC request when a body arrived but raw bytes are unavailable, even when optional', async () => {
    const core = createPactMiddleware(pact, { hmac: {}, optional: true });
    const framings: Record<string, string>[] = [
      { 'content-length': '19' },
      { 'transfer-encoding': 'chunked' },
    ];
    for (const framing of framings) {
      const emptySigned = await signed({ body: null, headers: framing });
      const verdict = await core.authenticate({
        ...emptySigned,
        body: () => Promise.resolve(null),
      });
      asserts.assert(!verdict.ok, JSON.stringify(framing));
      asserts.assertEquals(verdict.denial.status, 401);
      asserts.assertEquals(verdict.denial.body, {
        error: 'INVALID_CREDENTIALS',
      });
    }
    const zeroLength = await signed({
      body: null,
      headers: { 'content-length': '0' },
    });
    asserts.assert((await core.authenticate(zeroLength)).ok);
  });

  it('rejects a missing, malformed, or stale timestamp before reading the body or verifying', async () => {
    const core = createPactMiddleware(pact, { hmac: { maxSkew: 60 } });
    const now = Math.floor(Date.now() / 1000);
    // The skew check re-reads Date.now() itself (shared.ts's isFresh), so a
    // timestamp only 1s past the threshold can flip fresh/stale under real
    // CI delay between computing `now` here and the middleware's own clock
    // read. 30s of margin on both sides of the 60s threshold absorbs that.
    for (
      const input of [
        { timestamp: now - 90 },
        { timestamp: now + 90 },
        { headers: { 'x-timestamp': 'yesterday' } },
        { headers: { 'x-timestamp': '' } },
      ]
    ) {
      const request = await signed(input);
      const verdict = await core.authenticate({
        ...request,
        body: () => Promise.reject(new Error('body read for a stale request')),
      });
      asserts.assert(!verdict.ok, JSON.stringify(input));
      asserts.assertEquals(verdict.denial.status, 401);
      asserts.assertEquals(verdict.denial.body, { error: 'STALE_TIMESTAMP' });
    }
    const fresh = await core.authenticate(
      await signed({ timestamp: now - 30 }),
    );
    asserts.assert(fresh.ok);
  });

  it('signs the response over status, server timestamp, and body digest, echoing the nonce', async () => {
    const core = createPactMiddleware(pact, { hmac: {} });
    const ok = await core.authenticate(await signed({ nonce: 'n-42' }));
    asserts.assert(ok.ok && ok.respond !== undefined);
    const patch = await ok.respond({ status: 201, body: '{"id":7}' });
    asserts.assertStrictEquals(patch.body, undefined);
    asserts.assertStrictEquals(patch.headers['x-nonce'], 'n-42');
    const ts = patch.headers['x-timestamp']!;
    asserts.assert(Math.abs(Number(ts) - Date.now() / 1000) < 5);
    const expected = `201\n${ts}\n${await contentDigest('{"id":7}')}`;
    asserts.assert(
      await verifyHMAC(expected, patch.headers['x-signature']!, 's1'),
    );
    // Off: only the request is verified, and nothing runs on the response.
    const quiet = createPactMiddleware(pact, { hmac: { response: false } });
    const silent = await quiet.authenticate(await signed());
    asserts.assert(silent.ok && silent.auth?.via === 'HMAC');
    asserts.assertStrictEquals(silent.respond, undefined);
  });

  it('a signed nonce is single-use per key: missing or oversized is refused before the body is read, and a forged request cannot spend one', async () => {
    const core = createPactMiddleware(pact, {
      hmac: { template: NONCE_TEMPLATE },
    });
    const once = { nonce: 'n-1', signNonce: true };
    const forged = await core.authenticate(
      await signed({ ...once, secret: 'not-s1' }),
    );
    asserts.assert(!forged.ok);
    asserts.assertEquals(forged.denial.body, { error: 'INVALID_CREDENTIALS' });
    asserts.assert((await core.authenticate(await signed(once))).ok);
    const replay = await core.authenticate(await signed(once));
    asserts.assert(!replay.ok);
    asserts.assertEquals(replay.denial.status, 401);
    asserts.assertEquals(replay.denial.body, { error: 'NONCE_REUSED' });
    for (const nonce of [undefined, 'n'.repeat(129)]) {
      const request = await signed({ nonce, signNonce: true });
      const verdict = await core.authenticate({
        ...request,
        body: () => Promise.reject(new Error('body read without a nonce')),
      });
      asserts.assert(!verdict.ok);
      asserts.assertEquals(verdict.denial.body, { error: 'INVALID_NONCE' });
    }
    // Unsigned, a nonce is only echoed: a replay could rewrite it anyway.
    const echoing = createPactMiddleware(pact, { hmac: {} });
    const unsigned = { nonce: 'n-1' };
    asserts.assert((await echoing.authenticate(await signed(unsigned))).ok);
    asserts.assert((await echoing.authenticate(await signed(unsigned))).ok);
  });

  it('refuses a padded key id even when the trimmed id is warm in the cache', async () => {
    const cached = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: {
        getApiKey: (id) =>
          id === 'k1'
            ? {
              id: 'k1',
              status: 'ACTIVE',
              secret: 's1',
              grants: serializeGrants({ Post: 1n }),
            }
            : null,
      },
      options: { cache: { ttl: { apiKey: 60 } } },
    });
    const core = createPactMiddleware(cached, { hmac: {} });
    asserts.assert((await core.authenticate(await signed())).ok);
    // The default template does not sign x-key-id, so only the id changes.
    for (const padded of ['k1\u00A0', '\u00A0k1']) {
      const verdict = await core.authenticate(
        await signed({ headers: { 'x-key-id': padded } }),
      );
      asserts.assert(!verdict.ok, JSON.stringify(padded));
      asserts.assertEquals(verdict.denial.body, {
        error: 'INVALID_CREDENTIALS',
      });
    }
  });

  it('claims a nonce under the resolved key, whatever spelling of its id was sent', async () => {
    // A store that looks ids up case-insensitively resolves 'K1' to 'k1'.
    const lenient = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: {
        getApiKey: (id) =>
          id.toLowerCase() === 'k1'
            ? {
              id: 'k1',
              status: 'ACTIVE',
              secret: 's1',
              grants: serializeGrants({ Post: 1n }),
            }
            : null,
      },
    });
    const core = createPactMiddleware(lenient, {
      hmac: { template: NONCE_TEMPLATE },
    });
    const once = { nonce: 'n-case', signNonce: true };
    asserts.assert((await core.authenticate(await signed(once))).ok);
    const replay = await core.authenticate(
      await signed({ ...once, headers: { 'x-key-id': 'K1' } }),
    );
    asserts.assert(!replay.ok);
    asserts.assertEquals(replay.denial.body, { error: 'NONCE_REUSED' });
  });

  it('claims nonces through the claimNonce hook for the whole timestamp window', async () => {
    const claims: [string, string, number][] = [];
    const hooked = Pact.create({
      bits: { READ: 1n },
      modulePermissions: { Post: ['READ'] },
      hooks: {
        getApiKey: (id) =>
          id === 'k1'
            ? { id, status: 'ACTIVE', secret: 's1', grants: '{}' }
            : null,
        claimNonce: (keyId, nonce, ttl) => {
          claims.push([keyId, nonce, ttl]);
          return claims.length === 1;
        },
      },
    });
    const core = createPactMiddleware(hooked, {
      hmac: { template: NONCE_TEMPLATE, maxSkew: 60 },
    });
    const first = await core.authenticate(
      await signed({ nonce: 'a', signNonce: true }),
    );
    asserts.assert(first.ok);
    const second = await core.authenticate(
      await signed({ nonce: 'b', signNonce: true }),
    );
    asserts.assert(!second.ok);
    asserts.assertEquals(second.denial.body, { error: 'NONCE_REUSED' });
    asserts.assertEquals(claims, [['k1', 'a', 120], ['k1', 'b', 120]]);
  });

  it('honours a custom response template, header names, and algorithm', async () => {
    const core = createPactMiddleware(pact, {
      hmac: {
        signatureHeader: 'x-sig',
        timestampHeader: 'x-ts',
        algorithm: 'SHA-512',
        template: '${@method} ${@path} ${x-timestamp} ${content-digest}',
        response:
          '${@status} ${@method} ${@path} ${x-key-id} ${x-timestamp} ${content-digest}',
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const payload = `DELETE /orders/9 ${ts} ${await contentDigest(null)}`;
    const verdict = await core.authenticate(
      req(
        {
          'x-key-id': 'k1',
          'x-sig': await signHMAC(payload, 's1', { hashAlgorithm: 'SHA-512' }),
          'x-ts': ts,
        },
        {
          method: 'delete',
          path: '/orders/9',
          body: () => Promise.resolve(null),
        },
      ),
    );
    asserts.assert(verdict.ok && verdict.respond !== undefined);
    const patch = await verdict.respond({ status: 204, body: null });
    asserts.assertEquals(Object.keys(patch.headers).sort(), ['x-sig', 'x-ts']);
    asserts.assert(
      await verifyHMAC(
        `204 DELETE /orders/9 k1 ${patch.headers['x-ts']} ${await contentDigest(
          null,
        )}`,
        patch.headers['x-sig']!,
        's1',
        { hashAlgorithm: 'SHA-512' },
      ),
    );
  });
});

describe('createPactMiddleware — SIGNATURE', () => {
  const keys = new Map<string, PactStoredSigningKey>();
  const signer = Pact.create({
    bits: { READ: 1n },
    modulePermissions: { Post: ['READ'] },
    hooks: {
      getApiKey: (id) =>
        id === 'k1'
          ? { id, status: 'ACTIVE', secret: 's1', grants: '{}' }
          : null,
      saveSigningKey: (key) => {
        keys.set(key.id, key);
      },
      getSigningKey: (id) => keys.get(id) ?? null,
    },
  });
  /** A registered Ed25519 client: its key id and its header signer. */
  const client = (async () => {
    const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
      'sign',
      'verify',
    ]) as CryptoKeyPair;
    const { keyId } = await signer.registerSigningKey({
      publicKey: await crypto.subtle.exportKey('jwk', pair.publicKey),
      algorithm: 'EdDSA',
      grants: { Post: 1n },
    });
    const sign = async (payload: string) =>
      `Signature ${await signEd25519(payload, pair.privateKey)}`;
    return { keyId, sign };
  })();

  it('verifies the request template with the stored public key; nothing runs on the response', async () => {
    const { keyId, sign } = await client;
    const core = createPactMiddleware(signer, {
      schemes: ['SIGNATURE'],
      encryption: {},
    });
    asserts.assertStrictEquals(core.challenge, 'Signature');
    const ok = await core.authenticate(
      await signed({
        keyId,
        sign,
        query: '?expand=1',
        headers: { accept: 'application/jose' },
      }),
    );
    asserts.assert(ok.ok && ok.auth?.via === 'SIGNATURE');
    asserts.assertStrictEquals(ok.auth.principal.id, keyId);
    asserts.assertStrictEquals(ok.respond, undefined);
    asserts.assertStrictEquals(ok.body, undefined);
    const tampered = await signed({ keyId, sign });
    const bad = await core.authenticate({ ...tampered, path: '/orders/2' });
    asserts.assert(!bad.ok);
    asserts.assertEquals(bad.denial.body, { error: 'INVALID_CREDENTIALS' });
    // A signature header without the token is HMAC, which is not listed.
    const hmac = await core.authenticate(await signed());
    asserts.assert(!hmac.ok);
    asserts.assertEquals(hmac.denial.body, { error: 'NO_CREDENTIALS' });
  });

  it('routes on the Signature token beside HMAC; without SIGNATURE listed the token is a bad HMAC', async () => {
    const { keyId, sign } = await client;
    const both = createPactMiddleware(signer, {
      schemes: ['HMAC', 'SIGNATURE'],
    });
    asserts.assertStrictEquals(both.challenge, 'HMAC, Signature');
    const viaHmac = await both.authenticate(await signed());
    asserts.assert(viaHmac.ok && viaHmac.auth?.via === 'HMAC');
    const viaKey = await both.authenticate(await signed({ keyId, sign }));
    asserts.assert(viaKey.ok && viaKey.auth?.via === 'SIGNATURE');
    const hmacOnly = createPactMiddleware(signer, { hmac: {} });
    const refused = await hmacOnly.authenticate(await signed({ keyId, sign }));
    asserts.assert(!refused.ok);
    asserts.assertEquals(refused.denial.body, { error: 'INVALID_CREDENTIALS' });
  });

  it('applies the timestamp window and the single-use signed nonce as for HMAC', async () => {
    const { keyId, sign } = await client;
    const core = createPactMiddleware(signer, {
      schemes: ['SIGNATURE'],
      hmac: { template: NONCE_TEMPLATE, maxSkew: 60 },
    });
    const stale = await signed({
      keyId,
      sign,
      nonce: 'n-stale',
      signNonce: true,
      timestamp: Math.floor(Date.now() / 1000) - 90,
    });
    const late = await core.authenticate({
      ...stale,
      body: () => Promise.reject(new Error('body read for a stale request')),
    });
    asserts.assert(!late.ok);
    asserts.assertEquals(late.denial.body, { error: 'STALE_TIMESTAMP' });
    const once = { keyId, sign, nonce: 'n-sig', signNonce: true };
    asserts.assert((await core.authenticate(await signed(once))).ok);
    const replay = await core.authenticate(await signed(once));
    asserts.assert(!replay.ok);
    asserts.assertEquals(replay.denial.body, { error: 'NONCE_REUSED' });
  });
});

describe('createPactMiddleware — encryption', () => {
  it('opens a JWE request for the key and encrypts the response back', async () => {
    const core = createPactMiddleware(pact, { encryption: {} });
    const jwe = await encryptJwe('s1', 'k1', '{"card":"4111"}', 'A256GCM');
    const ok = await core.authenticate(
      req(
        { authorization: 'ApiKey k1:s1', 'content-type': 'application/jose' },
        { body: () => Promise.resolve(jwe) },
      ),
    );
    asserts.assert(ok.ok && ok.body !== undefined && ok.respond !== undefined);
    asserts.assertStrictEquals(TEXT.decode(ok.body), '{"card":"4111"}');
    const patch = await ok.respond({ status: 200, body: '{"ok":true}' });
    asserts.assertStrictEquals(
      patch.headers['content-type'],
      'application/jose',
    );
    asserts.assertStrictEquals(
      TEXT.decode(await decryptJwe('s1', 'k1', patch.body!, ['A256GCM'])),
      '{"ok":true}',
    );
    // An empty response body is not encrypted.
    asserts.assertEquals(await ok.respond({ status: 204, body: null }), {
      headers: {},
    });
  });

  it('signs the JWE bytes as sent when HMAC and encryption combine', async () => {
    const core = createPactMiddleware(pact, {
      hmac: {},
      encryption: { enc: 'A128GCM' },
    });
    const jwe = await encryptJwe('s1', 'k1', 'secret-body', 'A128GCM');
    const request = await signed({
      body: jwe,
      headers: { 'content-type': 'application/jose' },
    });
    const ok = await core.authenticate(request);
    asserts.assert(ok.ok && ok.body !== undefined && ok.respond !== undefined);
    asserts.assertStrictEquals(TEXT.decode(ok.body), 'secret-body');
    const patch = await ok.respond({ status: 200, body: 'reply' });
    asserts.assert(patch.body !== undefined);
    asserts.assert(
      await verifyHMAC(
        `200\n${patch.headers['x-timestamp']}\n${await contentDigest(
          patch.body,
        )}`,
        patch.headers['x-signature']!,
        's1',
      ),
      'the response signature covers the ciphertext, not the plaintext',
    );
  });

  it('encrypts the response only for callers who can read one: a JWE sender, an Accept, or required', async () => {
    const lax = createPactMiddleware(pact, { encryption: {} });
    const accepting = await lax.authenticate(
      req({ authorization: 'ApiKey k1:s1', accept: 'application/jose' }),
    );
    asserts.assert(accepting.ok && accepting.respond !== undefined);
    const patch = await accepting.respond({ status: 200, body: 'x' });
    asserts.assertStrictEquals(
      patch.headers['content-type'],
      'application/jose',
    );
    const strict = createPactMiddleware(pact, {
      encryption: { required: true },
    });
    const bodiless = await strict.authenticate(
      req({ authorization: 'ApiKey k1:s1' }),
    );
    asserts.assert(bodiless.ok && bodiless.respond !== undefined);
    asserts.assertStrictEquals(
      (await bodiless.respond({ status: 200, body: 'x' }))
        .headers['content-type'],
      'application/jose',
    );
    // A JOSE body with parameters on the content type still counts.
    const jwe = await encryptJwe('s1', 'k1', 'p', 'A256GCM');
    const parametrised = await lax.authenticate(
      req(
        {
          authorization: 'ApiKey k1:s1',
          'content-type': 'Application/JOSE; charset=utf-8',
        },
        { body: () => Promise.resolve(jwe) },
      ),
    );
    asserts.assert(parametrised.ok && parametrised.body !== undefined);
    asserts.assert(parametrised.respond !== undefined);
  });

  it('rejects a bad JWE with 400 and a plaintext body only when required', async () => {
    const lax = createPactMiddleware(pact, { encryption: {} });
    const plain = await lax.authenticate(
      req(
        { authorization: 'ApiKey k1:s1', 'content-type': 'application/json' },
        { body: () => Promise.resolve('{"open":1}') },
      ),
    );
    asserts.assert(plain.ok && plain.body === undefined);
    asserts.assertStrictEquals(plain.respond, undefined);
    const strict = createPactMiddleware(pact, {
      encryption: { required: true },
    });
    // The adapter cannot see the body (a parser consumed it): the framing
    // headers still prove a plaintext body arrived.
    const unseen = await strict.authenticate(
      req(
        {
          authorization: 'ApiKey k1:s1',
          'content-type': 'application/json',
          'content-length': '12',
        },
        { body: () => Promise.resolve(null) },
      ),
    );
    asserts.assert(!unseen.ok);
    asserts.assertEquals(unseen.denial.body, { error: 'ENCRYPTION_INVALID' });
    const unseenJose = await strict.authenticate(
      req(
        {
          authorization: 'ApiKey k1:s1',
          'content-type': 'application/jose',
          'transfer-encoding': 'chunked',
        },
        { body: () => Promise.resolve(null) },
      ),
    );
    asserts.assert(
      !unseenJose.ok,
      'a JOSE body the adapter cannot read is a 400',
    );
    const refused = await strict.authenticate(
      req(
        { authorization: 'ApiKey k1:s1', 'content-type': 'application/json' },
        { body: () => Promise.resolve('{"open":1}') },
      ),
    );
    asserts.assert(!refused.ok);
    asserts.assertEquals(refused.denial, {
      status: 400,
      body: { error: 'ENCRYPTION_INVALID' },
      headers: {},
    });
    const bodiless = await strict.authenticate(
      req({ authorization: 'ApiKey k1:s1' }, {
        body: () => Promise.resolve(null),
      }),
    );
    asserts.assert(bodiless.ok, 'no body is not a plaintext body');
    // Encrypted for another key id, or with the wrong enc.
    for (
      const jwe of [
        await encryptJwe('s1', 'k2', 'x', 'A256GCM'),
        await encryptJwe('s1', 'k1', 'x', 'A128GCM'),
        'not.a.jwe',
      ]
    ) {
      const bad = await lax.authenticate(
        req(
          { authorization: 'ApiKey k1:s1', 'content-type': 'application/jose' },
          { body: () => Promise.resolve(jwe) },
        ),
      );
      asserts.assert(!bad.ok);
      asserts.assertEquals(bad.denial.status, 400);
      asserts.assertEquals(bad.denial.body, { error: 'ENCRYPTION_INVALID' });
    }
    // Never reached without a valid credential first.
    const unauthenticated = await lax.authenticate(
      req(
        { authorization: 'ApiKey k1:nope', 'content-type': 'application/jose' },
        { body: () => Promise.reject(new Error('must not read the body')) },
      ),
    );
    asserts.assert(!unauthenticated.ok);
    asserts.assertEquals(unauthenticated.denial.status, 401);
  });
});

describe('createPactMiddleware — oauth', () => {
  const MCP = 'https://api.dev/mcp';
  const ADMIN = 'https://api.dev/mcp/admin';
  const META =
    'resource_metadata="https://api.dev/.well-known/oauth-protected-resource/mcp"';
  const inAnHour = () => new Date(Date.now() + 3_600_000);
  /** Tokens are named after the address they are for; `session` is one. */
  const oauthPact = Pact.create({
    bits: { READ: 1n, EDIT: 2n },
    modulePermissions: { Post: ['READ', 'EDIT'] },
    hooks: {
      getUser: (query) =>
        'id' in query && query.id === 'u1'
          ? {
            id: 'u1',
            status: 'ACTIVE',
            grants: serializeGrants({ Post: 3n }),
          }
          : null,
      getSession: async (id) =>
        id === await sha256('session')
          ? { id, userId: 'u1', expiresAt: inAnHour() }
          : null,
      getApiKey: (id) =>
        id === 'k1'
          ? {
            id,
            status: 'ACTIVE',
            secret: 's1',
            grants: serializeGrants({ Post: 1n }),
          }
          : null,
      getAccessToken: async (id) => {
        for (
          const resource of [
            MCP,
            ADMIN,
            'https://a.dev/mcp',
            'https://b.dev:8443/mcp',
            'https://api.dev/',
          ]
        ) {
          if (await sha256(resource) !== id) continue;
          return {
            id,
            connectionId: 'c1',
            userId: 'u1',
            clientId: 'app',
            resource,
            scopes: ['posts:read'],
            expiresAt: inAnHour(),
            grants: serializeGrants({ Post: 1n }),
          };
        }
        return null;
      },
    },
  });
  const make = (
    resources: readonly (string | PactProtectedResource)[],
    options: PactMiddlewareOptions = {},
  ) =>
    createPactMiddleware(oauthPact, {
      ...options,
      oauth: { ...options.oauth, resources },
    });
  /** `via` when `token` gets in at `path`, else the error code. */
  const outcome = async (
    core: ReturnType<typeof make>,
    token: string,
    path: string,
    authority?: string,
  ): Promise<string | undefined> => {
    const verdict = await core.authenticate(
      req({ authorization: `Bearer ${token}` }, { path, authority }),
    );
    return verdict.ok ? verdict.auth?.via : verdict.denial.body.error;
  };
  const challengeOf = async (
    core: ReturnType<typeof make>,
    headers: Record<string, string>,
    path = '/mcp',
  ): Promise<string | undefined> => {
    const verdict = await core.authenticate(req(headers, { path }));
    asserts.assert(!verdict.ok);
    asserts.assertStrictEquals(verdict.denial.status, 401);
    return verdict.denial.headers['www-authenticate'];
  };

  it('reads the bearer carrier as an access token at a resource and as a session everywhere else', async () => {
    const core = make([MCP]);
    asserts.assertStrictEquals(await outcome(core, MCP, '/mcp'), 'OAUTH');
    asserts.assertStrictEquals(
      await outcome(core, 'session', '/mcp'),
      'INVALID_CREDENTIALS',
    );
    asserts.assertStrictEquals(await outcome(core, 'session', '/x'), 'SESSION');
    asserts.assertStrictEquals(
      await outcome(core, MCP, '/x'),
      'INVALID_CREDENTIALS',
    );
    // Not listed as a scheme: read at the resource, ignored elsewhere.
    const keysOnly = make([MCP], { schemes: ['APIKEY'] });
    asserts.assertStrictEquals(await outcome(keysOnly, MCP, '/mcp'), 'OAUTH');
    asserts.assertStrictEquals(
      await outcome(keysOnly, 'session', '/x'),
      'NO_CREDENTIALS',
    );
    // The other carriers are the same on both sides.
    for (const path of ['/mcp', '/x']) {
      const key = await keysOnly.authenticate(
        req({ authorization: 'ApiKey k1:s1' }, { path }),
      );
      asserts.assert(key.ok && key.auth?.via === 'APIKEY');
    }
  });

  it('gives a request to the longest resource its path is at or below', async () => {
    const core = make([MCP, ADMIN]);
    const cases: [string, string | undefined][] = [
      ['/mcp', MCP],
      ['/mcp/', MCP],
      ['/mcp/tools', MCP],
      ['/mcp/administrator', MCP],
      ['/mcp/admin', ADMIN],
      ['/mcp/admin/users', ADMIN],
      ['/mcpx', undefined],
      ['/MCP', undefined],
      ['//mcp', undefined],
      ['/x/mcp', undefined],
      ['/', undefined],
    ];
    for (const [path, resource] of cases) {
      asserts.assertStrictEquals(core.resourceOf({ path }), resource, path);
      for (const token of [MCP, ADMIN]) {
        asserts.assertStrictEquals(
          await outcome(core, token, path),
          token === resource ? 'OAUTH' : 'INVALID_CREDENTIALS',
          `${token} at ${path}`,
        );
      }
    }
    // A resource at the root has every path.
    const root = make(['https://api.dev/']);
    asserts.assertStrictEquals(
      await outcome(root, 'https://api.dev/', '/any/path'),
      'OAUTH',
    );
  });

  it('refuses any bearer token under a resource when the path has a dot segment', async () => {
    const core = make([MCP]);
    for (
      const path of [
        '/mcp/../x',
        '/mcp/..',
        '/mcp/./x',
        '/mcp/%2e%2E/x',
        '/mcp/.%2e/x',
        '/mcp/..%2fx',
        '/mcp/a%2F../x',
        '/mcp/..\\x',
      ]
    ) {
      asserts.assertStrictEquals(core.resourceOf({ path }), undefined, path);
      for (const token of [MCP, 'session']) {
        asserts.assertStrictEquals(
          await outcome(core, token, path),
          'INVALID_CREDENTIALS',
          `${token} at ${path}`,
        );
      }
    }
    // Dots inside a name are not a segment.
    asserts.assertStrictEquals(
      await outcome(core, MCP, '/mcp/..a/b..'),
      'OAUTH',
    );
  });

  it('tells resources with one path apart by authority, and refuses a bearer token when none matches', async () => {
    const [A, B] = ['https://a.dev/mcp', 'https://b.dev:8443/mcp'];
    const core = make([A, B]);
    const cases: [string | undefined, string | undefined][] = [
      ['a.dev', A],
      ['A.dev:443', A],
      ['b.dev:8443', B],
      ['b.dev', undefined],
      ['a.dev:8443', undefined],
      ['evil.dev', undefined],
      [undefined, undefined],
    ];
    for (const [authority, resource] of cases) {
      asserts.assertStrictEquals(
        core.resourceOf({ path: '/mcp', authority }),
        resource,
        authority,
      );
      for (const token of [A, B, 'session']) {
        asserts.assertStrictEquals(
          await outcome(core, token, '/mcp', authority),
          token === resource ? 'OAUTH' : 'INVALID_CREDENTIALS',
          `${token} at ${authority}`,
        );
      }
    }
    // Alone on its path, a resource does not care what a proxy sends.
    asserts.assertStrictEquals(
      await outcome(make([MCP]), MCP, '/mcp', 'internal:3000'),
      'OAUTH',
    );
  });

  it('challenges a 401 with the metadata address first, then scopes, then invalid_token when a bearer token was refused', async () => {
    const core = make([{ url: MCP, scopes: ['posts:read', 'posts:write'] }]);
    const scoped = `Bearer ${META}, scope="posts:read posts:write"`;
    asserts.assertStrictEquals(
      await challengeOf(core, {}),
      `${scoped}, Basic, ApiKey`,
    );
    asserts.assertStrictEquals(
      await challengeOf(core, { authorization: 'Bearer nope' }),
      `${scoped}, error="invalid_token", Basic, ApiKey`,
    );
    asserts.assertStrictEquals(
      await challengeOf(core, { authorization: 'ApiKey k1:nope' }),
      `${scoped}, Basic, ApiKey`,
    );
    asserts.assertStrictEquals(
      await challengeOf(core, {}, '/x'),
      'Bearer, Basic, ApiKey',
    );
    asserts.assertStrictEquals(core.challenge, 'Bearer, Basic, ApiKey');

    asserts.assertStrictEquals(
      await challengeOf(
        make(
          [{ url: MCP, metadataUrl: 'https://api.dev/meta' }],
          { schemes: ['APIKEY'], realm: 'r' },
        ),
        {},
      ),
      'Bearer realm="r", resource_metadata="https://api.dev/meta", ApiKey realm="r"',
    );
    const off = make([MCP], { challenge: false });
    asserts.assertStrictEquals(await challengeOf(off, {}), undefined);
    // Nothing to offer off the resource: no header rather than an empty one.
    const only = make([MCP], { schemes: [] });
    asserts.assertStrictEquals(await challengeOf(only, {}), `Bearer ${META}`);
    asserts.assertStrictEquals(await challengeOf(only, {}, '/x'), undefined);
  });

  it('the guard 401 carries the challenge of the resource when it is given the request', async () => {
    const guard = make([MCP]).authorize('Post', 'READ');
    asserts.assertEquals((await guard(undefined, { path: '/mcp' }))?.headers, {
      'www-authenticate': `Bearer ${META}, Basic, ApiKey`,
    });
    asserts.assertEquals((await guard(undefined))?.headers, {
      'www-authenticate': 'Bearer, Basic, ApiKey',
    });
  });

  it('names the missing scopes on a 403 for an access token, and only then', async () => {
    const asked: unknown[] = [];
    let answer: readonly string[] | undefined = ['posts:write'];
    const options: PactMiddlewareOptions = {
      oauth: {
        resources: [],
        scopesFor: (auth, module, permission) => {
          asked.push([auth.token?.clientId, module, permission]);
          return Promise.resolve(answer);
        },
      },
    };
    const core = make([{ url: MCP, scopes: ['posts:read'] }], options);
    const enter = async (authorization: string, path = '/mcp') => {
      const verdict = await core.authenticate(req({ authorization }, { path }));
      asserts.assert(verdict.ok);
      return verdict.auth;
    };
    const token = await enter(`Bearer ${MCP}`);
    asserts.assertStrictEquals(
      await core.authorize('Post', 'READ')(token),
      undefined,
    );
    asserts.assertEquals(asked, []);
    const edit = core.authorize('Post', 'EDIT');
    asserts.assertEquals(await edit(token), {
      status: 403,
      body: { error: 'PERMISSION_DENIED' },
      headers: {
        'www-authenticate':
          `Bearer error="insufficient_scope", scope="posts:write", ${META}`,
      },
    });
    asserts.assertEquals(asked, [['app', 'Post', 'EDIT']]);
    for (answer of [undefined, []]) {
      asserts.assertEquals((await edit(token))?.headers, {});
    }
    // A key without the grant cannot ask for a scope.
    asked.length = 0;
    asserts.assertEquals(
      (await edit(await enter('ApiKey k1:s1')))?.headers,
      {},
    );
    asserts.assertEquals(asked, []);
    // Without the function, or with challenges off, a 403 stays bare.
    answer = ['posts:write'];
    for (const quiet of [{}, { ...options, challenge: false }]) {
      const guard = make([MCP], quiet).authorize('Post', 'EDIT');
      asserts.assertEquals((await guard(token))?.headers, {});
    }
  });

  it('never quotes a scope that could end the quoted string', async () => {
    const hostile = [
      'x", error="none',
      'a\\',
      'a b',
      'a\r\nset-cookie: s=1',
      'é',
      '',
    ];
    const core = make([MCP], {
      oauth: { resources: [], scopesFor: () => [...hostile, 'posts:write'] },
    });
    const verdict = await core.authenticate(
      req({ authorization: `Bearer ${MCP}` }, { path: '/mcp' }),
    );
    asserts.assert(verdict.ok);
    const denial = await core.authorize('Post', 'EDIT')(verdict.auth);
    asserts.assertEquals(denial?.headers, {
      'www-authenticate':
        `Bearer error="insufficient_scope", scope="posts:write", ${META}`,
    });
    const at = { path: '/mcp' };
    asserts.assertStrictEquals(
      core.challengeFor(at, { scopes: hostile }),
      `Bearer ${META}, Basic, ApiKey`,
    );
    const allHostile = make([MCP], {
      oauth: { resources: [], scopesFor: () => hostile },
    });
    asserts.assertEquals(
      (await allHostile.authorize('Post', 'EDIT')(verdict.auth))?.headers,
      {},
    );
  });

  it('challengeFor builds each form for a framework of your own', () => {
    const core = make([{ url: MCP, scopes: ['posts:read'] }]);
    const at = { path: '/mcp/tools' };
    asserts.assertStrictEquals(
      core.challengeFor(at, { error: 'invalid_token' }),
      `Bearer ${META}, scope="posts:read", error="invalid_token", Basic, ApiKey`,
    );
    asserts.assertStrictEquals(
      core.challengeFor(at, {
        error: 'insufficient_scope',
        scopes: ['posts:write'],
      }),
      `Bearer error="insufficient_scope", scope="posts:write", ${META}`,
    );
    asserts.assertStrictEquals(
      core.challengeFor({ path: '/x' }, { error: 'invalid_token' }),
      core.challenge,
    );
  });
});
