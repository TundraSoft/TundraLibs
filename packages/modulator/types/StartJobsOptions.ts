/**
 * @fileoverview {@link ModuleStartJobsOptions} — what `host.startJobs` takes.
 *
 * @module
 */

import type { ModuleJobLock } from './JobLock.ts';

/** How scheduled jobs are kept to one process. */
export type ModuleStartJobsOptions = {
  /**
   * Shared by every process that runs these jobs.
   * @default a `memoryLock()` of this host, which no other process sees
   */
  readonly lock?: ModuleJobLock;
  /**
   * How long a lock outlives a process that died. A running job renews it
   * every third of that.
   * @default 60_000
   */
  readonly leaseMs?: number;
};
