/**
 * @fileoverview `@tundralibs/modulator` — {@link BaseModule}, a base class for
 * a module with a name and typed events, {@link moduleEvents} to
 * subscribe to them, and {@link ModuleError}, an error whose class holds its
 * code table.
 *
 * @module
 */

export { BaseModule } from './BaseModule.ts';
export { moduleEvents } from './channel.ts';
export { ModulatorErrorCodes, ModuleError } from './errors/mod.ts';
export type {
  ModuleErrorCodes,
  ModuleErrorMeta,
  ModuleEventChannel,
  ModuleEventsOf,
} from './types/mod.ts';
