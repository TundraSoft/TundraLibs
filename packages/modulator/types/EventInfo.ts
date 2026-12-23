/**
 * @fileoverview {@link ModuleEventInfo} — a listener's second argument.
 *
 * @module
 */

import type { ModuleCaller } from './Caller.ts';

/** What travels with an event's payload. */
export type ModuleEventInfo = {
  /** The event's name. */
  readonly name: string;
  /** Who the emitting module acted for; `undefined` when it was unscoped. */
  readonly caller: ModuleCaller | undefined;
  /** Who was acting when `askAsSystem` raised the emitter to `SYSTEM`. */
  readonly raisedFrom?: ModuleCaller;
};
