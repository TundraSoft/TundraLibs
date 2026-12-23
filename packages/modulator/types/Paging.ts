/**
 * @fileoverview {@link ModulePaging} — the standard paging input, as a
 * method receives it.
 *
 * @module
 */

/** Which page of a list. Both are always filled when the method runs. */
export type ModulePaging = {
  /** 1-based. */
  readonly page: number;
  /** Rows per page, never above the module's maximum. */
  readonly size: number;
};
