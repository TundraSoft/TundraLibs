/**
 * One client connected to one person: what a "connected apps" page lists.
 * Its access tokens carry its `id` as their `connectionId`.
 */
export type PactStoredOAuthConnection = {
  /** Safe to show and to log: nothing can be done with it. */
  readonly id: string;
  /** The server that issued it; no other one accepts it. */
  readonly issuer: string;
  readonly clientId: string;
  readonly userId: string;
  readonly resource: string;
  /** What the person approved, `offline_access` included. */
  readonly scopes: readonly string[];
  /** sha-256 of the refresh token, `null` when none was issued. */
  readonly refreshHash: string | null;
  /** sha-256 of the refresh token before it. */
  readonly previousRefreshHash: string | null;
  /** When the client last got a token. */
  readonly rotatedAt: Date;
  /** When the connection ends unless the client refreshes. */
  readonly expiresAt: Date;
  /** App-owned bag, copied to every access token. */
  readonly metadata?: Readonly<Record<string, unknown>>;
};
