/**
 * @fileoverview {@link ModulePageSizes} — how long a page may be.
 *
 * @module
 */

/** Page sizes, on a `@Module` or for a whole host. */
export type ModulePageSizes = {
  /**
   * Rows per page when the caller asks for no size.
   * @default 20
   */
  readonly size?: number;
  /**
   * The most rows a page has; a caller who asks for more gets this many.
   * @default 100
   */
  readonly maxSize?: number;
};
