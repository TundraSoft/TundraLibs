/**
 * @fileoverview {@link ModuleRefusalCategory} — why a module refused.
 *
 * @module
 */

/**
 * - `INVALID` the input is wrong
 * - `UNPROVEN` nobody said who is calling
 * - `FORBIDDEN` this caller may not
 * - `NOT_FOUND` there is no such thing
 * - `CONFLICT` it clashes with what is stored
 * - `LIMITED` too often; try later
 */
export type ModuleRefusalCategory =
  | 'INVALID'
  | 'UNPROVEN'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'LIMITED';
