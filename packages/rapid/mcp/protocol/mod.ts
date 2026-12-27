/**
 * @fileoverview The Model Context Protocol over one HTTP address, with nothing
 * of rapid in it: {@link readRequest} judges a message and its headers,
 * {@link answer} runs a request against a {@link McpHost}. Package-internal.
 *
 * @module
 */
export { answer } from './answer.ts';
export { errorMessage, failure, isRecord, RPC_CODES } from './jsonRpc.ts';
export { isName, refuseInputSchema } from './names.ts';
export { readArguments } from './readArguments.ts';
export { readRequest } from './readRequest.ts';
export type {
  McpHost,
  McpPrompt,
  McpPromptArgument,
  McpPromptResult,
  McpReply,
  McpRequest,
  McpTool,
  McpToolAnnotations,
  McpToolResult,
} from './types/mod.ts';
