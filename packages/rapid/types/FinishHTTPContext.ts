/**
 * @fileoverview {@link RapidFinishHTTPContext} — the context of a finished
 * HTTP request.
 *
 * @module
 */

import type { HTTPContext } from '../context/mod.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidFinishReply } from './FinishReply.ts';

/**
 * An {@link HTTPContext} whose reply is read-only. It extends the class, so
 * it can be passed to any helper that takes a `RapidContext`.
 */
export interface RapidFinishHTTPContext<
  S extends RapidContextState = RapidContextState,
> extends HTTPContext<S> {
  /** The finished reply; setting one throws. */
  readonly response: RapidFinishReply | null;
}
