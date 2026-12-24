/**
 * @fileoverview The codes `modulator` itself defines. A subclass of
 * `ModuleError` adds its own.
 *
 * @module
 */

/**
 * Codes every `ModuleError` class has. An entry of the same name in a
 * subclass's table replaces the one here.
 */
export const ModulatorErrorCodes: {
  /** Also what a code found in neither table becomes. */
  readonly UNKNOWN_ERROR: string;
} = {
  UNKNOWN_ERROR: 'Unknown error',
};
