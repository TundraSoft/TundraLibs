/**
 * @fileoverview The JSON-RPC 2.0 pieces both halves of the protocol share: the
 * error codes, the error message and the plain-object check.
 *
 * @module
 */
import type { McpReply } from './types/mod.ts';

/** The JSON-RPC codes, then the ones the Model Context Protocol adds. */
export const RPC_CODES = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_VERSION: -32022,
});

export type RpcId = string | number;

/** A JSON object: not `null`, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** An error message. Without a readable request `id` it carries none, never `null`. */
export function errorMessage(
  id: RpcId | undefined,
  code: number,
  message: string,
  data?: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    ...(id === undefined ? {} : { id }),
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

/** {@link errorMessage} with the HTTP status it is sent under. */
export const failure = (
  status: McpReply['status'],
  id: RpcId | undefined,
  code: number,
  message: string,
  data?: unknown,
): McpReply => ({ status, body: errorMessage(id, code, message, data) });
