/**
 * @fileoverview {@link RapidRouteGroupOptions} — options every route of an
 * `app.group()` takes.
 *
 * @module
 */

import type { RapidRouteOptions } from './RouteOptions.ts';

/**
 * The options a group can share. A route's own value wins, except that
 * `openapi.tags` add up; `layout` reaches only the routes with a template.
 */
export type RapidRouteGroupOptions = Pick<
  RapidRouteOptions,
  'version' | 'access' | 'layout' | 'apiOnly' | 'uiOnly' | 'openapi'
>;
