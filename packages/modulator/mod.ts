/**
 * @fileoverview `@tundralibs/modulator` — {@link BaseModule}, a base class for
 * a module with a name and typed events, {@link ModuleManager}, which builds an
 * app's modules on first use and emits their events,
 * and {@link ModuleError}, an error whose class holds its code table.
 *
 * @module
 */

export { BaseModule } from './BaseModule.ts';
export { ModulatorErrorCodes, ModuleError } from './errors/mod.ts';
export { ModuleManager } from './ModuleManager.ts';
export type {
  EventCallback,
  EventsOf,
  MethodName,
  ModuleClass,
  ModuleErrorCodes,
  ModuleErrorMeta,
  RunningEvent,
} from './types/mod.ts';
