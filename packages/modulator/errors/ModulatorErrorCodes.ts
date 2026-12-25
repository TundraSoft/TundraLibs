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
  /** Two registered classes have the same `static module`, ignoring case. */
  readonly DUPLICATE_MODULE_NAME: string;
  /** No module is registered under the name asked for. */
  readonly MODULE_NOT_FOUND: string;
  /** A constructor asked, maybe through others, for its own module. */
  readonly MODULE_BUILD_CYCLE: string;
  /** `ModuleManager.call` was given something that is not a public method. */
  readonly METHOD_NOT_FOUND: string;
  /** Something no event can be named, emitted, subscribed to or in a table. */
  readonly INVALID_EVENT_NAME: string;
  /** Two keys of one `static events` differ only in case. */
  readonly DUPLICATE_EVENT_NAME: string;
  /** An event that is not in the module's `static events`. */
  readonly EVENT_NOT_FOUND: string;
  /** A module emitted before its manager had built it, or has no manager. */
  readonly MODULE_NOT_BUILT: string;
} = {
  UNKNOWN_ERROR: 'Unknown error',
  INVALID_MODULE_NAME: 'Module name "${module}" has an empty part',
  DUPLICATE_MODULE_NAME:
    'More than one module class is named "${module}", ignoring case',
  MODULE_NOT_FOUND: 'No module is registered as "${module}"',
  MODULE_BUILD_CYCLE: 'Module "${module}" was asked for while being built',
  METHOD_NOT_FOUND: 'Module "${module}" has no public method "${method}"',
  INVALID_EVENT_NAME: '"${event}" is not a valid event name',
  DUPLICATE_EVENT_NAME:
    'Module "${module}" lists event "${event}" twice, ignoring case',
  EVENT_NOT_FOUND: 'Module "${module}" has no event "${event}"',
  MODULE_NOT_BUILT:
    'Module "${module}" can emit only once its manager has built it',
};
