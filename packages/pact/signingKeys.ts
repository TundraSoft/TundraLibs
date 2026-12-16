/**
 * @fileoverview Public-key request signing: the registration check that
 * turns a caller's JWK into the public key pact stores, and the check of a
 * SIGNATURE credential against a stored key. Key inspection, import, and
 * verification are crypt's; the algorithm always comes from the stored key.
 *
 * @module
 */
import {
  describeKey,
  type ECCurve,
  type ECHashAlgorithm,
  importSigningKey,
  type KeyShape,
  type RSAHashAlgorithm,
  verifyEC,
  verifyEd25519,
  verifyRSA,
} from '@tundralibs/crypt/sign';
import { PactError } from './errors/mod.ts';
import type {
  PactRequestSigningAlgorithm,
  PactStoredSigningKey,
} from './types/mod.ts';

/** What each algorithm needs from a key, as crypt names it. */
const SIGNING_ALGORITHMS: Readonly<
  Record<
    PactRequestSigningAlgorithm,
    | { readonly family: 'Ed25519' }
    | {
      readonly family: 'EC';
      readonly curve: ECCurve;
      readonly hash: ECHashAlgorithm;
    }
    | {
      readonly family: 'RSA';
      readonly scheme: 'PKCS1' | 'PSS';
      readonly hash: RSAHashAlgorithm;
    }
  >
> = {
  EdDSA: { family: 'Ed25519' },
  ES256: { family: 'EC', curve: 'P-256', hash: 'SHA-256' },
  ES384: { family: 'EC', curve: 'P-384', hash: 'SHA-384' },
  ES512: { family: 'EC', curve: 'P-521', hash: 'SHA-512' },
  RS256: { family: 'RSA', scheme: 'PKCS1', hash: 'SHA-256' },
  PS256: { family: 'RSA', scheme: 'PSS', hash: 'SHA-256' },
};

/** JWK members only a private or symmetric key carries (RFC 7518 §6). */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'k'] as const;

/** Smallest RSA modulus accepted at registration, in bits. */
const MIN_RSA_BITS = 2048;

/** The key an algorithm needs, for error messages. */
function needs(
  spec: (typeof SIGNING_ALGORITHMS)[PactRequestSigningAlgorithm],
): string {
  return spec.family === 'EC'
    ? `an EC ${spec.curve} key`
    : `an ${spec.family} key`;
}

/** Whether `algorithm` is one pact verifies with (untyped callers included). */
function isSigningAlgorithm(
  algorithm: unknown,
): algorithm is PactRequestSigningAlgorithm {
  return typeof algorithm === 'string' &&
    Object.hasOwn(SIGNING_ALGORITHMS, algorithm);
}

/**
 * Check a public key against `algorithm` and return the JWK JSON to store:
 * the key members only (`kty`, `crv`, `x`, `y`, `n`, `e`), in a fixed order.
 *
 * @throws {PactError} `INVALID_OPTION` for an unknown algorithm, and for a
 *   key that is not a JWK object or JWK JSON, carries a private member,
 *   does not match the algorithm's key type or curve, is RSA under 2048
 *   bits, or that crypt cannot import (including a JWK whose own `alg`,
 *   `use`, or `key_ops` forbids verifying with `algorithm`).
 */
export async function normalizeSigningKey(
  publicKey: JsonWebKey | string,
  algorithm: PactRequestSigningAlgorithm,
): Promise<string> {
  if (!isSigningAlgorithm(algorithm)) {
    throw new PactError('INVALID_OPTION', {
      option: 'algorithm',
      reason: `'${String(algorithm)}' is not a request-signing algorithm`,
    });
  }
  const invalid = (reason: string): never => {
    throw new PactError('INVALID_OPTION', { option: 'publicKey', reason });
  };
  let parsed: unknown = publicKey;
  if (typeof publicKey === 'string') {
    try {
      parsed = JSON.parse(publicKey);
    } catch {
      invalid('not JWK JSON');
    }
  }
  // A plain object only: crypt reads anything else (a CryptoKey) as
  // something other than a JWK.
  const proto = typeof parsed === 'object' && parsed !== null
    ? Object.getPrototypeOf(parsed)
    : undefined;
  if (proto !== Object.prototype && proto !== null) invalid('not a JWK');
  const jwk = parsed as JsonWebKey;
  const member = PRIVATE_MEMBERS.find((m) => jwk[m] !== undefined);
  if (member !== undefined) {
    invalid(`it carries the private member '${member}'`);
  }
  const spec = SIGNING_ALGORITHMS[algorithm];
  let shape: KeyShape | undefined;
  try {
    shape = describeKey(jwk);
  } catch {
    // An unsupported kty or crv is a mismatch like any other.
  }
  if (
    shape?.family !== spec.family ||
    (spec.family === 'EC' && shape.curve !== spec.curve)
  ) {
    invalid(`${algorithm} needs ${needs(spec)}`);
  }
  let imported: CryptoKey;
  try {
    imported = await importSigningKey(jwk, { ...spec, purpose: 'verify' });
  } catch (error) {
    return invalid(
      `crypt cannot import it: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  if (spec.family === 'RSA') {
    const bits = (imported.algorithm as RsaHashedKeyAlgorithm).modulusLength;
    if (!(bits >= MIN_RSA_BITS)) {
      invalid(`RSA keys need at least ${MIN_RSA_BITS} bits, got ${bits}`);
    }
    return JSON.stringify({ kty: 'RSA', n: jwk.n, e: jwk.e });
  }
  return JSON.stringify(
    spec.family === 'EC'
      ? { kty: 'EC', crv: jwk.crv, x: jwk.x, y: jwk.y }
      : { kty: 'OKP', crv: 'Ed25519', x: jwk.x },
  );
}

/**
 * Verify `signature` over `payload` with a stored signing key, under the
 * stored algorithm. Every fault (a corrupt stored key, an unknown stored
 * algorithm, malformed signature material) returns `false`.
 */
export async function verifyRequestSignature(
  key: Pick<PactStoredSigningKey, 'publicKey' | 'algorithm'>,
  payload: string,
  signature: string,
): Promise<boolean> {
  if (!isSigningAlgorithm(key.algorithm)) return false;
  const spec = SIGNING_ALGORITHMS[key.algorithm];
  try {
    const parsed: unknown = JSON.parse(key.publicKey);
    if (typeof parsed !== 'object' || parsed === null) return false;
    const jwk = parsed as JsonWebKey;
    switch (spec.family) {
      case 'Ed25519':
        return await verifyEd25519(payload, signature, jwk);
      case 'EC':
        return await verifyEC(payload, signature, jwk, {
          curve: spec.curve,
          hashAlgorithm: spec.hash,
        });
      default:
        return await verifyRSA(payload, signature, jwk, {
          scheme: spec.scheme,
          hashAlgorithm: spec.hash,
        });
    }
  } catch {
    return false;
  }
}
