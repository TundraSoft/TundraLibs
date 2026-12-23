/**
 * @fileoverview {@link ModuleJobOptions} — what `@Job` takes.
 *
 * @module
 */

/** The description of one job. */
export type ModuleJobOptions = {
  /** The stable public name, `catalog.expireDrafts`. Unique in a host. */
  readonly name: string;
  /** A 5-field cron expression. */
  readonly schedule: string;
};
