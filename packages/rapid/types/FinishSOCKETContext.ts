/**
 * @fileoverview {@link RapidFinishSOCKETContext} — the context of a finished
 * socket command.
 *
 * @module
 */

import type { SOCKETContext } from '../context/mod.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidFinishReply } from './FinishReply.ts';

/**
 * A {@link SOCKETContext} whose reply is read-only. It extends the class, so
 * it can be passed to any helper that takes a `RapidContext`.
 */
export interface RapidFinishSOCKETContext<
  S extends RapidContextState = RapidContextState,
> extends SOCKETContext<S> {
  /** The finished reply, about to be sent; setting one throws. */
  readonly response: RapidFinishReply | null;
}
