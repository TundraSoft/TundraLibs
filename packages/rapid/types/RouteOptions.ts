/**
 * @fileoverview {@link RapidRouteOptions} — the optional options object the
 * route-registration surface (`app.route()` and the verb helpers) accepts
 * before the middleware/handler chain.
 *
 * @module
 */

import type { RapidApplicationUploadOptions } from './application/UploadOptions.ts';
import type { RapidComposeOptions } from './ComposeOptions.ts';
import type { RapidRouteCache } from './RouteCache.ts';
import type { RapidRouteOpenApi } from './RouteOpenApi.ts';
import type { RapidRouteResponse } from './RouteResponse.ts';
import type { RapidRouteTemplate } from './RouteTemplate.ts';
import type { RapidTemplate } from './Template.ts';
import type { RapidLayoutData } from './LayoutData.ts';

/** Options accepted ahead of the chain by `route()` and the verb helpers. */
export type RapidRouteOptions = {
  /** Radrouter version slot — a dimension separate from `path`. */
  version?: string;
  /** What the generated API document says about this route. */
  openapi?: RapidRouteOpenApi;
  /**
   * What this route answers with: a schema for a JSON reply, or a reply
   * kind for one that is not. The same as `openapi.response`, and wins
   * over it. Required unless `server.requireResponse` is `false`.
   */
  response?: RapidRouteResponse;
  /**
   * Serve this route on the `api` surface ONLY — it is absent from the
   * `ui` surface's route table (a 404 there, byte-identical to a missing
   * URL). Without it every route answers on BOTH surfaces, and
   * `onlyApi()`-scoped middleware (rate limiting, CORS, an authenticate
   * step) is skipped on the un-prefixed ui-surface URL. Requires an api
   * surface (`server.api`); registering an api-only route on an app that
   * has none is a `RAPID_CONFIG` error, since it could never be reached.
   */
  apiOnly?: boolean;
  /**
   * Serve this route on the `ui` surface ONLY — absent from the `api`
   * surface's route table (a 404 there, byte-identical to a missing
   * URL). The api surface otherwise serves every templated route as
   * JSON, pages included; mark the ones whose content is not an API
   * contract (a sign-in form, a settings page). On a `ui.enabled: false`
   * replica every request is the api surface, so the route is simply
   * absent there. Excludes `apiOnly` (`RAPID_CONFIG`).
   */
  uiOnly?: boolean;
  /**
   * Never serve this route by its own URL, on either surface: it exists
   * only as a part of the pages whose `compose` names it, and its path is a
   * 404, byte-identical to a missing URL. For a part that makes no sense
   * alone, which would otherwise be one more public URL to guard. GET only;
   * excludes `apiOnly`, `uiOnly` and `compose`. A part-only route that no
   * page composes fails the boot (`RAPID_CONFIG`).
   */
  partOnly?: boolean;
  /**
   * What this route accepts as file uploads, each limit over the app's
   * `uploads` one: `{ maxSize: 50_000_000 }` for the one route that takes
   * videos. A limit left out is the app's.
   */
  uploads?: Omit<RapidApplicationUploadOptions, 'path'>;
  /**
   * HTML template for this route — a bare `RapidTemplate` or the object
   * form with `layout`/`title`/`prefer` (see {@link RapidRouteTemplate}).
   */
  template?: RapidTemplate<unknown> | RapidRouteTemplate;
  /**
   * Page layout for this route — sugar for the object form's `layout`;
   * the object form wins when both are given. `false` opts this route
   * out of the app's layout too (straight into the core).
   */
  layout?: RapidTemplate<RapidLayoutData> | false;
  /**
   * Who may call this route, in the app's auth binding's grammar — rapid
   * passes the string as written to the binding's `authorize`, on a
   * request and when the route is a composed page's part. Absent: public,
   * no check runs. A declared `access` with no `app.auth()` binding fails
   * the boot (RAPID_AUTH_UNBOUND).
   */
  access?: string;
  /**
   * The parts this page is made of — other GET routes, run in-process
   * under this request (one authentication; each part judged by its own
   * `access` for this caller) and attached to the reply as
   * `content.parts[name]`. GET routes only; the parts are found when the
   * app boots. See {@link RapidComposeOptions}.
   */
  compose?: RapidComposeOptions;
  /**
   * Keep this GET route's data reply in the app's cache store
   * (`app.cache()`, required — RAPID_CACHE_UNBOUND at boot otherwise)
   * for `seconds`, keyed by route · surface · path params plus the `key`
   * binders. The lookup runs AFTER `access`: a denied caller never
   * reaches the cache and the policy answer is not in the key. Only a
   * 2xx data reply without cookies is stored. A composed part inherits
   * its route's cache. See {@link RapidRouteCache}.
   */
  cache?: RapidRouteCache;
};
