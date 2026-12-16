/**
 * @fileoverview Shared JWE plumbing: sizes, the content key, compact parsing,
 * and the public {@link decodeJWEHeader}.
 *
 * @module
 * @internal
 */

import { decodeBase64Url } from '@std/encoding';
import { JWEError } from './errors/mod.ts';
import type { JWEEncryption, JWEHeader } from './types/mod.ts';

/** Key length in bytes for each `enc` (RFC 7518 §5.3). @internal */
export const KEY_BYTES: Readonly<Record<JWEEncryption, number>> = {
  A128GCM: 16,
  A192GCM: 24,
  A256GCM: 32,
};

/** AES-GCM initialization vector length (RFC 7518 §5.3: 96 bits). @internal */
export const IV_BYTES = 12;

/** AES-GCM authentication tag length (RFC 7518 §5.3: 128 bits). @internal */
export const TAG_BYTES = 16;

/** Unpadded base64url (RFC 7515 §2); the decoder alone would accept `=`. */
const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** Header members that must be strings when present. */
const STRING_MEMBERS = ['kid', 'typ', 'cty'] as const;

/** True when `enc` is one of the supported encryptions. @internal */
export const isEncryption = (enc: unknown): enc is JWEEncryption =>
  typeof enc === 'string' && Object.hasOwn(KEY_BYTES, enc);

/**
 * The AES-GCM key for `enc`: raw bytes are imported, a `CryptoKey` is
 * checked and used as-is.
 *
 * @throws {JWEError} INVALID_KEY when raw bytes are not the length `enc`
 *   needs, or a `CryptoKey` is not AES-GCM of that length permitting `usage`.
 * @throws {JWEError} UNSUPPORTED_RUNTIME when the runtime refuses the key
 *   size, as Chromium does for 192-bit AES.
 * @internal
 */
export async function contentKey(
  key: Uint8Array | CryptoKey,
  enc: JWEEncryption,
  usage: 'encrypt' | 'decrypt',
): Promise<CryptoKey> {
  const bytes = KEY_BYTES[enc];
  if (key instanceof Uint8Array) {
    if (key.length !== bytes) throw new JWEError('INVALID_KEY', { enc });
    try {
      return await crypto.subtle.importKey(
        'raw',
        key as BufferSource,
        'AES-GCM',
        false,
        [usage],
      );
    } catch (e) {
      throw new JWEError(
        'UNSUPPORTED_RUNTIME',
        { enc },
        e instanceof Error ? e : undefined,
      );
    }
  }
  const algorithm = (key as Partial<CryptoKey> | null)?.algorithm as
    | Partial<AesKeyAlgorithm>
    | undefined;
  if (
    algorithm?.name !== 'AES-GCM' || algorithm.length !== bytes * 8 ||
    !Array.isArray(key.usages) || !key.usages.includes(usage)
  ) {
    throw new JWEError('INVALID_KEY', { enc });
  }
  return key;
}

/** Decode one base64url part, or throw INVALID_BASE64. @internal */
export function decodePart(part: string): Uint8Array {
  if (BASE64URL.test(part)) {
    try {
      return decodeBase64Url(part);
    } catch {
      // A length the alphabet allows but base64 does not; reported below.
    }
  }
  throw new JWEError('INVALID_BASE64');
}

/**
 * Split a compact JWE and validate its protected header.
 *
 * @throws {JWEError} INVALID_FORMAT, INVALID_BASE64, INVALID_HEADER,
 *   UNSUPPORTED_ALG, UNSUPPORTED_ENC, UNSUPPORTED_CRIT or UNSUPPORTED_ZIP.
 * @internal
 */
export function parseJWE(
  jwe: string,
): { header: JWEHeader; parts: [string, string, string, string, string] } {
  const parts = typeof jwe === 'string' ? jwe.split('.') : [];
  if (parts.length !== 5) throw new JWEError('INVALID_FORMAT');
  let header: unknown;
  const bytes = decodePart(parts[0] as string);
  try {
    // fatal: bytes that are not UTF-8 are a bad header, not U+FFFD.
    header = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
  } catch {
    throw new JWEError('INVALID_HEADER');
  }
  if (header === null || typeof header !== 'object' || Array.isArray(header)) {
    throw new JWEError('INVALID_HEADER');
  }
  const members = header as Record<string, unknown>;
  if (members.alg !== 'dir') throw new JWEError('UNSUPPORTED_ALG');
  if (!isEncryption(members.enc)) throw new JWEError('UNSUPPORTED_ENC');
  // RFC 7516 §4.1.13: an unknown critical extension must be rejected.
  if (Object.hasOwn(members, 'crit')) throw new JWEError('UNSUPPORTED_CRIT');
  if (Object.hasOwn(members, 'zip')) throw new JWEError('UNSUPPORTED_ZIP');
  for (const name of STRING_MEMBERS) {
    if (Object.hasOwn(members, name) && typeof members[name] !== 'string') {
      throw new JWEError('INVALID_HEADER');
    }
  }
  return {
    header: members as JWEHeader,
    parts: parts as [string, string, string, string, string],
  };
}

/**
 * Read the protected header of a compact JWE without decrypting it, to pick
 * the key by `kid` before calling {@link decryptJWE}.
 *
 * The header is unauthenticated until `decryptJWE` succeeds: anyone can
 * write any `kid`. Use it only to choose a key.
 *
 * @param jwe - Compact JWE (`header.encryptedKey.iv.ciphertext.tag`)
 * @returns The protected header
 *
 * @throws {JWEError} INVALID_FORMAT when `jwe` is not five dot-separated parts.
 * @throws {JWEError} INVALID_BASE64 when the header part is not base64url.
 * @throws {JWEError} INVALID_HEADER when the header is not a JSON object, or
 *   its `kid`, `typ` or `cty` is not a string.
 * @throws {JWEError} UNSUPPORTED_ALG when `alg` is not `dir`.
 * @throws {JWEError} UNSUPPORTED_ENC when `enc` is not an AES-GCM encryption.
 * @throws {JWEError} UNSUPPORTED_CRIT when the header has `crit`.
 * @throws {JWEError} UNSUPPORTED_ZIP when the header has `zip`.
 *
 * @example
 * ```ts
 * declare const jwe: string;
 * declare const keys: Map<string, Uint8Array>;
 *
 * const { kid } = decodeJWEHeader(jwe);
 * const key = kid === undefined ? undefined : keys.get(kid);
 * ```
 */
export function decodeJWEHeader(jwe: string): JWEHeader {
  return parseJWE(jwe).header;
}
