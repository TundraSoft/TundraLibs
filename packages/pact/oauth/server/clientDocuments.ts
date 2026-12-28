/**
 * @fileoverview Reading an OAuth client from the document its id is the
 * address of (OAuth Client ID Metadata Document). The address comes from a
 * stranger, so what is fetched, and what is believed, is kept narrow.
 *
 * @module
 */
import { isPublicIP } from '@tundralibs/utils';
import { PactError } from '../../errors/mod.ts';
import type {
  PactOAuthClientDocumentsOptions,
  PactOAuthServerClient,
} from '../../types/mod.ts';
import { readAddress } from './resourceMetadata.ts';

const MAX_ID_LENGTH = 2048;

/** The draft recommends 5 kilobytes. */
const MAX_DOCUMENT_BYTES = 5120;

const MAX_NAME_LENGTH = 200;

const MAX_TIMEOUT = 60;

/** Seconds a client is remembered: at most, and when no header says. */
const MAX_AGE = 86_400;
const DEFAULT_AGE = 300;

const MAX_REMEMBERED = 500;

/** A DNS name with a dot. No IP address ends in a label that starts with a
 * letter, and `new URL` has already written every spelling of one as such. */
const PUBLIC_NAME = /^(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*$/;

const PRIVATE_NAME = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/;

const JSON_TYPE = /^application\/(?:[a-z0-9.!#$&^_-]+\+)?json *(?:;|$)/i;

/** Control characters, line breaks, and what reorders the text around it. */
const UNSHOWABLE =
  // deno-lint-ignore no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;

/** The address of a document that may be asked for, before any lookup. */
function documentAddress(id: string): URL | null {
  if (id.length > MAX_ID_LENGTH) return null;
  // Also `http` on this machine, which has no public name.
  const url = readAddress(id);
  return url !== null && url.href === id && url.pathname !== '/' &&
      PUBLIC_NAME.test(url.hostname) && !PRIVATE_NAME.test(url.hostname)
    ? url
    : null;
}

/** The body, or `null` once it is larger than a document may be. */
async function readText(response: Response): Promise<string | null> {
  if (response.body === null) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_DOCUMENT_BYTES) return null;
    text += decoder.decode(value, { stream: true });
  }
}

const isText = (value: unknown): value is string => typeof value === 'string';

/** The client a document describes. Throws, or answers `null`, for others. */
function readClient(
  id: string,
  document: unknown,
): PactOAuthServerClient | null {
  const fields = document as Record<string, unknown>;
  const {
    client_id,
    client_name: name,
    client_uri: uri,
    grant_types: grantTypes,
    redirect_uris: redirects,
    token_endpoint_auth_method: auth = 'none',
  } = fields;
  if (
    client_id !== id || auth !== 'none' ||
    Object.keys(fields).some((field) => field.startsWith('client_secret')) ||
    !isText(name) || name.trim() === '' || name.length > MAX_NAME_LENGTH ||
    UNSHOWABLE.test(name) || !Array.isArray(redirects)
  ) {
    return null;
  }
  const redirectUris = redirects.filter((address) =>
    readAddress(address) !== null
  );
  if (redirectUris.length === 0) return null;
  return {
    id,
    name,
    redirectUris,
    // A link on the consent page, so never `javascript:`.
    ...(isText(uri) && readAddress(uri)?.protocol === 'https:' ? { uri } : {}),
    ...(Array.isArray(grantTypes)
      ? { grantTypes: grantTypes.filter(isText) }
      : {}),
  };
}

/** Seconds a `cache-control` header lets a client be remembered. */
function ageOf(header: string | null): number {
  if (header === null) return DEFAULT_AGE;
  if (/(?:^|[\s,])no-(?:store|cache)\b/i.test(header)) return 0;
  const age = /(?:^|[\s,])max-age=([^\s,]*)/i.exec(header)?.[1];
  if (age === undefined) return DEFAULT_AGE;
  const seconds = /^"?(\d+)"?$/.exec(age)?.[1] ?? 0;
  return Math.min(Number(seconds), MAX_AGE);
}

/**
 * Reads the client whose id is the `https://` address of its own document,
 * for the `getClient` hook of `oauthServer`. The answer is `null` for
 * everything it refuses, with no reason.
 *
 * It asks for a name with a dot, never for an IP address, `localhost`, or a
 * name under `.localhost`, `.local`, `.internal` or `.home.arpa`. It makes one
 * GET, follows no redirect, and reads at most 5 KB of JSON. Pass `lookup` where
 * the server can reach a private network: without it, a public name that
 * points into that network is fetched.
 *
 * A client is remembered in memory for as long as the document's
 * `cache-control` allows, at most a day, and for five minutes when it has none.
 *
 * @example
 * ```ts
 * import {
 *   clientDocuments,
 *   type PactOAuthServerClient,
 * } from '@tundralibs/pact/oauth/server';
 *
 * declare function findClient(id: string): Promise<PactOAuthServerClient | null>;
 *
 * const documents = clientDocuments();
 *
 * export const getClient = (id: string) =>
 *   id.startsWith('https://') ? documents(id) : findClient(id);
 * ```
 *
 * @throws {PactError} INVALID_OPTION for a `timeout` that is not above 0 and
 *   at most 60.
 */
export function clientDocuments(
  options: PactOAuthClientDocumentsOptions = {},
): (id: string) => Promise<PactOAuthServerClient | null> {
  const { allow, lookup, timeout = 5 } = options;
  if (!(timeout > 0 && timeout <= MAX_TIMEOUT)) {
    throw new PactError('INVALID_OPTION', {
      option: 'timeout',
      reason: `must be a number of seconds above 0 and at most ${MAX_TIMEOUT}`,
    });
  }
  const remembered = new Map<
    string,
    { client: PactOAuthServerClient; until: number }
  >();
  const pending = new Map<
    string,
    { client: Promise<PactOAuthServerClient | null>; stop: AbortController }
  >();

  const load = async (
    url: URL,
    signal: AbortSignal,
  ): Promise<PactOAuthServerClient | null> => {
    if (lookup !== undefined) {
      const addresses = await lookup(url.hostname);
      if (addresses.length === 0) return null;
      if (!addresses.every((address) => isPublicIP(address))) return null;
    }
    const send = options.fetch ?? globalThis.fetch;
    // Workers support neither `redirect: 'error'` nor `credentials`; a
    // redirect that is not followed is refused for its status.
    const response = await send(url.href, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal,
    });
    const { headers, status } = response;
    if (status !== 200 || !JSON_TYPE.test(headers.get('content-type') ?? '')) {
      return null;
    }
    const text = await readText(response);
    const client = text === null
      ? null
      : readClient(url.href, JSON.parse(text));
    const age = ageOf(headers.get('cache-control'));
    if (client !== null && age > 0) {
      remembered.set(client.id, { client, until: Date.now() + age * 1000 });
      if (remembered.size > MAX_REMEMBERED) {
        remembered.delete([...remembered.keys()][0]!);
      }
    }
    return client;
  };

  return async (id) => {
    const url = documentAddress(id);
    if (url === null) return null;
    if (allow !== undefined && await allow(url) !== true) return null;
    const known = remembered.get(id);
    if (known !== undefined && known.until > Date.now()) return known.client;
    let request = pending.get(id);
    if (request === undefined) {
      const stop = new AbortController();
      const client = load(url, stop.signal).catch(() => null);
      request = { client, stop };
      pending.set(id, request);
    }
    // Every caller keeps its own time: on Workers a request that is cancelled
    // takes its fetch and its timers along, and its promise never settles.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = await Promise.race([
      request.client,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeout * 1000);
      }),
    ]);
    clearTimeout(timer);
    // Also closes the connection of an answer that was not read to its end.
    request.stop.abort();
    pending.delete(id);
    return client;
  };
}
