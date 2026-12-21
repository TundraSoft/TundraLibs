/**
 * @fileoverview The foreign-key type of the norm design file.
 * @module
 */
import type { EmittedForeignKey } from '../../definition/mod.ts';

/** One foreign key, named by `alias`. `model` is an entity key. */
export type DesignForeignKey = {
  readonly alias: string;
  readonly model: string;
  /** Local column → target column. */
  readonly on: Readonly<Record<string, string>>;
  readonly onDelete?: EmittedForeignKey['onDelete'];
  readonly onUpdate?: EmittedForeignKey['onUpdate'];
  readonly reverseAs?: string;
  readonly reverseCardinality?: 'hasOne' | 'hasMany';
  readonly project?: boolean;
  readonly reverseProject?: boolean;
  readonly nullSafe?: boolean;
};
