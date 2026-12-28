/**
 * @fileoverview {@link McpRequest} — one JSON-RPC request, checked.
 *
 * @module
 */

/** One request whose message, version and headers all passed. */
export type McpRequest = {
  id: string | number;
  method: string;
  params: Record<string, unknown>;
  /** The protocol revision that answers it, one of the supported versions. */
  version: string;
};
