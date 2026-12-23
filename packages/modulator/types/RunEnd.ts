/**
 * @fileoverview {@link ModuleRunEnd} — how a command or job ended.
 *
 * @module
 */

/** What the function returned by `onRun` is told. */
export type ModuleRunEnd = {
  /** `refused` is a `ModuleError`; `failed` is anything else thrown. */
  readonly outcome: 'done' | 'refused' | 'failed';
  readonly durationMs: number;
  /** What was thrown; `undefined` when done. */
  readonly error?: unknown;
};
