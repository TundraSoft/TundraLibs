/**
 * Options for building an OIDC RP-Initiated Logout redirect URL via
 * `oauthLogoutUrl`.
 */
export type PactOAuthLogoutOptions = {
  /** Previously issued `id_token` identifying the session to end. */
  idTokenHint?: string;
  /** Registered URL the provider redirects to after sign-out. */
  postLogoutRedirectUri?: string;
  /** Opaque state value echoed back to `postLogoutRedirectUri`. */
  state?: string;
};
