import type { VerifyFinding } from './VerifyFinding.ts';

/**
 * The outcome of `Migrator.verify()`.
 *
 * @since 1.16.0
 */
export type VerifyResult = {
  /** The applied version the database was compared with; `0` when none
   * is applied, and then nothing was compared. */
  readonly version: number;
  /** Every difference found. Empty when the database matches. */
  readonly findings: ReadonlyArray<VerifyFinding>;
  /** What this engine's check leaves out, in words. */
  readonly notChecked: ReadonlyArray<string>;
};
