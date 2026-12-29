/**
 * @fileoverview {@link RapidFinishContext} — the `ctx` an `app.onFinish` hook
 * gets.
 *
 * @module
 */

import type { RapidContextState } from './context/State.ts';
import type { RapidFinishHTTPContext } from './FinishHTTPContext.ts';
import type { RapidFinishSOCKETContext } from './FinishSOCKETContext.ts';

/**
 * A `RapidContext` whose reply is read-only, narrowed on `ctx.type` like it.
 * See {@link RapidFinishReply} for what that covers.
 */
export type RapidFinishContext<
  S extends RapidContextState = RapidContextState,
> =
  | RapidFinishHTTPContext<S>
  | RapidFinishSOCKETContext<S>;
