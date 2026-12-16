import type { JWEEncryption } from './JWEEncryption.ts';

/**
 * Options for `encryptJWE`. Each optional member goes into the protected
 * header only when it is set.
 */
export type JWEEncryptOptions = {
  /** Content encryption algorithm; fixes the key length. */
  enc: JWEEncryption;
  /** Key ID (`kid`) for the recipient to pick the key by. */
  kid?: string;
  /** Media type of the whole JWE (`typ`). */
  typ?: string;
  /** Media type of the plaintext (`cty`), such as `'JWT'` for a nested JWT. */
  cty?: string;
};
