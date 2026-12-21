/**
 * @fileoverview The result type of `generateModels`.
 * @module
 */

/** File name → source text, plus notes for the person generating. */
export type GeneratedModels = {
  readonly files: Record<string, string>;
  readonly notes: string[];
};
