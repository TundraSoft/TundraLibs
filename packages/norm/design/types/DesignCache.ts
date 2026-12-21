/**
 * @fileoverview The `cache` option type of the norm design file.
 * @module
 */

/** Read-cache minutes, or `{ minutes, sliding }`. */
export type DesignCache =
  | number
  | { readonly minutes: number; readonly sliding?: boolean };
