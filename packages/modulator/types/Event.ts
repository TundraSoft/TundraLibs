/**
 * @fileoverview {@link ModuleEvent} — a typed, named event.
 *
 * @module
 */

import type { ModuleSchema } from './Schema.ts';

/** Made by `event()`; the emitter and every listener share this one object. */
export type ModuleEvent<T = unknown> = {
  /** Unique in a host, `catalog.ProductCreated`. */
  readonly name: string;
  readonly schema: ModuleSchema<T>;
};
