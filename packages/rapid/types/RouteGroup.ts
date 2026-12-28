/**
 * @fileoverview {@link RapidRouteGroup} — what `app.group()` returns.
 *
 * @module
 */

import type { RapidContextState } from './context/State.ts';
import type { RapidRouteVerb } from './RouteVerb.ts';

/**
 * The verb helpers of the app, each adding the group's prefix, options and
 * middleware. Every call returns the group.
 */
export type RapidRouteGroup<S extends RapidContextState = RapidContextState> = {
  readonly [
    verb in 'get' | 'post' | 'put' | 'patch' | 'delete'
  ]: RapidRouteVerb<S, RapidRouteGroup<S>>;
};
