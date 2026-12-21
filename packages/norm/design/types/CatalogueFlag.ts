/**
 * @fileoverview The flag type of the column catalogue.
 * @module
 */
import type { CatalogueFlagName } from './CatalogueFlagName.ts';

/**
 * One chain flag. `requires` names a flag that must be set with it;
 * `tableOnly` flags are refused on a VIEW or QUERY column.
 */
export type CatalogueFlag = {
  readonly name: CatalogueFlagName;
  readonly kind: 'boolean' | 'string' | 'default' | 'code';
  readonly requires?: CatalogueFlagName;
  readonly tableOnly?: true;
};
