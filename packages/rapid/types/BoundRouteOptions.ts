/**
 * @fileoverview {@link RapidBoundRouteOptions} — route options with binders.
 *
 * @module
 */

import type { RapidBinds } from './Binds.ts';
import type { RapidRouteOptions } from './RouteOptions.ts';

/** {@link RapidRouteOptions} for a handler that takes bound arguments. */
export type RapidBoundRouteOptions<A extends readonly unknown[]> =
  & RapidRouteOptions
  & {
    /**
     * Where each of the handler's arguments comes from:
     * `[param('id'), payload(Schema)]` calls it as `(id, body)` instead of
     * with the context.
     */
    bind: RapidBinds<A>;
  };
