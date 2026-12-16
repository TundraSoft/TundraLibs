import type { DigestAlgorithms } from './DigestAlgorithms.ts';

/** Options for digest operations. */
export type DigestOptions = {
  /**
   * The hash algorithm to use.
   * @default 'SHA-256'
   */
  algorithm?: DigestAlgorithms;

  /**
   * The output encoding format. `base64url` is unpadded (RFC 4648 §5).
   * @default 'hex'
   */
  encoding?: 'hex' | 'base64' | 'base64url';
};
