/**
 * @fileoverview {@link McpPromptOptions} — what a prompt declares.
 *
 * @module
 */
import type { McpPromptArgument } from '../protocol/mod.ts';

/** What a prompt declares. */
export type McpPromptOptions = {
  /** What the prompt is for. */
  description: string;
  /** The name people see. */
  title?: string;
  /** The arguments it takes, every one a string. */
  arguments?: readonly McpPromptArgument[];
  /** Who may read it, judged by `app.auth()`. Absent means public. */
  access?: string;
};
