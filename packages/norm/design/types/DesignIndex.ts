/**
 * @fileoverview The index / unique type of the norm design file.
 * @module
 */

/** One named index or unique constraint. */
export type DesignIndex = {
  readonly name: string;
  readonly columns: readonly string[];
};
