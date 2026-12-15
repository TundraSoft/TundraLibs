/**
 * Outcome of `Pact.verifyMagicLink` or `Pact.verifyMagicLinkCode` once a
 * single-use magic link or code has been consumed and validated. Login,
 * signup, invite handling, and session minting (`createSession`) belong
 * to the application.
 */
export type PactVerifiedMagicLink = {
  /** The authenticated identifier (typically email). */
  readonly identifier: string;
  /** Application metadata attached when the link or code was requested. */
  readonly metadata?: Readonly<Record<string, unknown>>;
};
