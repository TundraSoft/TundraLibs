/**
 * @fileoverview Per-request marks middlewares leave on the context object
 * for LATER readers in the same request — under symbols, never on
 * `ctx.state` (unsafe under `stateMode: 'SHARE'`). `session()` and
 * `pactAuth` record the session cookie they just issued or cleared so
 * `csrf()` can re-bind its token on the same response; `csrf()` records
 * the token valid for THIS response so the view bag renders it (the
 * request cookie is stale on the response that mints or rotates it). The
 * HTTP transport records a `server.static` hit so `csrf()` leaves no
 * cookie on a file response a CDN should cache.
 *
 * @module
 */

/** The signed session-cookie value issued on this response; `''` on destroy. */
export const SESSION_ISSUED: unique symbol = Symbol('rapid.session.issued');
/** The csrf token valid for this response (issued or confirmed). */
export const CSRF_TOKEN: unique symbol = Symbol('rapid.csrf.token');
/** The prefix of the `server.static` mount that answered this request. */
export const STATIC_SERVED: unique symbol = Symbol('rapid.static.served');

type MarkKey = typeof SESSION_ISSUED | typeof CSRF_TOKEN | typeof STATIC_SERVED;
type Marks = { [K in MarkKey]?: string };

/** Read a mark off the context (`undefined` when the middleware never ran). */
export const markOf = (
  ctx: object,
  key: MarkKey,
): string | undefined => (ctx as Marks)[key];

/** Leave a mark on the context. */
export const mark = (
  ctx: object,
  key: MarkKey,
  value: string,
): void => {
  (ctx as Marks)[key] = value;
};
