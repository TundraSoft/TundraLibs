/**
 * @fileoverview The top-level type of the norm design file.
 * @module
 */
import type { DesignEntity } from './DesignEntity.ts';

/** A norm design file, format 1. */
export type Design = {
  readonly format: 1;
  /** The `Schema()` name; the generated barrel exports `<name>Schema`. */
  readonly name: string;
  readonly entities: readonly DesignEntity[];
  /** Entity key → position, for a designer. Ignored by check and generate. */
  readonly layout?: Readonly<
    Record<string, { readonly x: number; readonly y: number }>
  >;
};
