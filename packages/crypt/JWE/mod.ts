/**
 * @fileoverview JWE module exports.
 *
 * Compact-serialization JWE (RFC 7516) with direct encryption (`alg: 'dir'`)
 * and AES-GCM content encryption.
 *
 * @module
 *
 * @example
 * ```typescript
 * import { decryptJWE, encryptJWE } from '@tundralibs/crypt/JWE';
 *
 * const key = crypto.getRandomValues(new Uint8Array(32));
 * const jwe = await encryptJWE('hello', key, { enc: 'A256GCM' });
 * const { plaintext } = await decryptJWE(jwe, key, { encryptions: ['A256GCM'] });
 * ```
 */

export { decryptJWE } from './decrypt.ts';
export { encryptJWE } from './encrypt.ts';
export {
  JWEError,
  type JWEErrorMeta,
  type JWEErrorReason,
  JWEErrorReasons,
} from './errors/mod.ts';
export { decodeJWEHeader } from './helpers.ts';
export type {
  JWEDecryptOptions,
  JWEDecryptResult,
  JWEEncryption,
  JWEEncryptOptions,
  JWEHeader,
} from './types/mod.ts';
