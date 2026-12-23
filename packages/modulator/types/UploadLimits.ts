/**
 * @fileoverview {@link ModuleUploadLimits} — what `upload()` takes.
 *
 * @module
 */

/** What an upload may be. */
export type ModuleUploadLimits = {
  /** The most bytes. */
  readonly maxSize: number;
  /** Media types, `['image/png', 'text/*']`. A `*` type and subtype allow any. */
  readonly types: readonly string[];
  /**
   * Whether the file may be left out; the method then receives `undefined`.
   * @default false
   */
  readonly optional?: boolean;
};
