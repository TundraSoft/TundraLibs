/**
 * @fileoverview `@tundralibs/modulator` — business code as modules: classes
 * whose published methods carry a name, a permission and their input
 * schemas, with events, jobs and a JSON spec, and no transport in sight.
 *
 * @module
 */

export { BaseModule } from './BaseModule.ts';
export { bytesOf } from './bodies.ts';
export { permits, SYSTEM, systemCaller } from './callers.ts';
export { AccessPoint, Job, Module, On, OnKept } from './decorators/mod.ts';
export { event } from './event.ts';
export { createHost, ModuleHost } from './Host.ts';
export { memoryLock } from './jobs.ts';
export { file, link, many, nothing, one, page, stream } from './outputs.ts';
export { paging } from './paging.ts';
export { isUpload, upload } from './uploads.ts';
export {
  HostError,
  ModuleError,
  type ModuleErrorMeta,
  ModulesError,
} from './errors/mod.ts';
export type {
  ModuleAccessPointOptions,
  ModuleArgsMatch,
  ModuleCaller,
  ModuleClass,
  ModuleEmittedEvent,
  ModuleEvent,
  ModuleEventInfo,
  ModuleFailure,
  ModuleFile,
  ModuleHostOptions,
  ModuleHostSpec,
  ModuleJobLease,
  ModuleJobLock,
  ModuleJobOptions,
  ModuleJobSpec,
  ModuleLink,
  ModuleOperation,
  ModuleOptions,
  ModuleOutput,
  ModulePage,
  ModulePageSizes,
  ModulePaging,
  ModulePagingSchema,
  ModulePlace,
  ModulePointSpec,
  ModuleRefusalCategory,
  ModuleRun,
  ModuleRunEnd,
  ModuleSchema,
  ModuleStartJobsOptions,
  ModuleStream,
  ModuleUnitOfWork,
  ModuleUpload,
  ModuleUploadLimits,
  ModuleUploadSchema,
} from './types/mod.ts';
