/**
 * @fileoverview {@link McpHost} — what the protocol needs from whatever serves
 * the tools and prompts.
 *
 * @module
 */
import type { McpPrompt } from './Prompt.ts';
import type { McpPromptResult } from './PromptResult.ts';
import type { McpTool } from './Tool.ts';
import type { McpToolResult } from './ToolResult.ts';

/**
 * What a server offers one caller. Without `tools` or `prompts` it claims no
 * such capability and does not know the methods. `call` and `get` answer
 * `undefined` for a name they do not have.
 */
export type McpHost = {
  name: string;
  version: string;
  instructions?: string;
  /** How long a client may keep a list, in milliseconds. */
  ttlMs: number;
  /** `'public'` only when every caller is given the same lists. */
  cacheScope: 'public' | 'private';
  tools?: {
    list(): Promise<McpTool[]>;
    call(
      name: string,
      input: Record<string, unknown>,
    ): Promise<McpToolResult | undefined>;
  };
  prompts?: {
    list(): Promise<McpPrompt[]>;
    get(
      name: string,
      args: Record<string, unknown>,
    ): Promise<McpPromptResult | undefined>;
  };
};
