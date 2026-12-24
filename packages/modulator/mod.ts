/**
 * @fileoverview `@tundralibs/modulator` — {@link BaseModule}, a base class for
 * a module with a name and typed events, {@link ModuleManager}, which builds an
 * app's modules on first use, {@link moduleEvents} to subscribe to their events,
 * and {@link ModuleError}, an error whose class holds its code table.
 *
 * @module
 */

export { BaseModule } from './BaseModule.ts';
export { moduleEvents } from './channel.ts';
export { ModulatorErrorCodes, ModuleError } from './errors/mod.ts';
export { ModuleManager } from './ModuleManager.ts';
export type {
  ModuleErrorCodes,
  ModuleErrorMeta,
  ModuleEventChannel,
  ModuleEventsOf,
  ModulesOf,
} from './types/mod.ts';
