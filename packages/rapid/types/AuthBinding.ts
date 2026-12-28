/**
 * @fileoverview {@link RapidAuthBinding} — the ONE place an application
 * tells rapid how a caller is identified and how an `access` string is
 * judged. rapid never interprets an identity or an access string itself:
 * it runs `authenticate` once per invocation, sets `ctx.auth` from its
 * answer, and hands every declared `access` string to `authorize`.
 *
 * @module
 */

import type { RapidContext } from './Context.ts';

/**
 * What `app.auth({ … })` binds. The binding is auth-platform agnostic:
 * `@tundralibs/pact` ships one (`pactAuth(pact).binding`), a JWT app
 * writes two functions, a test passes a stub.
 */
export type RapidAuthBinding = {
  /**
   * Identify the caller of `ctx`. Runs ONCE per invocation, after the
   * `preAuth` middleware and before everything else; the answer becomes
   * `ctx.auth` (an object), or stays anonymous on `undefined`. A thrown `RapidError` with a 4xx status is a REFUSAL (a
   * presented credential that fails) and answers the request as thrown;
   * any other throw marks the invocation `authFailed`: an action with an
   * `access` string answers 503, one without serves anonymous.
   */
  authenticate(ctx: RapidContext): unknown | Promise<unknown>;
  /**
   * Whether the caller of `ctx` may run an action declaring `access`.
   * The string is the binding's grammar — rapid passes it as written.
   * Called for requests, socket frames and composed parts alike;
   * `false` is a 401 for an anonymous caller, a 403 otherwise.
   */
  authorize(
    ctx: RapidContext,
    access: string,
  ): boolean | Promise<boolean>;
  /**
   * Runs after the invocation's chain completed WITHOUT throwing — the
   * hook a scheme uses to seal the response (an HMAC signature, an
   * encrypted body). A thrown invocation is answered as is.
   */
  finish?(ctx: RapidContext): void | Promise<void>;
  /**
   * Runs on every denial, before the 401 or 403 is thrown and awaited: an
   * audit hook, and the place to set a header the refusal should carry,
   * such as `www-authenticate`. It cannot allow the call. Never runs for
   * an `authorize` that only asks, such as the `openapi()` filter.
   *
   * Return `{ redirect }` to send a page's visitor there instead of showing
   * the error page, as `RapidError`'s `redirect` does. Any other return value
   * is ignored.
   */
  onDenied?(
    ctx: RapidContext,
    access: string,
  ): void | { redirect: string } | Promise<void | { redirect: string }>;
};
