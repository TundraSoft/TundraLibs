/**
 * @fileoverview The `temporal` option type of the norm design file.
 * @module
 */

/** A TABLE's `temporal` option, as `Entity()` takes it. */
export type DesignTemporal = {
  readonly key: readonly string[];
  readonly EffectiveFromColumn?: string;
  readonly EffectiveToColumn?: string;
  readonly asOfColumn?: string;
  readonly sentinel?: string;
  readonly replaceScheduled?: boolean;
};
