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
  /** A registered name has an empty part between colons, or is empty. */
  readonly INVALID_MODULE_NAME: string;
  /** A module declares another `name` than the one it is registered under. */
  readonly MODULE_NAME_MISMATCH: string;
  /** No module is registered under the name asked for. */
  readonly MODULE_NOT_FOUND: string;
  /** A constructor asked, maybe through others, for its own module. */
  readonly MODULE_BUILD_CYCLE: string;
  /** `ModuleManager.call` was given something that is not a public method. */
  readonly METHOD_NOT_FOUND: string;
  /** A module emitted something that is not a bare event name. */
  readonly INVALID_EVENT_NAME: string;
  /** A module emitted before its manager had built it, or has no manager. */
  readonly MODULE_NOT_BUILT: string;
} = {
  UNKNOWN_ERROR: 'Unknown error',
  INVALID_MODULE_NAME: 'Module name "${module}" has an empty part',
  MODULE_NAME_MISMATCH:
    'Module registered as "${module}" declares the name "${declared}"',
  MODULE_NOT_FOUND: 'No module is registered as "${module}"',
  MODULE_BUILD_CYCLE: 'Module "${module}" was asked for while being built',
  METHOD_NOT_FOUND: 'Module "${module}" has no public method "${method}"',
  INVALID_EVENT_NAME:
    'Module "${module}" cannot emit "${event}": not a bare event name',
  MODULE_NOT_BUILT:
    'Module "${module}" can emit only once its manager has built it',
};
