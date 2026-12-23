/**
 * @fileoverview {@link describeTools} — a host's commands as agent tools.
 *
 * @module
 */

import { HostError } from '../errors/mod.ts';
import type { ModuleHost } from '../Host.ts';
import type {
  ModuleCaller,
  ModulePointSpec,
  ModuleTool,
} from '../types/mod.ts';

/** What model providers accept as a tool's name. */
const NAME = /^[a-zA-Z0-9_-]{1,128}$/;

/**
 * Every access point by its tool name, but for the `unlisted` ones.
 *
 * @throws {HostError} When a command makes no tool name, or two make the same.
 */
export function pointsByTool(host: ModuleHost): Map<string, ModulePointSpec> {
  const tools = new Map<string, ModulePointSpec>();
  for (const point of host.spec().modules.flatMap(({ points }) => points)) {
    if (point.unlisted) continue;
    const name = point.command.replaceAll('.', '_');
    const twin = tools.get(name);
    if (twin !== undefined) {
      throw new HostError(
        `${twin.command} and ${point.command} are both the tool '${name}'`,
      );
    }
    if (!NAME.test(name)) {
      throw new HostError(
        `${point.command} is no tool name: use letters, digits, '.', '_' and '-', at most 128`,
      );
    }
    tools.set(name, point);
  }
  return tools;
}

/** The input as an agent sends it: a file is an object with base64 `data`. */
function inputSchemaOf(
  { input, uploads = {} }: ModulePointSpec,
): Record<string, unknown> {
  // guardian's own `hasDefault` is no JSON schema keyword, and some readers
  // refuse a schema for one they do not know.
  const schema = JSON.parse(
    JSON.stringify(input),
    (key, value) => key === 'hasDefault' && value === true ? undefined : value,
  ) as { properties: Record<string, unknown> };
  for (const [name, { maxSize, types }] of Object.entries(uploads)) {
    schema.properties[name] = {
      type: 'object',
      description: `A file of at most ${maxSize} bytes, one of: ${
        types.join(', ')
      }`,
      properties: {
        name: { type: 'string', description: 'The file name' },
        type: { type: 'string', description: 'The media type' },
        data: { type: 'string', contentEncoding: 'base64' },
      },
      required: ['name', 'type', 'data'],
      additionalProperties: false,
    };
  }
  return schema;
}

/**
 * Every command `caller` may run, as a tool: what an agent-tools endpoint
 * lists. Without a caller, the open ones.
 *
 * @throws {HostError} When a command makes no tool name, or two make the same.
 */
export const describeTools = (
  host: ModuleHost,
  caller?: ModuleCaller,
): ModuleTool[] =>
  [...pointsByTool(host)]
    .filter(([, { command }]) => host.allows(command, caller))
    .map(([name, point]) => ({
      name,
      description: point.summary,
      inputSchema: inputSchemaOf(point),
      annotations: {
        readOnlyHint: point.effect === 'read',
        destructiveHint: point.effect === 'remove',
      },
    }));
