/**
 * @fileoverview {@link answer} — runs one checked request against a host and
 * shapes the result for the version the client speaks.
 *
 * @module
 */
import { failure, isRecord, RPC_CODES } from './jsonRpc.ts';
import type {
  McpHost,
  McpReply,
  McpRequest,
  McpTool,
  McpToolResult,
} from './types/mod.ts';
import { MODERN_VERSION, SUPPORTED_VERSIONS } from './versions.ts';

/** A tool as `version` knows it. */
function publishTool(tool: McpTool, version: string): McpTool {
  // Before 2026-07-28 structured content is an object, so its schema is one.
  return version === MODERN_VERSION || tool.outputSchema?.type === 'object'
    ? tool
    : { ...tool, outputSchema: undefined };
}

/** The `tools/call` result of `outcome` in `version`. */
function toolResult(
  { text, data, isError }: McpToolResult,
  version: string,
): Record<string, unknown> {
  const structured = data !== undefined &&
    (version === MODERN_VERSION ||
      (typeof data === 'object' && text?.startsWith('{') === true));
  return {
    content: text === undefined ? [] : [{ type: 'text', text }],
    ...(structured ? { structuredContent: data } : {}),
    ...(isError ? { isError } : {}),
  };
}

/** Answer `request` with what `host` offers. */
export async function answer(
  request: McpRequest,
  host: McpHost,
): Promise<McpReply> {
  const { id, method, params, version } = request;
  const modern = version === MODERN_VERSION;
  const serverInfo = { name: host.name, version: host.version };
  const capabilities = {
    ...(host.tools === undefined ? {} : { tools: {} }),
    ...(host.prompts === undefined ? {} : { prompts: {} }),
  };
  const about = {
    capabilities,
    ...(host.instructions === undefined
      ? {}
      : { instructions: host.instructions }),
  };
  const reply = (result: Record<string, unknown>): McpReply => ({
    status: 200,
    body: {
      jsonrpc: '2.0',
      id,
      result: modern
        ? {
          resultType: 'complete',
          ...result,
          _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo },
        }
        : result,
    },
  });
  const invalid = (message: string) =>
    failure(200, id, RPC_CODES.INVALID_PARAMS, message);
  /** What the modern version asks of every result a client may keep. */
  const kept = modern ? { ttlMs: host.ttlMs, cacheScope: host.cacheScope } : {};
  // Every list is one page, so no cursor was ever handed out.
  const listed = async (
    key: string,
    entries: () => Promise<unknown[]>,
  ) =>
    params.cursor === undefined
      ? reply({ [key]: await entries(), ...kept })
      : invalid('Invalid cursor');
  const called = (
    run: (name: string, args: Record<string, unknown>) => Promise<McpReply>,
  ) => {
    const { name, arguments: args = {} } = params;
    if (typeof name !== 'string') {
      return invalid('params.name must be a string');
    }
    return isRecord(args)
      ? run(name, args)
      : invalid('params.arguments must be an object');
  };

  const { tools, prompts } = host;
  if (modern && method === 'server/discover') {
    return reply({ supportedVersions: SUPPORTED_VERSIONS, ...about, ...kept });
  }
  if (!modern && method === 'initialize') {
    return reply({ protocolVersion: version, serverInfo, ...about });
  }
  if (!modern && method === 'ping') return reply({});
  if (tools !== undefined && method === 'tools/list') {
    return await listed(
      'tools',
      async () =>
        (await tools.list()).map((tool) => publishTool(tool, version)),
    );
  }
  if (tools !== undefined && method === 'tools/call') {
    return await called(async (name, input) => {
      const outcome = await tools.call(name, input);
      return outcome === undefined
        ? invalid(`Unknown tool: ${name}`)
        : reply(toolResult(outcome, version));
    });
  }
  if (prompts !== undefined && method === 'prompts/list') {
    return await listed('prompts', () => prompts.list());
  }
  if (prompts !== undefined && method === 'prompts/get') {
    return await called(async (name, args) => {
      const outcome = await prompts.get(name, args);
      if (outcome === undefined) return invalid(`Unknown prompt: ${name}`);
      if ('error' in outcome) {
        const { code, message, data } = outcome.error;
        return failure(200, id, code, message, data);
      }
      const { description, text } = outcome;
      return reply({
        description,
        messages: [{ role: 'user', content: { type: 'text', text } }],
      });
    });
  }
  return failure(
    modern ? 404 : 200,
    id,
    RPC_CODES.METHOD_NOT_FOUND,
    `Method not found: ${method}`,
  );
}
