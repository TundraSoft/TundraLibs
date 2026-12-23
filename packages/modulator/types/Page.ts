/**
 * @fileoverview {@link ModulePage} — what a `page(...)` access point returns.
 *
 * @module
 */

/** One page of a longer list. `page` and `size` are what was served, not what was asked. */
export type ModulePage<T> = {
  readonly kind: 'page';
  readonly rows: readonly T[];
  /** 1-based. */
  readonly page: number;
  readonly size: number;
  /** Rows across all pages; left out when not counted. */
  readonly total?: number;
};
