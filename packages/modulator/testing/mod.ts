/**
 * @fileoverview `@tundralibs/modulator/testing` — a host for a test in one
 * call. It needs no test runner of its own.
 *
 * @module
 */

export { fakeUnitOfWork } from './fakeUnitOfWork.ts';
export { testHost } from './testHost.ts';
export type {
  ModuleFakeUnitOfWork,
  ModuleTestHost,
  ModuleTestHostOptions,
} from '../types/mod.ts';
