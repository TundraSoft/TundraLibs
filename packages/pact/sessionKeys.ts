/**
 * @fileoverview The key ring behind `session.signing`: each configured
 * public key turned into its public JWK with a `kid` (the RFC 7638
 * thumbprint unless one is configured), and the current pair proven to
 * sign and verify before a session token rests on it.
 *
 * @module
 */
import { decodeBase64, decodeHex, encodeBase64Url } from '@std/encoding';
import { sha256 } from '@tundralibs/crypt/digest';
import { issueJWT, type SigningKey, verifyJWT } from '@tundralibs/crypt/JWT';
import { PactError } from './errors/mod.ts';
import type { PactOptions, PactSessionSigningAlgorithm } from './types/mod.ts';

type SessionSigning = NonNullable<
  NonNullable<PactOptions['session']>['signing']
>;

/** One verification key: its pinned algorithm and its published JWK. */
export type SessionKey = {
  kid: string;
  algorithm: PactSessionSigningAlgorithm;
  jwk: JsonWebKey & {
    kid: string;
    alg: PactSessionSigningAlgorithm;
    use: 'sig';
  };
};

type KeyType = 'RSA' | 'EC' | 'OKP';

/** RFC 7638 required members per key type, in lexicographic order. */
const THUMBPRINT_MEMBERS: Record<KeyType, readonly (keyof JsonWebKey)[]> = {
  RSA: ['e', 'kty', 'n'],
  EC: ['crv', 'kty', 'x', 'y'],
  OKP: ['crv', 'kty', 'x'],
};

/** The key each algorithm takes, and its Web Crypto import parameters. */
const KEY_SHAPES: Record<
  PactSessionSigningAlgorithm,
  {
    kty: KeyType;
    crv?: string;
    params: RsaHashedImportParams | EcKeyImportParams | Algorithm;
  }
> = {
  RS256: { kty: 'RSA', params: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } },
  RS384: { kty: 'RSA', params: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' } },
  RS512: { kty: 'RSA', params: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' } },
  PS256: { kty: 'RSA', params: { name: 'RSA-PSS', hash: 'SHA-256' } },
  PS384: { kty: 'RSA', params: { name: 'RSA-PSS', hash: 'SHA-384' } },
  PS512: { kty: 'RSA', params: { name: 'RSA-PSS', hash: 'SHA-512' } },
  ES256: {
    kty: 'EC',
    crv: 'P-256',
    params: { name: 'ECDSA', namedCurve: 'P-256' },
  },
  ES384: {
    kty: 'EC',
    crv: 'P-384',
    params: { name: 'ECDSA', namedCurve: 'P-384' },
  },
  ES512: {
    kty: 'EC',
    crv: 'P-521',
    params: { name: 'ECDSA', namedCurve: 'P-521' },
  },
  EdDSA: { kty: 'OKP', crv: 'Ed25519', params: { name: 'Ed25519' } },
};

const PEM_ARMOUR = /-----(BEGIN|END) PUBLIC KEY-----/g;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The RFC 7638 members of `jwk` for `kty`, in thumbprint order. */
const pick = (jwk: JsonWebKey, kty: KeyType): JsonWebKey =>
  Object.fromEntries(THUMBPRINT_MEMBERS[kty].map((name) => [name, jwk[name]]));

/**
 * Shape check for `session.signing`, synchronous so a malformed option
 * fails at construction; key material is checked by
 * {@link loadSessionKeys}.
 */
export function validateSessionSigning(signing: SessionSigning): void {
  if (!isObject(signing)) {
    throw new PactError('INVALID_OPTION', {
      option: 'session.signing',
      reason: 'must be an object',
    });
  }
  validateEntry('session.signing', signing, ['privateKey', 'publicKey']);
  const previous: unknown = signing.previous;
  if (previous === undefined) return;
  if (!Array.isArray(previous)) {
    throw new PactError('INVALID_OPTION', {
      option: 'session.signing.previous',
      reason: 'must be an array',
    });
  }
  previous.forEach((entry: unknown, i) => {
    const option = `session.signing.previous[${i}]`;
    if (!isObject(entry)) {
      throw new PactError('INVALID_OPTION', {
        option,
        reason: 'must be an object',
      });
    }
    validateEntry(option, entry, ['publicKey']);
  });
}

function validateEntry(
  option: string,
  entry: Record<string, unknown>,
  keys: readonly string[],
): void {
  const { algorithm, kid } = entry;
  if (typeof algorithm !== 'string' || !Object.hasOwn(KEY_SHAPES, algorithm)) {
    throw new PactError('INVALID_OPTION', {
      option: `${option}.algorithm`,
      reason: `must be one of ${Object.keys(KEY_SHAPES).join(', ')}`,
    });
  }
  for (const name of keys) {
    const key = entry[name];
    if (!(typeof key === 'string' ? key.length > 0 : isObject(key))) {
      throw new PactError('INVALID_OPTION', {
        option: `${option}.${name}`,
        reason: 'must be a PEM string, a CryptoKey or a JWK',
      });
    }
  }
  if (kid !== undefined && (typeof kid !== 'string' || kid.length === 0)) {
    throw new PactError('INVALID_OPTION', {
      option: `${option}.kid`,
      reason: 'must be a non-empty string',
    });
  }
}

/**
 * Load the key ring, current key first. Each public key becomes its
 * public JWK, and the current pair signs and verifies a probe token, so a
 * key that does not load, does not fit its algorithm, or is not the other
 * half of its pair fails here as `INVALID_OPTION` instead of rejecting
 * every token later.
 */
export async function loadSessionKeys(
  signing: SessionSigning,
): Promise<SessionKey[]> {
  const ring: SessionKey[] = [];
  const entries = [signing, ...(signing.previous ?? [])];
  for (const [i, entry] of entries.entries()) {
    const option = i === 0
      ? 'session.signing'
      : `session.signing.previous[${i - 1}]`;
    const members = await publicMembers(
      entry.publicKey,
      entry.algorithm,
      `${option}.publicKey`,
    );
    const kid = entry.kid ??
      encodeBase64Url(decodeHex(await sha256(JSON.stringify(members))));
    if (ring.some((key) => key.kid === kid)) {
      throw new PactError('INVALID_OPTION', {
        option: `${option}.kid`,
        reason: `'${kid}' is already the kid of another configured key`,
      });
    }
    ring.push({
      kid,
      algorithm: entry.algorithm,
      jwk: { ...members, kid, alg: entry.algorithm, use: 'sig' },
    });
  }
  try {
    const probe = await issueJWT(signing.algorithm, {}, signing.privateKey);
    await verifyJWT(probe, ring[0].jwk, { algorithm: signing.algorithm });
  } catch (error) {
    throw new PactError(
      'INVALID_OPTION',
      {
        option: 'session.signing.privateKey',
        reason: `must be the ${signing.algorithm} private key for publicKey`,
      },
      error instanceof Error ? error : undefined,
    );
  }
  return ring;
}

/**
 * The public JWK members of `key`, in RFC 7638 order so the result is
 * also the thumbprint input. Web Crypto parses the key: a PEM must be
 * SPKI, and a key it will not import, a private key, or a key of another
 * type than `algorithm` takes is refused.
 */
async function publicMembers(
  key: SigningKey,
  algorithm: PactSessionSigningAlgorithm,
  option: string,
): Promise<JsonWebKey> {
  const shape = KEY_SHAPES[algorithm];
  try {
    let imported: CryptoKey;
    if (typeof key === 'string') {
      const der = decodeBase64(key.replace(PEM_ARMOUR, '').replace(/\s/g, ''));
      imported = await crypto.subtle.importKey(
        'spki',
        der as BufferSource,
        shape.params,
        true,
        ['verify'],
      );
    } else if ('kty' in key) {
      if (key.d !== undefined) throw new Error("the JWK carries 'd'");
      imported = await crypto.subtle.importKey(
        'jwk',
        pick(key, shape.kty),
        shape.params,
        true,
        ['verify'],
      );
    } else {
      imported = key as CryptoKey;
    }
    if (imported.type !== 'public') {
      throw new Error(`the CryptoKey is a '${imported.type}' key`);
    }
    const jwk = await crypto.subtle.exportKey('jwk', imported);
    if (jwk.kty !== shape.kty || jwk.crv !== shape.crv) {
      throw new Error(`the key has kty '${jwk.kty}', crv '${jwk.crv}'`);
    }
    return pick(jwk, shape.kty);
  } catch (error) {
    throw new PactError(
      'INVALID_OPTION',
      { option, reason: `must be a public ${algorithm} key` },
      error instanceof Error ? error : undefined,
    );
  }
}
