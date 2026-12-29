/**
 * @fileoverview {@link RapidFinishReply} — the reply as an `app.onFinish`
 * hook sees it.
 *
 * @module
 */

import type { RapidContextResponse } from './context/Response.ts';

/**
 * A finished reply, read-only: `ctx.response` in an `app.onFinish` hook.
 *
 * It is the reply itself, not a copy. On a socket its content is the object
 * that is about to be sent, so code that casts this type away does change
 * what the client gets.
 *
 * Read-only covers the reply's own keys, and the keys of `paging` and of
 * `content` and `headers` given as plain objects. A value nested in `content`
 * is `unknown`, bytes stay writable, and a `Headers` object keeps its methods.
 */
export type RapidFinishReply =
  & Readonly<Omit<RapidContextResponse, 'content' | 'headers' | 'paging'>>
  & {
    /** What was answered; see {@link RapidContextResponse}. */
    readonly content:
      | Exclude<RapidContextResponse['content'], Record<string, unknown>>
      | Readonly<Record<string, unknown>>;
    /** The headers the reply set. */
    readonly headers?: Readonly<Record<string, string>> | Headers;
    /** The page, size and total the reply gave. */
    readonly paging?: Readonly<NonNullable<RapidContextResponse['paging']>>;
  };
