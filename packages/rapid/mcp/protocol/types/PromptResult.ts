/**
 * @fileoverview {@link McpPromptResult} — what a prompt request came to.
 *
 * @module
 */

/** The prompt's text, or the JSON-RPC error that answers instead. */
export type McpPromptResult =
  | { description: string; text: string }
  | { error: { code: number; message: string; data?: unknown } };
