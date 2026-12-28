/**
 * @fileoverview {@link RapidRouteEntry} — a registered route — stored by the
 * app, consumed by HTTPTransport.
 *
 * @module
 */

import type { HTTPMethod } from '@tundralibs/compat/http';
import type { RapidComposeOptions } from './ComposeOptions.ts';
import type { RapidHTTPHandler } from './HTTPHandler.ts';
import type { RapidRouteCache } from './RouteCache.ts';
import type { RapidHTTPMiddleware } from './HTTPMiddleware.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidBinder } from './Binder.ts';
import type { RapidRouteOpenApi } from './RouteOpenApi.ts';
import type { RapidRouteTemplate } from './RouteTemplate.ts';

/** A registered route — stored by the app, consumed by HTTPTransport. */
export type RapidRouteEntry<S extends RapidContextState = RapidContextState> = {
  method: HTTPMethod;
  /** The radrouter-native path as registered (`/users/:id:`). */
  path: string;
  /** Route-scoped middleware (base-typed), running INSIDE the app onion. */
  middlewares: RapidHTTPMiddleware[];
  handler: RapidHTTPHandler<S>;
  /**
   * Version label, a dimension SEPARATE from `path` (radrouter's own
   * concept — see `RadRouter.addRoute`). Omitted = the unversioned
   * slot; a request's inbound version resolves exact → default →
   * unversioned.
   */
  version?: string;
  /** OpenAPI metadata, with the route's binders and response; read by the assembler. */
  openapi?: RapidRouteOpenApi & {
    /** The route's `bind` option, for the document and the boot checks. @internal */
    binds?: readonly RapidBinder[];
  };
  /** Normalized template config; presence makes the route representable. */
  template?: RapidRouteTemplate;
  /**
   * Absent from the `'api'` surface's route table: UI infrastructure
   * (the client runtime / live / history scripts, the docs page) or the
   * route option of the same name.
   */
  uiOnly?: boolean;
  /** Serve on the `api` surface only — absent from the `ui` route table. */
  apiOnly?: boolean;
  /** The declared `access` string, judged by the auth binding before the route's own middleware. */
  access?: string;
  /** The declared parts of a composed page, as written; resolved to a plan at boot. */
  compose?: RapidComposeOptions;
  /** The reply cache this route declares (GET only). */
  cache?: RapidRouteCache;
  /**
   * Runs on this path ahead of the app's whole chain. A method the path does
   * not serve runs it too, and is then a 405 whatever
   * `server.methodNotAllowed` says. Set by `mcp()`. @internal
   */
  gate?: RapidHTTPMiddleware;
};
