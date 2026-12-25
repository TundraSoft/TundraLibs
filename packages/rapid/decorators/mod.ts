/**
 * @fileoverview Barrel for the decorator tier: metadata-only TC39
 * method decorators (`@GET`/`@POST`/…/`@SOCKET`/`@JOB`), the binder
 * factories that type their `bind` tuples, and the side-table readers
 * the module tier mounts from. Modules stay framework-free — nothing
 * here wraps a method or touches a class.
 *
 * @module
 */

export {
  auth,
  clientAddress,
  config,
  connection,
  cookie,
  flatQuery,
  header,
  paging,
  param,
  payload,
  query,
  session,
  state,
  surface,
} from '../binders/mod.ts';
export { Action, type ActionDecoratorOptions } from './action.ts';
export {
  DELETE,
  GET,
  PATCH,
  POST,
  PUT,
  type RouteDecoratorOptions,
} from './http.ts';
export { JOB, type JobDecoratorOptions } from './job.ts';
export {
  Module,
  type ModuleDecoratorOptions,
  type ModuleMountOptions,
} from './module.ts';
export { On } from './on.ts';
export { Use } from './use.ts';
export {
  accessOf,
  decoratedNamesOf,
  decorationsOf,
  isActionOf,
  moduleMetaOf,
  recordDecoration,
  recordModule,
} from './registry.ts';
export { SOCKET, type SocketDecoratorOptions } from './socket.ts';
