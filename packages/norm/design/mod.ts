/**
 * @fileoverview The norm design file: reading it (`parseDesign`),
 * checking it against norm (`checkDesign`), and rendering it as model
 * files (`generateModels`). Internal to norm; `norm generate` uses it.
 * @module
 */
export {
  CATALOGUE_FLAGS,
  catalogueFactory,
  COLUMN_CATALOGUE,
} from './catalogue.ts';
export { buildDesign, type BuiltDesign, checkDesign } from './checkDesign.ts';
export { generateModels } from './generateModels.ts';
export { generatedState, withGeneratedHeader } from './header.ts';
export {
  KEY_PATTERN,
  LITERALS,
  MAX_KEY_LENGTH,
  parseDesign,
  RESERVED_KEYS,
} from './parseDesign.ts';
export type * from './types/mod.ts';
