import type { JWEHeader } from './JWEHeader.ts';

/** What `decryptJWE` returns once the authentication tag has verified. */
export type JWEDecryptResult = {
  /** The decrypted content. Decode it with `TextDecoder` for text. */
  plaintext: Uint8Array;
  /** The protected header, now authenticated. */
  header: JWEHeader;
};
