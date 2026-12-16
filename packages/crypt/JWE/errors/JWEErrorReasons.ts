/**
 * @fileoverview Reason codes a {@link JWEError} carries, and their messages.
 *
 * @module
 */

/**
 * Every reason a JWE operation refuses, mapped to the error message. The
 * messages are fixed text: nothing from the token is interpolated.
 */
export const JWEErrorReasons = {
  /** Not a string of five dot-separated parts. */
  INVALID_FORMAT: 'JWE is not a five-part compact serialization',
  /** A part is not unpadded base64url. */
  INVALID_BASE64: 'JWE has a part that is not unpadded base64url',
  /** The header is not a JSON object, or `kid`, `typ` or `cty` is not a string. */
  INVALID_HEADER:
    'JWE protected header is not a JSON object with string kid, typ and cty',
  /** `alg` is not `dir`. */
  UNSUPPORTED_ALG: 'JWE alg is not "dir"',
  /** `enc` is not AES-GCM, or not in the caller's allow-list. */
  UNSUPPORTED_ENC: 'JWE enc is not an accepted AES-GCM encryption',
  /** The header has `crit`; no critical extensions are understood. */
  UNSUPPORTED_CRIT: 'JWE header has "crit" and no extensions are supported',
  /** The header has `zip`; compression is not supported. */
  UNSUPPORTED_ZIP: 'JWE header has "zip" and compression is not supported',
  /** The encrypted-key part is not empty, as `dir` requires. */
  INVALID_ENCRYPTED_KEY: 'JWE encrypted key must be empty for alg "dir"',
  /** The initialization vector is not 12 bytes. */
  INVALID_IV: 'JWE initialization vector is not 96 bits',
  /** The authentication tag is not 16 bytes. */
  INVALID_TAG: 'JWE authentication tag is not 128 bits',
  /** The key does not fit the `enc` or the operation. */
  INVALID_KEY:
    'JWE key is not raw bytes or an AES-GCM CryptoKey that fits the enc and the operation',
  /** The runtime refused the key size, such as 192-bit AES in Chromium. */
  UNSUPPORTED_RUNTIME: 'This runtime refused the AES key size the enc needs',
  /** The authentication tag did not verify: wrong key or altered token. */
  DECRYPTION_FAILED: 'JWE authentication failed',
};

/** Union of every {@link JWEErrorReasons} key. */
export type JWEErrorReason = keyof typeof JWEErrorReasons;
