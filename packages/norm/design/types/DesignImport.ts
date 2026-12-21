/**
 * @fileoverview The import type of the norm design file.
 * @module
 */

/**
 * One import an entity's code snippets need. At least one of `names`,
 * `default` and `namespace`; `namespace` cannot be combined with
 * `names`.
 */
export type DesignImport = {
  readonly from: string;
  readonly names?: readonly string[];
  readonly default?: string;
  readonly namespace?: string;
  readonly typeOnly?: boolean;
};
