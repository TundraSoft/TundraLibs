/**
 * @fileoverview {@link ModuleJobLock} — the port that keeps a job to one process.
 *
 * @module
 */

import type { ModuleJobLease } from './JobLease.ts';

/** Implement it over a store that every process running jobs shares. */
export type ModuleJobLock = {
  /**
   * Take the lock called `name` for `leaseMs`, in one atomic step.
   * `undefined` when another holds it.
   */
  acquire(name: string, leaseMs: number): Promise<ModuleJobLease | undefined>;
};
