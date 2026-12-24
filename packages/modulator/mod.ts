/**
 * @fileoverview `@tundralibs/modulator` — {@link BaseModule}, a base class for
 * a module with a `namespace:name` id and typed events, and {@link ModuleError}, an
 * error whose class holds its code table.
 *
 * @module
 */

export { BaseModule } from './BaseModule.ts';
export { ModulatorErrorCodes, ModuleError } from './errors/mod.ts';
export type { ModuleErrorCodes, ModuleErrorMeta } from './types/mod.ts';
