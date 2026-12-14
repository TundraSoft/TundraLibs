/**
 * Explicit `https://` endpoints for a `CUSTOM` plain-OAuth2 provider
 * (no OIDC discovery).
 */
export type PactOAuthEndpoints = {
  /** Authorization redirect endpoint (`https://`). */
  authorization: string;
  /** Authorization-code exchange endpoint (`https://`). */
  token: string;
  /** Profile / userinfo endpoint (`https://`). */
  userinfo: string;
};
