/**
 * @fileoverview {@link RapidRouteOpenApi} — the OpenAPI metadata a route
 * carries: its `openapi` option (summary, description, tags, operation id,
 * security, module) plus its binders and response, read by `buildOpenApi`.
 *
 * @module
 */

import type { RapidBinder } from './Binder.ts';
import type { RapidRouteResponse } from './RouteResponse.ts';

/** OpenAPI metadata attached to a registered route. */
export type RapidRouteOpenApi = {
  /** One-line operation summary. */
  summary?: string;
  /** Longer operation description. */
  description?: string;
  /** Grouping tags. A group's and its route's add up. */
  tags?: readonly string[];
  /**
   * Unique operation id — the key an SDK generator names its methods by. A
   * route with several paths gets one per path, `<id>_<path>`.
   */
  operationId?: string;
  /**
   * Security-scheme NAMES the operation requires — `['bearerAuth']` emits
   * the requirement and the padlock. An EMPTY array marks a deliberately
   * public route (overriding a group's). `bearerAuth` is declared for
   * you once a route names it; any other scheme is declared via
   * `openapi({ securitySchemes })`.
   */
  security?: readonly string[];
  /**
   * What the route belongs to, usually set on a group: `name` is the route's
   * tag when neither it nor its group sets `tags`, `description` goes to the
   * document's top-level tag called `name`, and a `namespace` gathers the
   * tags of its routes in `x-tagGroups`.
   */
  module?: { name?: string; namespace?: string; description?: string };
  /** The route's binders — param/query/header/payload sources. */
  binds?: readonly RapidBinder[];
  /**
   * What the route declared it answers with (the `response` route
   * option). A schema is emitted as the 200 body
   * (`toOpenAPI` preferred, then `toJSONSchema`) and, when it can also
   * `parse`, DEVELOPMENT enforces it against the reply. A reply kind is
   * documented as that kind and DEVELOPMENT checks the reply is one.
   * `{ body, status?, type? }` documents `body` under that success status
   * and media type.
   */
  response?: RapidRouteResponse;
  /**
   * This route answers with a COLLECTION — it declares the body's
   * shape, nothing more. Two things follow, both documentation:
   *
   * - With no {@link response}, the documented body is an array of
   *   object rather than the bare-object default, which would be a
   *   lie for a list route.
   * - The operation documents the `server.paging` request parameters
   *   and the three response headers, so a client can discover how to
   *   ask for a page and where the total comes back.
   *
   * A declared {@link response} is always used VERBATIM — declare the
   * array yourself. Nothing is wrapped for you, so the schema that is
   * documented is exactly the one DEVELOPMENT validates the reply
   * against.
   *
   * INDEPENDENT of the runtime `paging` reply key, which is what
   * actually sets the headers. An envelope route simply leaves this
   * unset, declares its own object schema, and still gets headers from
   * the key.
   */
  paging?: boolean;
};
