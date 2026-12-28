/**
 * @fileoverview {@link McpPrompt} — a prompt as `prompts/list` publishes it.
 *
 * @module
 */
import type { McpPromptArgument } from './PromptArgument.ts';

/** A prompt as the newest supported protocol version publishes it. */
export type McpPrompt = {
  name: string;
  title?: string;
  description: string;
  arguments?: readonly McpPromptArgument[];
};
