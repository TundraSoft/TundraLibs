/**
 * @fileoverview {@link ModuleEmittedEvent} — an event as `host.onEvent` hears it.
 *
 * @module
 */

import type { ModuleEventInfo } from './EventInfo.ts';

/** One emitted event, whichever module emitted it. */
export type ModuleEmittedEvent = ModuleEventInfo & {
  /** `namespace.name` of the emitting module. */
  readonly module: string;
  readonly payload: unknown;
};
