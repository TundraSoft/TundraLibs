/**
 * @fileoverview {@link readRequest} — decides what one POST is before anything
 * runs: a request to answer, a notification to accept, or a message to refuse.
 *
 * @module
 */
import { failure, isRecord, RPC_CODES, type RpcId } from './jsonRpc.ts';
import type { McpReply, McpRequest } from './types/mod.ts';
import {
  LEGACY_VERSIONS,
  MODERN_VERSION,
  SUPPORTED_VERSIONS,
} from './versions.ts';

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
const META_CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities';

/** The methods whose `params.name` the `Mcp-Name` header repeats. */
const NAMED_METHODS: readonly string[] = ['tools/call', 'prompts/get'];

const BASE64_PREFIX = '=?base64?';
const BASE64_SUFFIX = '?=';

const isId = (value: unknown): value is RpcId =>
  typeof value === 'string' || Number.isInteger(value);

/** An `Mcp-Name` value, decoded when it is in the Base64 form; `undefined` when it cannot be read. */
function decodeName(value: string): string | undefined {
  if (!value.startsWith(BASE64_PREFIX) || !value.endsWith(BASE64_SUFFIX)) {
    return /^[\t\x20-\x7e]*$/.test(value) ? value : undefined;
  }
  try {
    const binary = atob(
      value.slice(BASE64_PREFIX.length, -BASE64_SUFFIX.length),
    );
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
  } catch {
    return undefined;
  }
}

/** Why a header does not repeat the body's value, or `undefined` when it does. */
function mismatch(
  header: string,
  sent: string | null,
  value: string,
  read: (sent: string) => string | undefined = (raw) => raw,
): string | undefined {
  if (sent === null) return `Header mismatch: ${header} header is required`;
  return read(sent) === value
    ? undefined
    : `Header mismatch: ${header} header value '${sent}' does not match body value '${value}'`;
}

const unsupported = (id: RpcId | undefined, requested: string): McpReply =>
  failure(
    400,
    id,
    RPC_CODES.UNSUPPORTED_VERSION,
    'Unsupported protocol version',
    { supported: SUPPORTED_VERSIONS, requested },
  );

/** The version an `initialize` agrees on: the one asked for, or the newest it could be. */
const agreed = (asked: unknown): string =>
  LEGACY_VERSIONS.find((version) => version === asked) ?? LEGACY_VERSIONS[0]!;

/**
 * Read one parsed message and the headers it came with.
 *
 * A message that carries its version in `_meta` is judged by that version's
 * rules, which repeat parts of the body in headers. Any other message is of the
 * older kind, whose version is the header's.
 *
 * @returns the request to answer, or the reply that already answers it.
 */
export function readRequest(
  message: unknown,
  headers: Headers,
): McpRequest | McpReply {
  if (Array.isArray(message)) {
    return failure(
      400,
      undefined,
      RPC_CODES.INVALID_REQUEST,
      'Batches are not supported: send one message per request',
    );
  }
  const id = isRecord(message) && isId(message.id) ? message.id : undefined;
  if (
    !isRecord(message) || message.jsonrpc !== '2.0' ||
    typeof message.method !== 'string' ||
    (id === undefined && Object.hasOwn(message, 'id'))
  ) {
    return failure(
      400,
      id,
      RPC_CODES.INVALID_REQUEST,
      'Not a JSON-RPC 2.0 request',
    );
  }
  const { method, params = {} } = message;
  const named = headers.get('mcp-protocol-version');
  if (id === undefined) {
    if (named !== null && !SUPPORTED_VERSIONS.includes(named)) {
      return unsupported(id, named);
    }
    return method.startsWith('notifications/') ? { status: 202 } : failure(
      400,
      id,
      RPC_CODES.INVALID_REQUEST,
      `'${method}' needs an id: only notifications go without one`,
    );
  }
  const invalid = (text: string) =>
    failure(400, id, RPC_CODES.INVALID_PARAMS, text);
  const mismatched = (reason: string) =>
    failure(400, id, RPC_CODES.HEADER_MISMATCH, reason);
  if (!isRecord(params)) return invalid('params must be an object');

  const meta = isRecord(params._meta) ? params._meta : {};
  const asked = meta[META_VERSION];
  if (asked === undefined) {
    if (method === 'initialize') {
      return { id, method, params, version: agreed(params.protocolVersion) };
    }
    if (named === null) {
      return mismatched('MCP-Protocol-Version header is required');
    }
    if (named === MODERN_VERSION) {
      return invalid(`params._meta['${META_VERSION}'] is required`);
    }
    return LEGACY_VERSIONS.includes(named)
      ? { id, method, params, version: named }
      : unsupported(id, named);
  }
  if (typeof asked !== 'string') {
    return invalid(`params._meta['${META_VERSION}'] must be a string`);
  }
  const wrongVersion = mismatch('MCP-Protocol-Version', named, asked);
  if (wrongVersion !== undefined) return mismatched(wrongVersion);
  if (!SUPPORTED_VERSIONS.includes(asked)) return unsupported(id, asked);
  if (asked !== MODERN_VERSION) return { id, method, params, version: asked };

  if (!isRecord(meta[META_CAPABILITIES])) {
    return invalid(`params._meta['${META_CAPABILITIES}'] is required`);
  }
  const wrongMethod = mismatch('Mcp-Method', headers.get('mcp-method'), method);
  if (wrongMethod !== undefined) return mismatched(wrongMethod);
  if (NAMED_METHODS.includes(method)) {
    if (typeof params.name !== 'string') {
      return invalid('params.name must be a string');
    }
    const wrongName = mismatch(
      'Mcp-Name',
      headers.get('mcp-name'),
      params.name,
      decodeName,
    );
    if (wrongName !== undefined) return mismatched(wrongName);
  }
  return { id, method, params, version: asked };
}
