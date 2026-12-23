/**
 * @fileoverview {@link callTool} — run a command as an agent tool.
 *
 * @module
 */

import { chunksOf } from '../bodies.ts';
import { ModuleError } from '../errors/mod.ts';
import type { ModuleHost } from '../Host.ts';
import type {
  ModuleCaller,
  ModuleFile,
  ModuleLink,
  ModuleOutput,
  ModulePage,
  ModulePointSpec,
  ModuleStream,
  ModuleToolCallOptions,
  ModuleToolContent,
  ModuleToolResult,
} from '../types/mod.ts';
import { decode, encode } from './base64.ts';
import { pointsByTool } from './describeTools.ts';

const text = (value: unknown): ModuleToolContent => ({
  type: 'text',
  text: typeof value === 'string' ? value : JSON.stringify(value ?? null),
});

const isText = (type: string): boolean =>
  /^text\/|[/+](json|xml|yaml|csv|javascript)\s*(;|$)/i.test(type);

/** Each upload's base64 `data` as a body. */
function withFiles(
  { uploads = {} }: ModulePointSpec,
  input: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const files = Object.keys(uploads).filter((name) =>
    typeof (input[name] as { data?: unknown } | undefined)?.data === 'string'
  ).map((name) => {
    const { data, ...facts } = input[name] as { data: string };
    try {
      return [name, { ...facts, body: decode(data) }];
    } catch {
      throw new ModuleError(
        'INVALID',
        'INPUT_INVALID',
        'Some input is not valid',
        { fields: { [name]: 'Send the content as base64' } },
      );
    }
  });
  return { ...input, ...Object.fromEntries(files) };
}

async function fileContent(
  { name, type, body }: ModuleFile,
  maxBytes: number,
): Promise<ModuleToolContent> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunksOf(body)) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw new ModuleError(
        'INVALID',
        'RESULT_TOO_LARGE',
        `'${name}' is longer than the ${maxBytes} bytes a tool may answer with`,
      );
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(
    await new Blob(chunks as BlobPart[]).arrayBuffer(),
  );
  return isText(type) ? text(new TextDecoder().decode(bytes)) : {
    type: 'resource',
    resource: {
      uri: `file:///${encodeURIComponent(name)}`,
      mimeType: type,
      blob: encode(bytes),
    },
  };
}

/** Whole rows while they fit, one JSON value per line. */
async function streamContent(
  { rows }: ModuleStream<unknown>,
  maxBytes: number,
): Promise<ModuleToolContent[]> {
  const lines: string[] = [];
  let left = maxBytes;
  for await (const row of rows) {
    const line = JSON.stringify(row ?? null);
    left -= new TextEncoder().encode(line).byteLength + 1;
    if (left < 0) {
      return [
        text(lines.join('\n')),
        text(`Cut after ${lines.length} rows; there are more.`),
      ];
    }
    lines.push(line);
  }
  return [text(lines.join('\n'))];
}

async function contentOf(
  kind: ModuleOutput['kind'],
  result: unknown,
  maxBytes: number,
): Promise<ModuleToolContent[]> {
  switch (kind) {
    case 'nothing':
      return [text('Done')];
    case 'page': {
      const { rows, page, size, total } = result as ModulePage<unknown>;
      return [text({ rows, page, size, total })];
    }
    case 'link': {
      const { url, name = url, type } = result as ModuleLink;
      return [{
        type: 'resource_link',
        uri: url,
        name,
        ...(type === undefined ? {} : { mimeType: type }),
      }];
    }
    case 'file':
      return [await fileContent(result as ModuleFile, maxBytes)];
    case 'stream':
      return await streamContent(result as ModuleStream<unknown>, maxBytes);
    default:
      return [text(result)];
  }
}

/** The refusal in words an agent can act on. */
const refusalOf = (error: ModuleError): string =>
  [
    `${error.code}: ${error.message}`,
    ...Object.entries(error.fields ?? {}).map(([field, problem]) =>
      `${field}: ${problem}`
    ),
    ...(error.retryAfter === undefined
      ? []
      : [`Try again in ${Math.ceil(error.retryAfter)} seconds`]),
  ].join('\n');

/**
 * Run the tool `name` for `caller`. The answer has the shape a Model Context
 * Protocol `tools/call` returns. A refusal by the module, an unknown tool
 * among them, is an answer with `isError`.
 *
 * It asks nobody before a tool that removes something: whoever shows the
 * tools to an agent decides that, from `destructiveHint`.
 *
 * @throws Whatever the command throws that is no `ModuleError`; and
 *   {@link HostError} as {@link describeTools} does.
 */
export async function callTool(
  host: ModuleHost,
  name: string,
  input: Readonly<Record<string, unknown>> = {},
  caller?: ModuleCaller,
  { maxBytes = 100_000 }: ModuleToolCallOptions = {},
): Promise<ModuleToolResult> {
  try {
    const point = pointsByTool(host).get(name);
    if (point === undefined) {
      throw new ModuleError(
        'NOT_FOUND',
        'TOOL_UNKNOWN',
        `There is no tool '${name}'`,
      );
    }
    const result = await host.command(
      point.command,
      withFiles(point, input),
      caller,
    );
    return { content: await contentOf(point.output.kind, result, maxBytes) };
  } catch (error) {
    if (!(error instanceof ModuleError)) throw error;
    return { content: [text(refusalOf(error))], isError: true };
  }
}
