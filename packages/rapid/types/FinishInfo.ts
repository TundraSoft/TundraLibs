/**
 * @fileoverview {@link RapidFinishInfo} — what an `app.onFinish` hook gets.
 *
 * @module
 */

import type { RapidError } from '../errors/mod.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidFinishContext } from './FinishContext.ts';

/** How one HTTP request or socket command ended. */
export type RapidFinishInfo<S extends RapidContextState = RapidContextState> = {
  /**
   * The invocation's context, its reply read-only: the compiler refuses an
   * edit, and setting one throws. The reply is not a copy, see
   * {@link RapidFinishReply}.
   */
  readonly ctx: RapidFinishContext<S>;
  /** The status that was sent; on a socket, the outcome of the command. */
  readonly status: number;
  /**
   * Milliseconds from arrival until the reply was ready, fractions included.
   * A stream or a file is still being sent then.
   */
  readonly durationMs: number;
  /**
   * The error the invocation was answered for, also when `app.onError`
   * replaced its reply. `undefined` when a handler returned the 4xx or 5xx
   * itself.
   */
  readonly error?: RapidError;
};
