/**
 * @fileoverview {@link RapidAccessReportRow} — one line of the access
 * audit: what an action is and what `access` it declares, if any.
 *
 * @module
 */

/** One action as the access audit lists it. */
export type RapidAccessReportRow = {
  /** `HTTP` route or `SOCKET` command. */
  kind: 'HTTP' | 'SOCKET';
  /** `METHOD /path` or the command. */
  action: string;
  /** The declared string as written; absent means public (undeclared). */
  access?: string;
  /** A cached route's policy, `'<seconds>s'` plus each key binder's source (`+query`); absent when uncached. */
  cache?: string;
};
