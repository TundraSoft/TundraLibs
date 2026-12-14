/**
 * @fileoverview Tests for JWKS-backed OIDC `id_token` verification:
 * real WebCrypto signing, multi-issuer support, algorithm pinning,
 * claim checks, key rotation, availability policies, and response caps.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { issueJWT } from '@tundralibs/crypt/JWT';
import { PactError } from '../errors/mod.ts';
import { IdTokenVerifier } from './IdTokenVerifier.ts';

type KeyBundle = {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: Record<string, unknown>;
};

async function makeEcKey(
  kid: string,
  extra: Record<string, unknown> = {},
): Promise<KeyBundle> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    kid,
    privateKey: pair.privateKey,
    publicJwk: { ...jwk, kid, use: 'sig', alg: 'ES256', ...extra },
  };
}

const KEY_A = await makeEcKey('kid-a');
const KEY_B = await makeEcKey('kid-b');
const JWKS_URI = 'https://idp.example.dev/.well-known/jwks.json';

function jwksFetch(
  responder: (url: string) => Response | Promise<Response>,
): () => typeof globalThis.fetch {
  return () =>
    ((input: RequestInfo | URL) =>
      Promise.resolve(responder(String(input)))) as typeof globalThis.fetch;
}

async function signToken(
  key: KeyBundle,
  claims: Record<string, unknown> = {},
  kid = key.kid,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return await issueJWT(
    'ES256',
    {
      sub: 'user-1',
      iss: 'https://idp.example.dev',
      aud: 'client-1',
      exp: now + 300,
      nonce: 'n-1',
      ...claims,
    },
    key.privateKey,
    { kid },
  );
}

async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  const error = await asserts.assertRejects(() => p, PactError);
  asserts.assertStrictEquals(error.code, code);
}

describe('IdTokenVerifier', () => {
  it('should verify a signed id_token against JWKS, cache the key set, and accept multi-value issuer', async () => {
    let fetches = 0;
    const verifier = new IdTokenVerifier(
      'google',
      jwksFetch(() => {
        fetches++;
        return new Response(JSON.stringify({ keys: [KEY_A.publicJwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
      { policy: 'REQUIRED' },
    );
    const issuers = ['https://accounts.google.com', 'accounts.google.com'];
    for (const iss of issuers) {
      const token = await signToken(KEY_A, { iss });
      const payload = await verifier.verify(token, {
        jwksUri: JWKS_URI,
        issuer: issuers,
        audience: 'client-1',
        nonce: 'n-1',
      });
      asserts.assertStrictEquals(payload.sub, 'user-1');
      asserts.assertStrictEquals(payload.iss, iss);
    }
    asserts.assertStrictEquals(fetches, 1, 'JWKS should be cached within TTL');
  });

  it('should refresh the JWKS on an unknown kid (key rotation)', async () => {
    let fetches = 0;
    const verifier = new IdTokenVerifier(
      'sso',
      jwksFetch(() => {
        fetches++;
        const keys = fetches === 1
          ? [KEY_A.publicJwk]
          : [KEY_A.publicJwk, KEY_B.publicJwk];
        return new Response(JSON.stringify({ keys }), { status: 200 });
      }),
      { policy: 'REQUIRED' },
    );
    const ctx = {
      jwksUri: JWKS_URI,
      issuer: 'https://idp.example.dev',
      audience: 'client-1',
      nonce: 'n-1',
    };
    await verifier.verify(await signToken(KEY_A), ctx);
    const rotated = await verifier.verify(await signToken(KEY_B), ctx);
    asserts.assertStrictEquals(rotated.sub, 'user-1');
    asserts.assertStrictEquals(fetches, 2);
  });

  it('should reject bad signatures, disallowed JWKS algs, and claim mismatches under both policies', async () => {
    const hsKey = {
      kty: 'oct',
      k: 'c2VjcmV0',
      kid: 'hs-1',
      use: 'sig',
      alg: 'HS256',
    };
    for (const policy of ['PREFERRED', 'REQUIRED'] as const) {
      const verifier = new IdTokenVerifier(
        'sso',
        jwksFetch(() =>
          new Response(JSON.stringify({ keys: [KEY_A.publicJwk, hsKey] }), {
            status: 200,
          })
        ),
        { policy },
      );
      const ctx = {
        jwksUri: JWKS_URI,
        issuer: 'https://idp.example.dev',
        audience: 'client-1',
        nonce: 'n-1',
      };
      const now = Math.floor(Date.now() / 1000);
      // Forged signature signed by KEY_B but claiming KEY_A's kid.
      const forged = await signToken(KEY_B, {}, KEY_A.kid);
      // Symmetric HS256 token pointing at a symmetric JWKS entry.
      const hsToken = await issueJWT(
        'HS256',
        {
          sub: 'u',
          iss: ctx.issuer,
          aud: ctx.audience,
          exp: now + 300,
          nonce: 'n-1',
        },
        'secret-secret-secret-secret-32ch',
        { kid: 'hs-1' },
      );
      const badTokens = [
        forged,
        hsToken,
        await signToken(KEY_A, { iss: 'https://evil.example' }),
        await signToken(KEY_A, { aud: 'other-client' }),
        await signToken(KEY_A, { aud: ['client-1', 'other'] }), // missing azp
        await signToken(KEY_A, { aud: ['client-1', 'other'], azp: 'other' }),
        await signToken(KEY_A, { exp: now - 120 }),
        await signToken(KEY_A, { nbf: now + 120 }),
        await signToken(KEY_A, { nonce: 'wrong-nonce' }),
      ];
      for (const token of badTokens) {
        await expectCode(verifier.verify(token, ctx), 'OAUTH_IDTOKEN_INVALID');
      }
      // Missing or malformed id_token is OAUTH_PROFILE_FAILED.
      await expectCode(verifier.verify(undefined, ctx), 'OAUTH_PROFILE_FAILED');
      await expectCode(
        verifier.verify('not-a-jwt', ctx),
        'OAUTH_PROFILE_FAILED',
      );
    }
  });

  it('should degrade under PREFERRED (still checking claims) and fail under REQUIRED when JWKS is unavailable or oversized', async () => {
    const token = await signToken(KEY_A);
    const badNonce = await signToken(KEY_A, { nonce: 'wrong' });
    const ctx = {
      jwksUri: JWKS_URI,
      issuer: 'https://idp.example.dev',
      audience: 'client-1',
      nonce: 'n-1',
    };
    const reasons: string[] = [];
    const degraded = new IdTokenVerifier(
      'sso',
      jwksFetch(() => new Response('down', { status: 503 })),
      { policy: 'PREFERRED', onDegraded: (r) => reasons.push(r) },
    );
    const payload = await degraded.verify(token, ctx);
    asserts.assertStrictEquals(payload.sub, 'user-1');
    asserts.assertStrictEquals(reasons.length, 1);
    // Claims still enforce on the degraded path.
    await expectCode(degraded.verify(badNonce, ctx), 'OAUTH_IDTOKEN_INVALID');

    const strictDown = new IdTokenVerifier(
      'sso',
      jwksFetch(() => new Response('down', { status: 503 })),
      { policy: 'REQUIRED' },
    );
    await expectCode(strictDown.verify(token, ctx), 'OAUTH_JWKS_UNAVAILABLE');
    // Missing or non-https JWKS URI fails under REQUIRED.
    await expectCode(
      strictDown.verify(token, { ...ctx, jwksUri: undefined }),
      'OAUTH_JWKS_UNAVAILABLE',
    );
    await expectCode(
      strictDown.verify(token, { ...ctx, jwksUri: 'http://idp.example.dev/k' }),
      'OAUTH_JWKS_UNAVAILABLE',
    );
    // Oversized JWKS response is rejected by both content-length and stream cap.
    const huge = new IdTokenVerifier(
      'sso',
      jwksFetch(() =>
        new Response('x'.repeat(300_000), {
          status: 200,
          headers: { 'content-length': '300000' },
        })
      ),
      { policy: 'REQUIRED' },
    );
    await expectCode(huge.verify(token, ctx), 'OAUTH_JWKS_UNAVAILABLE');
  });
});
