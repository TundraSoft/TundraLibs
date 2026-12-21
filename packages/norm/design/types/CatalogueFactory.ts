/**
 * @fileoverview The factory type of the column catalogue.
 * @module
 */
import type { CatalogueFlagName } from './CatalogueFlagName.ts';
import type { CatalogueParam } from './CatalogueParam.ts';

/**
 * One `Column` factory. `refuses` maps each flag norm refuses on this
 * factory to the reason; every other flag is accepted. A `forms` entry
 * refuses more flags when its parameter is given. `presetDefault`
 * factories carry an insert default, so a VIEW or QUERY refuses them.
 */
export type CatalogueFactory = {
  readonly name: string;
  /** The JavaScript value the column holds. */
  readonly valueKind:
    | 'string'
    | 'number'
    | 'bigint'
    | 'boolean'
    | 'date'
    | 'time'
    | 'json'
    | 'binary'
    | 'enum';
  readonly params: readonly CatalogueParam[];
  readonly refuses: Readonly<Partial<Record<CatalogueFlagName, string>>>;
  readonly forms?: readonly {
    readonly param: string;
    readonly refuses: Readonly<Partial<Record<CatalogueFlagName, string>>>;
  }[];
  readonly presetDefault?: true;
};
