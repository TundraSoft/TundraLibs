/**
 * @fileoverview {@link RapidSurfacePayload} — the body
 * `payload(Schema, { parse })` binds, tagged with its surface.
 *
 * @module
 */

/**
 * What `payload(Schema, { parse: { api, ui } })` gives the handler: the body
 * tagged with the surface it arrived on, so checking `surface` narrows
 * `body`. Each side is the schema's type where that surface parses and
 * `unknown` where it receives the raw body. A socket frame counts
 * as `'api'`.
 */
export type RapidSurfacePayload<TApi, TUi> =
  | { surface: 'api'; body: TApi }
  | { surface: 'ui'; body: TUi };
