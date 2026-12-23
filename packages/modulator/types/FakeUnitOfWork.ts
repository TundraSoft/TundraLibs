/**
 * @fileoverview {@link ModuleFakeUnitOfWork} — what `fakeUnitOfWork` returns.
 *
 * @module
 */

import type { ModuleUnitOfWork } from './UnitOfWork.ts';

/** A unit of work that keeps a log. */
export type ModuleFakeUnitOfWork = ModuleUnitOfWork<undefined> & {
  /** How each unit ended, oldest first. */
  readonly log: readonly ('kept' | 'undone')[];
};
