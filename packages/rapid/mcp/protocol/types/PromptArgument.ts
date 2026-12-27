/**
 * @fileoverview {@link McpPromptArgument} — one argument of a prompt.
 *
 * @module
 */

/** One argument of a prompt. Its value is always a string. */
export type McpPromptArgument = {
  name: string;
  title?: string;
  description?: string;
  /** Refuse a request without it. */
  required?: boolean;
};
