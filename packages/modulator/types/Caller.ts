/**
 * @fileoverview {@link ModuleCaller} — who a module acts for.
 *
 * @module
 */

/** Who is acting. An app builds one from its own sign-in. */
export type ModuleCaller = {
  /** The user, partner or service. */
  readonly id: string;
  /** Matched exactly against an access point's `permission`. */
  readonly permissions: readonly string[];
  /** The app the caller came through, for audit trails. */
  readonly app?: string;
  /** Whose data the caller may see, in an app that serves several. */
  readonly tenant?: string;
  /** A BCP 47 language tag, `en-GB`. */
  readonly locale?: string;
  /** An IANA time zone, `Asia/Kolkata`. */
  readonly timeZone?: string;
};
