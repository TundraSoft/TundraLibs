/**
 * A single-use magic-link (or 6-digit email-OTP) verification record —
 * keyed by the sha-256 of the raw token (or of the identifier for
 * `kind: 'CODE'`). Stored wherever the application chooses (Redis/KV with
 * TTL, SQL table, etc.) via `saveMagicLink` and atomically returned and
 * deleted via `consumeMagicLink`.
 */
export type PactStoredMagicLink = {
  /** sha-256 of the token (or identifier key for codes) — the lookup key. */
  readonly id: string;
  /** The identifier (typically email) being authenticated. */
  readonly identifier: string;
  /** Absolute expiry of the window. */
  readonly expiresAt: Date;
  /**
   * Code-kind magic link only: sha-256 of `<identifier>:<code>`. The
   * record's `id` is derived from the identifier, so a new code replaces
   * the previous one.
   */
  readonly code?: string;
  /** Code-kind only: wrong guesses spent on this code so far. */
  readonly attempts?: number;
  /** Optional application context carried through to verification. */
  readonly metadata?: Readonly<Record<string, unknown>>;
};
