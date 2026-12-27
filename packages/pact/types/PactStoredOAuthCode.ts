/**
 * An authorization code: what one person approved for one client. Keyed by
 * the sha-256 of the code; the raw code is never stored.
 */
export type PactStoredOAuthCode = {
  /** sha-256 of the code: the lookup key. */
  readonly id: string;
  /** The server that issued it; no other one accepts it. */
  readonly issuer: string;
  readonly clientId: string;
  readonly userId: string;
  /** The address the code was sent to. */
  readonly redirectUri: string;
  readonly resource: string;
  /** What the person approved, `offline_access` included. */
  readonly scopes: readonly string[];
  /** The PKCE S256 challenge. */
  readonly codeChallenge: string;
  /** Whether the exchange also issues a refresh token. */
  readonly refresh: boolean;
  /** Absolute expiry, 60 seconds after the approval. */
  readonly expiresAt: Date;
  /** App-owned bag, copied to the connection and its access tokens. */
  readonly metadata?: Readonly<Record<string, unknown>>;
};
