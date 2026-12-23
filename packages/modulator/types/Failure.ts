/**
 * @fileoverview {@link ModuleFailure} — a failure no caller is waiting for.
 *
 * @module
 */

/** Something that threw where no caller could be told. */
export type ModuleFailure = {
  /**
   * - `listener` an `@On` method or an `onEvent` function
   * - `job` a scheduled job
   * - `lock` a job's lock: not taken, not renewed, or lost while it ran
   * - `observer` the host's `onRun`, or what it returned
   */
  readonly source: 'listener' | 'job' | 'lock' | 'observer';
  /** The event's, job's or command's name. */
  readonly name: string;
  /** The module it happened in; the emitting one for an `onEvent` function. */
  readonly module: string;
  readonly error: unknown;
};
