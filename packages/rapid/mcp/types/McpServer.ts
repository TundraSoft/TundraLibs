/**
 * @fileoverview {@link McpServer} — what `mcp()` returns.
 *
 * @module
 */
import type { HTTPContext } from '../../context/mod.ts';
import type { RapidContextState } from '../../types/mod.ts';
import type { McpPromptOptions } from './McpPromptOptions.ts';
import type { McpToolOptions } from './McpToolOptions.ts';

/** One server's registrations, open until the app starts. */
export type McpServer<S extends RapidContextState = RapidContextState> = {
  /**
   * Add a tool. The handler returns the data itself: a string is sent as text,
   * any other JSON value as JSON, and `undefined` as an empty result.
   *
   * @throws {RapidError} RAPID_CONFIG for a name the protocol does not allow or
   *   one already taken, a schema that cannot be published, or an app that has
   *   started.
   */
  tool<I = Record<string, never>>(
    name: string,
    options: McpToolOptions<I>,
    handler: (input: NoInfer<I>, ctx: HTTPContext<S>) => unknown,
  ): McpServer<S>;
  /**
   * Add a prompt. The handler returns its text.
   *
   * @throws {RapidError} RAPID_CONFIG as for a tool, or for an argument listed
   *   twice.
   */
  prompt(
    name: string,
    options: McpPromptOptions,
    handler: (
      args: Readonly<Record<string, string>>,
      ctx: HTTPContext<S>,
    ) => string | Promise<string>,
  ): McpServer<S>;
};
