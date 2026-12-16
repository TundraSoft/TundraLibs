import type { JWEEncryption } from './JWEEncryption.ts';

/** Options for `decryptJWE`. */
export type JWEDecryptOptions = {
  /**
   * The `enc` values to accept. Required, with no default, so the token
   * cannot choose an algorithm the caller did not expect. An empty list
   * accepts nothing.
   */
  encryptions: readonly JWEEncryption[];
};
