/**
 * @fileoverview {@link ModuleTestHost} — what `testHost` returns.
 *
 * @module
 */

import type { BaseModule } from '../BaseModule.ts';
import type { ModuleHost } from '../Host.ts';
import type { ModuleEmittedEvent } from './EmittedEvent.ts';
import type { ModuleFailure } from './Failure.ts';
import type { ModuleClass } from './ModuleClass.ts';

/** A host for one test, and what happened in it. */
export type ModuleTestHost = {
  readonly host: ModuleHost;
  /** A mounted module, acting for the test's caller. */
  get<T extends BaseModule>(target: ModuleClass<T>): T;
  /** Run a command as the test's caller. */
  command(
    name: string,
    input?: Readonly<Record<string, unknown>>,
  ): Promise<unknown>;
  /** Every event so far, oldest first. One undone with its unit of work is absent. */
  readonly events: readonly ModuleEmittedEvent[];
  /** What went to `onFailure` so far. */
  readonly failures: readonly ModuleFailure[];
};
