import type { JWEEncryption } from './JWEEncryption.ts';

/**
 * Protected header of a compact JWE. A header read from a token may carry
 * other members, which are kept as they are.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc7516#section-4.1} RFC 7516 §4.1
 */
export type JWEHeader = {
  /** Key management algorithm. Only direct encryption is supported. */
  alg: 'dir';
  /** Content encryption algorithm. */
  enc: JWEEncryption;
  /** Key ID, for picking the decryption key. */
  kid?: string;
  /** Media type of the whole JWE. */
  typ?: string;
  /** Media type of the plaintext. */
  cty?: string;
  /** Any other header member. */
  [member: string]: unknown;
};
