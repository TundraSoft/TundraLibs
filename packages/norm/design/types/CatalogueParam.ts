/**
 * @fileoverview The factory-parameter type of the column catalogue.
 * @module
 */

/**
 * One parameter of a `Column` factory, under the name the design file
 * uses. `position` is the argument it fills (`null` for json's `shape`,
 * a type argument); `inOptions` marks a key of the options object at
 * that position.
 */
export type CatalogueParam = {
  readonly name: string;
  readonly kind:
    | 'integer'
    | 'values'
    | 'choice'
    | 'boolean'
    | 'column'
    | 'code'
    | 'type';
  readonly required: boolean;
  /** What the factory uses when the parameter is left out. */
  readonly default?: unknown;
  /** The allowed values of a `choice`. */
  readonly choices?: readonly string[];
  /** A value that builds, for a designer to prefill. */
  readonly example: unknown;
  readonly position: number | null;
  readonly inOptions?: true;
  /** The spec field norm's issues name for it, when not `name`. */
  readonly specField?: string;
};
