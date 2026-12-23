/**
 * @fileoverview {@link ModuleJobLease} — a job lock that was taken.
 *
 * @module
 */

/** Held by the process that runs a job, until released or expired. */
export type ModuleJobLease = {
  /**
   * Make the lease end `leaseMs` from now. `false` when it was lost: it
   * expired, and another process may hold it.
   */
  renew(leaseMs: number): Promise<boolean>;
  /** Give the lock back. */
  release(): Promise<void>;
};
