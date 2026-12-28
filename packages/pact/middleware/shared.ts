/**
 * @fileoverview Framework-neutral middleware pieces: the carrier
 * configuration (which header, which prefix, per scheme), credential
 * extraction, HMAC payload rendering, and the PactError → HTTP status
 * mapping. The core and the per-framework adapters are glue over these.
 *
 * @module
 */
import type {
  PactMiddlewareConfig,
  PactMiddlewareOptions,
  PactMiddlewareRequest,
} from './types/mod.ts';
import type { PactCredential } from '../types/mod.ts';
import { PACT_AUTH_FAILURE_CODES, PactError } from '../errors/mod.ts';
import {
  compileTemplate,
  contentDigest,
  REQUEST_TEMPLATE,
  RESPONSE_TEMPLATE,
} from './template.ts';
import { resolveResources, resourceAt } from './resources.ts';

/** Schemes accepted when `options.schemes` is not given (HMAC joins
 * them only when `options.hmac` is configured). */
export const DEFAULT_SCHEMES: readonly PactCredential['scheme'][] = [
  'BEARER',
  'BASIC',
  'APIKEY',
];

/** The token that opens a signature header carrying a public-key
 * signature (SIGNATURE) instead of an HMAC: `Signature <base64>`. */
const SIGNATURE_TOKEN = 'Signature';

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true });

/**
 * Whether the request carries a body. The raw bytes settle it when the
 * adapter can see them; otherwise the framing headers do — a parser may
 * have consumed the stream before the adapter ran.
 */
export function hasBody(
  req: PactMiddlewareRequest,
  raw: Uint8Array | string | null,
): boolean {
  if (raw !== null) return raw.length > 0;
  const length = req.header('content-length');
  return (length !== null && length.trim() !== '0') ||
    req.header('transfer-encoding') !== null;
}

/**
 * Decode Basic base64 bytes as UTF-8 (RFC 7617), falling back to
 * Latin-1 (legacy RFC 2617 clients) when the bytes are not valid UTF-8.
 */
function decodeBasic(encoded: string): string | null {
  let latin1: string;
  try {
    latin1 = atob(encoded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(latin1.length);
  for (let i = 0; i < latin1.length; i++) bytes[i] = latin1.charCodeAt(i);
  try {
    return UTF8_STRICT.decode(bytes);
  } catch {
    return latin1;
  }
}

/**
 * An empty prefix reads the whole header, so it must not share that
 * header with another enabled prefixed carrier — it would shadow it.
 *
 * @throws {PactError} INVALID_OPTION on such a clash.
 */
function rejectShadowingPrefix(config: PactMiddlewareConfig): void {
  const prefixed: [PactCredential['scheme'], string, string, string][] = [
    ['BEARER', 'bearer.prefix', config.bearer.header, config.bearer.prefix],
    ['BASIC', 'basic.prefix', config.basic.header, config.basic.prefix],
  ];
  if ('header' in config.apiKey) {
    prefixed.push([
      'APIKEY',
      'apiKey.prefix',
      config.apiKey.header,
      config.apiKey.prefix,
    ]);
  }
  // The bearer carrier is read at an `oauth` resource even when unlisted.
  const enabled = (scheme: PactCredential['scheme']): boolean =>
    config.schemes.has(scheme) ||
    (scheme === 'BEARER' && config.oauth.length > 0);
  for (const [scheme, option, name, value] of prefixed) {
    if (value !== '' || !enabled(scheme)) continue;
    const clash = prefixed.find(([other, , otherName]) =>
      other !== scheme && otherName === name && enabled(other)
    );
    if (clash !== undefined) {
      throw new PactError('INVALID_OPTION', {
        option,
        reason: `an empty prefix on '${name}' would shadow the ${
          clash[0]
        } carrier`,
      });
    }
  }
}

/**
 * Resolve the options once: defaults in, header names lowercased and
 * validated, prefixes checked, HMAC templates compiled.
 *
 * @throws {PactError} INVALID_OPTION on a malformed header name, a
 *   prefix containing whitespace, an empty prefix on a header another
 *   enabled carrier also reads, a non-positive `maxSkew`, a template that
 *   fails to compile, `'OAUTH'` in `schemes`, or an `oauth` resource with
 *   an address or scope that cannot be used.
 */
export function resolveOptions(
  options: PactMiddlewareOptions = {},
): PactMiddlewareConfig {
  const invalid = (option: string, reason: string): never => {
    throw new PactError('INVALID_OPTION', { option, reason });
  };
  const header = (option: string, value: string): string => {
    if (!HEADER_NAME.test(value)) {
      invalid(option, `'${value}' is not a valid header name`);
    }
    return value.toLowerCase();
  };
  const prefix = (option: string, value: string): string => {
    if (/\s/.test(value)) invalid(option, `'${value}' contains whitespace`);
    return value;
  };
  const hmac = options.hmac ?? {};
  const maxSkew = hmac.maxSkew ?? 300;
  if (!Number.isFinite(maxSkew) || maxSkew <= 0) {
    invalid(
      'hmac.maxSkew',
      `${String(maxSkew)} is not a positive number of seconds`,
    );
  }
  if (options.schemes?.includes('OAUTH')) {
    invalid('schemes', "'OAUTH' is turned on by the oauth option");
  }
  const apiKey = options.apiKey ?? {};
  const config: PactMiddlewareConfig = {
    schemes: new Set(
      options.schemes ??
        (options.hmac === undefined
          ? DEFAULT_SCHEMES
          : [...DEFAULT_SCHEMES, 'HMAC']),
    ),
    bearer: {
      header: header(
        'bearer.header',
        options.bearer?.header ?? 'authorization',
      ),
      prefix: prefix('bearer.prefix', options.bearer?.prefix ?? 'Bearer'),
    },
    basic: {
      header: header('basic.header', options.basic?.header ?? 'authorization'),
      prefix: prefix('basic.prefix', options.basic?.prefix ?? 'Basic'),
      credential: options.basic?.credential ?? 'user',
    },
    apiKey: 'keyHeader' in apiKey
      ? {
        keyHeader: header('apiKey.keyHeader', apiKey.keyHeader),
        secretHeader: header('apiKey.secretHeader', apiKey.secretHeader),
      }
      : {
        header: header('apiKey.header', apiKey.header ?? 'authorization'),
        prefix: prefix('apiKey.prefix', apiKey.prefix ?? 'ApiKey'),
      },
    hmac: {
      keyHeader: header('hmac.keyHeader', hmac.keyHeader ?? 'x-key-id'),
      signatureHeader: header(
        'hmac.signatureHeader',
        hmac.signatureHeader ?? 'x-signature',
      ),
      timestampHeader: header(
        'hmac.timestampHeader',
        hmac.timestampHeader ?? 'x-timestamp',
      ),
      nonceHeader: header('hmac.nonceHeader', hmac.nonceHeader ?? 'x-nonce'),
      template: compileTemplate(hmac.template ?? REQUEST_TEMPLATE, 'request'),
      response: hmac.response === false
        ? null
        : compileTemplate(hmac.response ?? RESPONSE_TEMPLATE, 'response'),
      algorithm: hmac.algorithm ?? 'SHA-256',
      maxSkew,
    },
    encryption: options.encryption === undefined ? null : {
      enc: options.encryption.enc ?? 'A256GCM',
      required: options.encryption.required ?? false,
    },
    oauth: resolveResources(options.oauth),
  };
  rejectShadowingPrefix(config);
  return config;
}

/** The query string with its leading `?`, or `''` — the RFC 9421
 * `@query`. A bare `?` reads as no query, as `URL.search` does. */
export function queryOf(req: PactMiddlewareRequest): string {
  if (req.query === undefined || req.query === '' || req.query === '?') {
    return '';
  }
  return req.query.startsWith('?') ? req.query : `?${req.query}`;
}

/** True for integer Unix seconds within `maxSkew` seconds of now — the
 * HMAC freshness rule `createPactMiddleware` applies. */
export function isFreshTimestamp(
  value: string | null,
  maxSkew: number,
): boolean {
  if (value === null || !/^\d{1,12}$/.test(value)) return false;
  return Math.abs(Math.floor(Date.now() / 1000) - Number(value)) <= maxSkew;
}

/** The token after a case-insensitive `<prefix> `; the whole value when
 * the prefix is `''`; null when the prefix does not match. */
function afterPrefix(value: string, prefix: string): string | null {
  if (prefix === '') return value;
  if (
    value.length > prefix.length &&
    value.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() &&
    value[prefix.length] === ' '
  ) {
    return value.slice(prefix.length + 1).trim();
  }
  return null;
}

/** `id:secret` split on the first colon (secrets may contain colons). */
function splitPair(value: string): [string, string] | null {
  const separator = value.indexOf(':');
  if (separator === -1) return null;
  return [value.slice(0, separator), value.slice(separator + 1)];
}

/** The value the carrier presents on its header, past the prefix. */
function carried(
  req: PactMiddlewareRequest,
  carrier: { header: string; prefix: string },
): string | null {
  const value = req.header(carrier.header);
  return value === null ? null : afterPrefix(value, carrier.prefix);
}

/**
 * Bearer: `undefined` = not presented or not accepted, null = presented but
 * empty. A session token, except at an `oauth` resource, where it is an
 * access token for it; one that cannot be placed is for the empty address,
 * which pact always refuses.
 */
function readBearer(
  req: PactMiddlewareRequest,
  config: PactMiddlewareConfig,
): PactCredential | null | undefined {
  const resource = resourceAt(req, config.oauth);
  if (resource === undefined && !config.schemes.has('BEARER')) return undefined;
  const token = carried(req, config.bearer);
  if (token === null) return undefined;
  if (token === '') return null;
  return resource === undefined
    ? { scheme: 'BEARER', token }
    : { scheme: 'OAUTH', token, resource: resource?.url ?? '' };
}

/** Basic: a user pair, or an API key pair when so configured. */
function readBasic(
  req: PactMiddlewareRequest,
  config: PactMiddlewareConfig,
): PactCredential | null | undefined {
  const encoded = carried(req, config.basic);
  if (encoded === null) return undefined;
  const decoded = decodeBasic(encoded);
  if (decoded === null) return null;
  const pair = splitPair(decoded);
  if (pair === null) return null;
  return config.basic.credential === 'apiKey'
    ? { scheme: 'APIKEY', keyId: pair[0], secret: pair[1] }
    : { scheme: 'BASIC', identifier: pair[0], password: pair[1] };
}

/** API key: one prefixed header, or the two-header form. */
function readApiKey(
  req: PactMiddlewareRequest,
  config: PactMiddlewareConfig,
): PactCredential | null | undefined {
  if ('keyHeader' in config.apiKey) {
    const keyId = req.header(config.apiKey.keyHeader);
    const secret = req.header(config.apiKey.secretHeader);
    if (keyId === null || secret === null) return undefined;
    return { scheme: 'APIKEY', keyId, secret };
  }
  const raw = carried(req, config.apiKey);
  if (raw === null) return undefined;
  const pair = splitPair(raw);
  return pair === null
    ? null
    : { scheme: 'APIKEY', keyId: pair[0], secret: pair[1] };
}

const READERS = {
  BEARER: readBearer,
  BASIC: readBasic,
  APIKEY: readApiKey,
} as const;

/**
 * What a request carries, before any body work: a credential of one of
 * the header-only schemes, the signed-request headers of HMAC or
 * SIGNATURE (the signed payload is rendered separately, after the
 * freshness check), or nothing. A signature header whose value opens
 * with the `Signature` token is SIGNATURE, any other value HMAC. A
 * malformed carrier reads as nothing.
 */
export function readCarrier(
  req: PactMiddlewareRequest,
  config: PactMiddlewareConfig,
):
  | { kind: 'credential'; credential: PactCredential }
  | {
    kind: 'signed';
    scheme: 'HMAC' | 'SIGNATURE';
    keyId: string;
    signature: string;
  }
  | null {
  for (const scheme of ['BEARER', 'BASIC', 'APIKEY'] as const) {
    if (scheme !== 'BEARER' && !config.schemes.has(scheme)) continue;
    const credential = READERS[scheme](req, config);
    if (credential === null) return null;
    if (credential !== undefined) return { kind: 'credential', credential };
  }
  const hmac = config.schemes.has('HMAC');
  if (!hmac && !config.schemes.has('SIGNATURE')) return null;
  const keyId = req.header(config.hmac.keyHeader);
  const signature = req.header(config.hmac.signatureHeader);
  if (keyId === null || signature === null) return null;
  if (config.schemes.has('SIGNATURE')) {
    const signed = afterPrefix(signature, SIGNATURE_TOKEN);
    if (signed !== null) {
      return signed === ''
        ? null
        : { kind: 'signed', scheme: 'SIGNATURE', keyId, signature: signed };
    }
  }
  return hmac ? { kind: 'signed', scheme: 'HMAC', keyId, signature } : null;
}

/**
 * Render the request signing template — the string the client signed.
 * Derived components come from the request view, `${x-…}` keys from the
 * configured headers, `${content-digest}` from the raw body, any other
 * key from the header of that name (empty when absent). Returns `null`
 * when `${content-digest}` is signed and the framing headers show a body
 * arrived whose raw bytes are unavailable (e.g. consumed by a body
 * parser without `rawBody`), so empty bytes are never hashed in its place.
 */
export async function requestPayload(
  req: PactMiddlewareRequest,
  config: PactMiddlewareConfig,
): Promise<string | null> {
  const query = queryOf(req);
  const authority = (req.authority ?? '').toLowerCase();
  const scheme = (req.scheme ?? '').toLowerCase();
  let digest = '';
  if (config.hmac.template.keys.includes('content-digest')) {
    const raw = await req.body?.() ?? null;
    if (raw === null && hasBody(req, null)) return null;
    digest = await contentDigest(raw);
  }
  return config.hmac.template.render((key) => {
    switch (key) {
      case '@method':
        return req.method.toUpperCase();
      case '@path':
        return req.path;
      case '@query':
        return query;
      case '@request-target':
        return `${req.path}${query}`;
      case '@authority':
        return authority;
      case '@scheme':
        return scheme;
      case '@target-uri':
        return `${scheme}://${authority}${req.path}${query}`;
      case 'x-timestamp':
        return req.header(config.hmac.timestampHeader) ?? '';
      case 'x-nonce':
        return req.header(config.hmac.nonceHeader) ?? '';
      case 'x-key-id':
        return req.header(config.hmac.keyHeader) ?? '';
      case 'content-digest':
        return digest;
      default:
        return req.header(key) ?? '';
    }
  });
}

/**
 * Extract one {@link PactCredential} from a request, or null when none
 * is presented. Carriers, each on its configured header and prefix:
 *
 * - Bearer token → BEARER, or OAUTH at an `oauth` resource
 * - Basic `base64(id:secret)` → BASIC, or APIKEY when
 *   `basic.credential` is `'apiKey'`
 * - `ApiKey keyId:secret`, or the two-header form → APIKEY
 * - key id + signature headers → HMAC, `payload` rendered from the
 *   request template (async because of `${content-digest}`)
 * - the same headers with `Signature <base64>` as the signature →
 *   SIGNATURE, `payload` rendered the same way
 *
 * A malformed carrier (undecodable base64, missing halves) and a scheme
 * excluded by `options.schemes` both return null — the core then rejects
 * with 401 or continues, per `options.optional`. The timestamp window
 * (`hmac.maxSkew`) is not applied here: `createPactMiddleware`
 * enforces it; a direct caller applies {@link isFreshTimestamp} itself.
 *
 * @throws {PactError} INVALID_OPTION when a plain options bag fails to
 *   resolve — see {@link resolveOptions}.
 */
export async function extractCredential(
  req: PactMiddlewareRequest,
  options?: PactMiddlewareOptions | PactMiddlewareConfig,
): Promise<PactCredential | null> {
  const config = options !== undefined && options.schemes instanceof Set
    ? options as PactMiddlewareConfig
    : resolveOptions(options as PactMiddlewareOptions | undefined);
  const carrier = readCarrier(req, config);
  if (carrier === null) return null;
  if (carrier.kind === 'credential') return carrier.credential;
  const payload = await requestPayload(req, config);
  if (payload === null) return null;
  return signedCredential(carrier, payload, config);
}

/** The credential a signed carrier presents once its payload is rendered. */
export function signedCredential(
  carrier: { scheme: 'HMAC' | 'SIGNATURE'; keyId: string; signature: string },
  payload: string,
  config: PactMiddlewareConfig,
): PactCredential {
  const { keyId, signature } = carrier;
  return carrier.scheme === 'HMAC'
    ? {
      scheme: 'HMAC',
      keyId,
      signature,
      payload,
      algorithm: config.hmac.algorithm,
    }
    : { scheme: 'SIGNATURE', keyId, signature, payload };
}

/**
 * Map a thrown error to the HTTP response an auth boundary should send:
 * authentication failures (`PACT_AUTH_FAILURE_CODES`) are 401,
 * `PERMISSION_DENIED` and `GRANTS_EXCEED_OWNER` are 403, `USER_EXISTS` is
 * 409, `ENCRYPTION_INVALID` and `OAUTH_REQUEST_INVALID` are 400, `MFA_LOCKED`
 * is 429, any other PactError is 500 with the code hidden. Returns null for
 * non-pact errors — the adapter rethrows those to the framework's own error
 * handling.
 */
export function failureResponse(
  error: unknown,
): { status: number; body: { error: string } } | null {
  if (!(error instanceof PactError)) return null;
  if (PACT_AUTH_FAILURE_CODES.has(error.code)) {
    return { status: 401, body: { error: error.code } };
  }
  if (
    error.code === 'PERMISSION_DENIED' || error.code === 'GRANTS_EXCEED_OWNER'
  ) {
    return { status: 403, body: { error: error.code } };
  }
  if (error.code === 'USER_EXISTS') {
    return { status: 409, body: { error: error.code } };
  }
  if (
    error.code === 'ENCRYPTION_INVALID' ||
    error.code === 'OAUTH_REQUEST_INVALID'
  ) {
    return { status: 400, body: { error: error.code } };
  }
  if (error.code === 'MFA_LOCKED') {
    return { status: 429, body: { error: error.code } };
  }
  return { status: 500, body: { error: 'INTERNAL' } };
}

/** The 401 body sent when a route requires a credential and none was
 * presented (or none survived extraction). */
export const NO_CREDENTIALS: { status: 401; body: { error: string } } = {
  status: 401,
  body: { error: 'NO_CREDENTIALS' },
};
