/**
 * @fileoverview The issue type the design functions report.
 * @module
 */

/**
 * One problem found in a design. `path` names the place in the design
 * by keys and names (`entities.Users.columns.email.length`); `code` is
 * norm's error code when norm raised it.
 */
export type DesignIssue = {
  readonly path: string;
  readonly message: string;
  readonly code?: string;
  readonly severity: 'error' | 'warning';
};
