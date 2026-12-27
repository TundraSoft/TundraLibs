/**
 * An OAuth access token: what one connected client may do for one person,
 * at one address. Keyed by the sha-256 of the token, like a session; the
 * raw token is never stored.
 */
export type PactStoredAccessToken = {
  /** sha-256 of the token: the lookup key, and the id of its principal. */
  readonly id: string;
  /** The sign-in this token came from. */
  readonly connectionId: string;
  /** The person the client acts for. */
  readonly userId: string;
  /** The OAuth client that holds the token. */
  readonly clientId: string;
  /** The address the token is for (RFC 8707); accepted nowhere else. */
  readonly resource: string;
  /** The scopes the person approved. pact does not read them. */
  readonly scopes: readonly string[];
  /** Absolute expiry. */
  readonly expiresAt: Date;
  /**
   * Serialized per-module grants (see `serializeGrants`): what this token
   * may do, within what the person may do (see `PactOptions.ownerLimit`).
   * Absent or empty means nothing is allowed.
   */
  readonly grants?: string;
  /** App-owned bag, copied onto the principal. */
  readonly metadata?: Readonly<Record<string, unknown>>;
};
