/**
 * @fileoverview `@tundralibs/rapid/bridge` — serve `@tundralibs/modulator`
 * from a route table or ordinary rapid routes. Nothing in rapid imports it.
 *
 * @module
 */

export { askedPage } from './askedPage.ts';
export { forwardEvents, type ForwardEventsOptions } from './forwardEvents.ts';
export { moduleErrors, type ModuleErrorsOptions } from './moduleErrors.ts';
export { moduleReply } from './moduleReply.ts';
export { modules, type ModulesOptions } from './modules.ts';
export { rawBody } from './rowBody.ts';
export { listRoutes, type RouteListing, routes } from './routes.ts';
export {
  DELETE,
  GET,
  type OperationOf,
  PAGE,
  type PageRow,
  type PageRowOptions,
  PATCH,
  POST,
  PUT,
  type ResultOf,
  type RouteRow,
  type RouteRowMaker,
  type RouteRowOptions,
} from './rows.ts';
export { use } from './use.ts';
