/**
 * @fileoverview {@link RapidApplicationSocketData} — what a websocket
 * connection carries from its upgrade.
 *
 * @module
 */

/**
 * Per-connection data captured once at upgrade; it becomes the
 * `ctx.connection` of every frame on that connection. The type parameter
 * of the handler {@link Application.websocket} returns.
 */
export type RapidApplicationSocketData = {
  /** A ULID minted at upgrade. */
  connectionId: string;
  /** Query params of the upgrade URL. */
  query: Readonly<Record<string, string>>;
  /** Headers of the upgrade request. */
  headers: Headers;
};
