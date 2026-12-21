/**
 * @fileoverview The flag-name type of the column catalogue.
 * @module
 */

/** A column chain flag of the design file, named as its method. */
export type CatalogueFlagName =
  | 'guard'
  | 'encrypt'
  | 'hash'
  | 'nullable'
  | 'default'
  | 'defaultOnUpdate'
  | 'insertOnly'
  | 'hidden'
  | 'unfilterable'
  | 'beforeWrite'
  | 'afterRead'
  | 'renamedFrom'
  | 'comment';
