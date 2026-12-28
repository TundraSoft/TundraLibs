/**
 * @fileoverview {@link RapidAccessReportRow} — one line of the access
 * audit: what an action is and what `access` it declares, if any.
 *
 * @module
 */

/** One action as the access audit lists it. */
export type RapidAccessReportRow = {
  /** `HTTP` route, `SOCKET` command, or `TOOL` or `PROMPT` of an `mcp()` address. */
  kind: 'HTTP' | 'SOCKET' | 'TOOL' | 'PROMPT';
  /** `METHOD /path`, the command, or `/path name` for a tool or prompt. */
  action: string;
  /** The declared string as written; absent means public (undeclared). */
  access?: string;
  /** A cached route's policy, `'<seconds>s'` plus each key binder's source (`+query`); absent when uncached. */
  cache?: string;
};
