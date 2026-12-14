import type { PactOAuthTokens } from './PactOAuthTokens.ts';

/**
 * Normalized identity from a completed OAuth flow — delivered on EVERY
 * OAuth login so the application can sync changed claims. `raw` is the
 * unmodified provider payload for anything the normalizer drops;
 * `idTokenClaims` carries the verified `id_token` payload whenever an
 * `id_token` was verified during the callback.
 */
export type PactOAuthProfile = {
  /** The configured instance name that produced this profile. */
  readonly provider: string;
  /** Provider-scoped subject id. */
  readonly id: string;
  readonly email?: string;
  readonly emailVerified?: boolean;
  readonly name?: string;
  readonly avatar?: string;
  readonly raw: Record<string, unknown>;
  /**
   * Verified `id_token` claims when an OIDC `id_token` was present and
   * checked (e.g. Microsoft `tid`, `xms_edov`, `preferred_username`, or
   * Google Workspace `hd`). Under `idToken: 'PREFERRED'`, if the JWKS
   * was unreachable, these are the claim-validated decoded claims.
   */
  readonly idTokenClaims?: Readonly<Record<string, unknown>>;
  readonly tokens: PactOAuthTokens;
};
