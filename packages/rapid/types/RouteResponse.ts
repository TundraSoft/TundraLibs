/**
 * @fileoverview {@link RapidRouteResponse} — what a route declares it
 * answers with (the `response` route option),
 * for every surface or per surface.
 *
 * @module
 */

/** A response schema: an OpenAPI / JSON-Schema emitter, `parse` optional. */
type ResponseSchema = {
  parse?: (value: unknown) => unknown;
  toOpenAPI?: () => unknown;
  toJSONSchema?: () => unknown;
};

/**
 * A reply with its success status and media type named. `body` marks this
 * form: a schema, `'text'`, `'bytes'` or `'stream'`. `status` is a 2xx
 * that carries a body (a 204 is `'none'`), `type` a `type/subtype` media
 * type; both are checked at registration.
 */
type ResponseReply = {
  body: ResponseSchema | 'text' | 'bytes' | 'stream';
  /** @default 200 */
  status?: 200 | 201 | 202 | 203 | 206 | 207 | 208 | 226;
  /**
   * @default `application/json` for a schema, `text/plain` for `'text'`,
   *   `application/octet-stream` for `'bytes'` and `'stream'`
   */
  type?: string;
  /**
   * What one item of a `'stream'` is, for one that sends a value at a time:
   * a line of `application/x-ndjson`. Documented as the stream's schema.
   */
  item?: ResponseSchema;
};

/**
 * A reply that is not JSON, by name: `'none'` (no body, a 204), `'text'`
 * (a string), `'bytes'` (a `Uint8Array`), `'stream'` (a stream body) or
 * `'redirect'` (the `redirect` reply key).
 */
export type RapidRouteResponseKind =
  | 'none'
  | 'text'
  | 'bytes'
  | 'stream'
  | 'redirect';

/**
 * What a route answers with: a schema for a JSON reply, or a
 * {@link RapidRouteResponseKind} for one that is not JSON. `{ body,
 * status?, type? }` names the success status and the media type as well,
 * for a `201` or a `text/csv` reply; they are documentation, so the
 * handler still sends them. One value covers every surface. `{ api, ui }`
 * declares one per surface, for a route that answers its API with a
 * resource and its page with the template's data: the OpenAPI document
 * shows the `api` entry, DEVELOPMENT checks a reply against the entry of
 * the surface it answers on, and a surface with none is neither
 * documented nor checked.
 */
export type RapidRouteResponse =
  | ResponseSchema
  | RapidRouteResponseKind
  | ResponseReply
  | {
    api?: ResponseSchema | RapidRouteResponseKind | ResponseReply;
    ui?: ResponseSchema | RapidRouteResponseKind | ResponseReply;
  };
