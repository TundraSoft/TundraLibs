/**
 * @fileoverview Compact JWE encryption with `alg: 'dir'` and AES-GCM.
 *
 * @module
 */

import { encodeBase64Url } from '@std/encoding';
import { JWEError } from './errors/mod.ts';
import type { JWEEncryptOptions, JWEHeader } from './types/mod.ts';
import { contentKey, isEncryption, IV_BYTES, TAG_BYTES } from './helpers.ts';

const ENCODER = new TextEncoder();

/**
 * Encrypt `plaintext` into a compact JWE (RFC 7516) using direct encryption:
 * `key` is the AES-GCM content key itself.
 *
 * The result is `header..iv.ciphertext.tag`. The protected header is
 * `{ alg: 'dir', enc, kid?, typ?, cty? }`, with unset members left out, and
 * its encoded form is the additional authenticated data, so any change to it
 * fails decryption. Each call draws a fresh random 96-bit IV.
 *
 * @param plaintext - Content to encrypt; a string is encoded as UTF-8
 * @param key - 16, 24 or 32 raw bytes for `A128GCM`, `A192GCM` or `A256GCM`,
 *   or an AES-GCM `CryptoKey` of that length with the `encrypt` usage
 * @param options - `enc` and the optional `kid`, `typ` and `cty` header members
 * @returns The compact JWE
 *
 * @throws {JWEError} UNSUPPORTED_ENC when `options.enc` is not an AES-GCM
 *   encryption.
 * @throws {JWEError} INVALID_KEY when `key` does not fit `options.enc` or
 *   cannot encrypt.
 * @throws {JWEError} UNSUPPORTED_RUNTIME when the runtime refuses the key
 *   size, as Chromium does for 192-bit AES.
 *
 * @example
 * ```ts
 * const key = crypto.getRandomValues(new Uint8Array(32));
 * const jwe = await encryptJWE('secret', key, { enc: 'A256GCM', kid: 'k1' });
 * ```
 */
export async function encryptJWE(
  plaintext: string | Uint8Array,
  key: Uint8Array | CryptoKey,
  options: JWEEncryptOptions,
): Promise<string> {
  const { enc, kid, typ, cty } = options;
  if (!isEncryption(enc)) throw new JWEError('UNSUPPORTED_ENC');
  const cryptoKey = await contentKey(key, enc, 'encrypt');

  // JSON.stringify drops the members left undefined.
  const header: JWEHeader = { alg: 'dir', enc, kid, typ, cty };
  const protectedHeader = encodeBase64Url(
    ENCODER.encode(JSON.stringify(header)),
  );

  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: ENCODER.encode(protectedHeader),
        tagLength: TAG_BYTES * 8,
      },
      cryptoKey,
      (typeof plaintext === 'string'
        ? ENCODER.encode(plaintext)
        : plaintext) as BufferSource,
    ),
  );
  const ciphertext = sealed.subarray(0, sealed.length - TAG_BYTES);
  const tag = sealed.subarray(sealed.length - TAG_BYTES);
  return `${protectedHeader}..${encodeBase64Url(iv)}.${
    encodeBase64Url(ciphertext)
  }.${encodeBase64Url(tag)}`;
}
