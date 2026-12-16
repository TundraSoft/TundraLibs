/**
 * @fileoverview Compact JWE decryption with `alg: 'dir'` and AES-GCM.
 *
 * @module
 */

import { JWEError } from './errors/mod.ts';
import type { JWEDecryptOptions, JWEDecryptResult } from './types/mod.ts';
import {
  contentKey,
  decodePart,
  IV_BYTES,
  parseJWE,
  TAG_BYTES,
} from './helpers.ts';

const ENCODER = new TextEncoder();

/**
 * Decrypt a compact JWE (RFC 7516) that uses direct encryption with AES-GCM,
 * from this module or any other producer.
 *
 * The header's `enc` must be in `options.encryptions`; there is no default,
 * so the token cannot pick an algorithm the caller did not expect. The
 * header is authenticated together with the ciphertext, so a successful
 * return means both are exactly what the key holder produced.
 *
 * @param jwe - Compact JWE (`header..iv.ciphertext.tag`)
 * @param key - 16, 24 or 32 raw bytes, or an AES-GCM `CryptoKey` with the
 *   `decrypt` usage, of the length the header's `enc` needs
 * @param options - The accepted `enc` values
 * @returns The plaintext bytes and the authenticated header
 *
 * @throws {JWEError} INVALID_FORMAT when `jwe` is not five dot-separated parts.
 * @throws {JWEError} INVALID_BASE64 when a part is not unpadded base64url.
 * @throws {JWEError} INVALID_HEADER when the header is not a JSON object, or
 *   its `kid`, `typ` or `cty` is not a string.
 * @throws {JWEError} UNSUPPORTED_ALG when `alg` is not `dir`.
 * @throws {JWEError} UNSUPPORTED_ENC when `enc` is not in
 *   `options.encryptions`.
 * @throws {JWEError} UNSUPPORTED_CRIT when the header has `crit`.
 * @throws {JWEError} UNSUPPORTED_ZIP when the header has `zip`.
 * @throws {JWEError} INVALID_ENCRYPTED_KEY when the encrypted-key part is not
 *   empty.
 * @throws {JWEError} INVALID_IV when the IV is not 12 bytes.
 * @throws {JWEError} INVALID_TAG when the tag is not 16 bytes.
 * @throws {JWEError} INVALID_KEY when `key` does not fit the `enc` or cannot
 *   decrypt.
 * @throws {JWEError} UNSUPPORTED_RUNTIME when the runtime refuses the key
 *   size, as Chromium does for 192-bit AES.
 * @throws {JWEError} DECRYPTION_FAILED when the authentication tag does not
 *   verify: a wrong key, or any altered part.
 *
 * @example
 * ```ts
 * declare const jwe: string;
 * declare const key: Uint8Array;
 *
 * const { plaintext, header } = await decryptJWE(jwe, key, {
 *   encryptions: ['A256GCM'],
 * });
 * console.log(header.kid, new TextDecoder().decode(plaintext));
 * ```
 */
export async function decryptJWE(
  jwe: string,
  key: Uint8Array | CryptoKey,
  options: JWEDecryptOptions,
): Promise<JWEDecryptResult> {
  const { header, parts } = parseJWE(jwe);
  const [protectedHeader, encryptedKey, ivPart, ciphertextPart, tagPart] =
    parts;
  if (!options.encryptions.includes(header.enc)) {
    throw new JWEError('UNSUPPORTED_ENC');
  }
  if (encryptedKey !== '') throw new JWEError('INVALID_ENCRYPTED_KEY');
  const iv = decodePart(ivPart);
  const ciphertext = decodePart(ciphertextPart);
  const tag = decodePart(tagPart);
  if (iv.length !== IV_BYTES) throw new JWEError('INVALID_IV');
  if (tag.length !== TAG_BYTES) throw new JWEError('INVALID_TAG');
  const cryptoKey = await contentKey(key, header.enc, 'decrypt');

  const sealed = new Uint8Array(ciphertext.length + TAG_BYTES);
  sealed.set(ciphertext);
  sealed.set(tag, ciphertext.length);
  try {
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: iv as BufferSource,
        additionalData: ENCODER.encode(protectedHeader),
        tagLength: TAG_BYTES * 8,
      },
      cryptoKey,
      sealed as BufferSource,
    );
    return { plaintext: new Uint8Array(plaintext), header };
  } catch (e) {
    throw new JWEError(
      'DECRYPTION_FAILED',
      undefined,
      e instanceof Error ? e : undefined,
    );
  }
}
