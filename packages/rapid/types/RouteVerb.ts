/**
 * @fileoverview {@link RapidRouteVerb} — the call signatures of a group's
 * `get`, `post`, `put`, `patch` and `delete`.
 *
 * @module
 */

import type { RapidBoundHandler } from './BoundHandler.ts';
import type { RapidBoundRouteOptions } from './BoundRouteOptions.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidHTTPHandler } from './HTTPHandler.ts';
import type { RapidHTTPMiddleware } from './HTTPMiddleware.ts';
import type { RapidRouteOptions } from './RouteOptions.ts';

/** Register a route: a path or a list of them, options, middleware, handler. */
export type RapidRouteVerb<S extends RapidContextState, R> = {
  /** Middleware, then the handler. */
  (
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): R;
  /** With options. */
  (
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): R;
  /** With `bind`: the handler takes the bound values instead of the context. */
  <A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): R;
};
