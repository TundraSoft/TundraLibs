/**
 * @fileoverview `@tundralibs/rapid/mcp` — serve tools and prompts to AI
 * clients over the Model Context Protocol, each one an action of the app with
 * its own `access`.
 *
 * @example
 * ```ts ignore
 * import { mcp } from '@tundralibs/rapid/mcp';
 *
 * const ai = mcp(app, { path: '/mcp' });
 * ai.tool('create_link', {
 *   description: 'Create a short link',
 *   input: LinkInput,
 *   access: 'Links:CREATE',
 * }, (input) => createLink(input));
 * ```
 * @module
 */
export { mcp } from './mcp.ts';
export type { McpPromptArgument, McpToolAnnotations } from './protocol/mod.ts';
export type {
  McpOptions,
  McpPromptOptions,
  McpServer,
  McpToolOptions,
} from './types/mod.ts';
