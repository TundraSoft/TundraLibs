/**
 * @fileoverview {@link McpReply} — what one POST is answered with.
 *
 * @module
 */

/** The HTTP status and the JSON-RPC message; no `body` for an accepted notification. */
export type McpReply = {
  status: 200 | 202 | 400 | 404;
  body?: Record<string, unknown>;
};
