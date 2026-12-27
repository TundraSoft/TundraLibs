/**
 * @fileoverview The rules a name and a published schema follow.
 *
 * @module
 */
import { isRecord } from './jsonRpc.ts';

/** Whether `name` is one the protocol allows for a tool: 1 to 128 of `A-Z a-z 0-9 _ - .`. */
export const isName = (name: unknown): name is string =>
  typeof name === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(name);

/**
 * Why `schema` cannot be published as a tool's input, or `undefined` when it
 * can. An `x-mcp-header` in it would oblige the server to check headers of its
 * own for the tool, which this one does not do.
 */
export function refuseInputSchema(schema: unknown): string | undefined {
  if (!isRecord(schema) || schema.type !== 'object') {
    return 'must describe an object at its root';
  }
  return JSON.stringify(schema).includes('"x-mcp-header":')
    ? "must not use 'x-mcp-header'"
    : undefined;
}
