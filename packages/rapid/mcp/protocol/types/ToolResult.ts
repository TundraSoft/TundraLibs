/**
 * @fileoverview {@link McpToolResult} — what a tool call came to.
 *
 * @module
 */

/** What a tool call came to, before a protocol version shapes it. */
export type McpToolResult = {
  /** The one text block; absent for an empty result. */
  text?: string;
  /** The value `text` is the JSON of, when there is one. */
  data?: unknown;
  /** The call failed and `text` says why, for the model to read. */
  isError?: true;
};
