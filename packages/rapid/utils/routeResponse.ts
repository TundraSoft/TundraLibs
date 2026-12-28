/**
 * @fileoverview The reads of a route's {@link RapidRouteResponse}: the
 * entry for one surface, the shape check at registration, whether a reply
 * is of the kind its route names, and which routes must declare one.
 *
 * @module
 */
import { asValidationError, RapidError } from '../errors/mod.ts';
import type {
  RapidContextResponse,
  RapidContextSurface,
  RapidRouteEntry,
  RapidRouteResponse,
  RapidRouteResponseKind,
} from '../types/mod.ts';
import { isStreamBody } from './streams.ts';

/** One surface's entry of a {@link RapidRouteResponse}. */
type Entry = Exclude<RapidRouteResponse, { api?: unknown; ui?: unknown }>;

/** The `{ body, status?, type? }` form of an {@link Entry}. */
type Reply = Extract<Entry, { body: unknown }>;

/** The schema half of an {@link Entry}. */
type Schema = Exclude<Entry, RapidRouteResponseKind | Reply>;

/** The reply kinds a route can name in place of a schema. */
export const RESPONSE_KINDS: readonly RapidRouteResponseKind[] = [
  'none',
  'text',
  'bytes',
  'stream',
  'redirect',
];

/** Whether a surface's entry is a {@link RapidRouteResponseKind}. */
export const isResponseKind = (
  value: unknown,
): value is RapidRouteResponseKind =>
  RESPONSE_KINDS.includes(value as RapidRouteResponseKind);

/** Whether `value` is a response schema — it carries one of the three methods. */
const isSchema = (value: unknown): value is Schema =>
  typeof value === 'object' && value !== null &&
  ['parse', 'toOpenAPI', 'toJSONSchema'].some((k) =>
    typeof (value as Record<string, unknown>)[k] === 'function'
  );

/** Whether `value` is the reply form: its own `body` key marks it. */
export const isReply = (value: unknown): value is Reply =>
  typeof value === 'object' && value !== null && Object.hasOwn(value, 'body');

const isEntry = (value: unknown): value is Entry =>
  isReply(value) || isSchema(value) || isResponseKind(value);

/** The body an {@link Entry} declares: a schema or a reply kind. */
export const bodyOf = (
  entry: Entry | undefined,
): Schema | RapidRouteResponseKind | undefined =>
  isReply(entry) ? entry.body : entry;

/** The 2xx statuses that carry a body: a 204 is `'none'`, a 205 has none. */
const SUCCESS_STATUSES = [200, 201, 202, 203, 206, 207, 208, 226];

/** A `type/subtype` media type (RFC 6838 restricted names, no parameters). */
const MEDIA_TYPE =
  /^[A-Za-z0-9][\w!#$&^.+-]{0,126}\/[A-Za-z0-9][\w!#$&^.+-]{0,126}$/;

/**
 * The entry `response` declares for `surface` — the one value for every
 * surface, or the `{ api, ui }` entry. Off-HTTP (`surface` undefined) only
 * the one-value form applies.
 */
export function responseFor(
  response: RapidRouteResponse | undefined,
  surface: RapidContextSurface | undefined,
): Entry | undefined {
  if (response === undefined || isEntry(response)) return response;
  return surface === undefined ? undefined : response[surface];
}

/**
 * Check a reply form's keys, body, status and media type.
 *
 * @returns whether `value` is an entry; a reply form with a bad part throws.
 * @throws {RapidError} RAPID_CONFIG naming the part that is wrong.
 */
function assertEntry(route: string, value: unknown): boolean {
  if (!isReply(value)) return isSchema(value) || isResponseKind(value);
  const fail = (message: string): never => {
    throw new RapidError('RAPID_CONFIG', {
      message: `${route}: response ${message}`,
      details: { route },
    });
  };
  const extra = Object.keys(value).filter((key) =>
    key !== 'body' && key !== 'status' && key !== 'type'
  );
  if (extra.length > 0) {
    fail(`{ body, status?, type? } has unknown keys: ${extra.join(', ')}`);
  }
  const { body, status, type } = value as Record<string, unknown>;
  if (
    !isSchema(body) && body !== 'text' && body !== 'bytes' && body !== 'stream'
  ) {
    fail(
      "body must be a schema, 'text', 'bytes' or 'stream' — 'none' and 'redirect' are declared on their own",
    );
  }
  if (status !== undefined && !SUCCESS_STATUSES.includes(status as number)) {
    fail(
      status === 204
        ? "status 204 has no body: declare response: 'none'"
        : `status must be one of ${SUCCESS_STATUSES.join(', ')}`,
    );
  }
  if (
    type !== undefined && (typeof type !== 'string' || !MEDIA_TYPE.test(type))
  ) {
    fail("type must be a media type such as 'text/csv'");
  }
  return true;
}

/**
 * Check a declared `response` is a schema, a reply kind, `{ body,
 * status?, type? }`, or `{ api?, ui? }` naming at least one of those.
 *
 * @throws {RapidError} RAPID_CONFIG otherwise — a misspelled kind or
 *   surface key would otherwise document and check nothing, silently; a
 *   non-2xx status or a malformed media type is named.
 */
export function assertRouteResponse(route: string, response: unknown): void {
  if (assertEntry(route, response)) return;
  const entries = typeof response === 'object' && response !== null
    ? Object.entries(response).filter(([, v]) => v !== undefined)
    : [];
  const perSurface = entries.length > 0 &&
    entries.every(([k, v]) =>
      (k === 'api' || k === 'ui') && assertEntry(route, v)
    );
  if (!perSurface) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${route}: response must be a schema (parse / toOpenAPI / toJSONSchema), one of ${
          RESPONSE_KINDS.map((kind) => `'${kind}'`).join(', ')
        }, { body, status?, type? }, or { api?, ui? } of those`,
      details: { route },
    });
  }
}

/**
 * Whether a success reply is of the kind its route names. A `'redirect'`
 * route must redirect; any other route may also redirect, which is not a
 * reply of its kind and is not judged.
 */
export function replyIsKind(
  kind: RapidRouteResponseKind,
  reply: RapidContextResponse | null,
): boolean {
  if (kind === 'redirect') return reply?.redirect !== undefined;
  if (reply?.redirect !== undefined) return true;
  if (kind === 'none') {
    return reply === null || reply.status === 204 || reply.content === '';
  }
  if (reply === null) return false;
  return kind === 'text'
    ? typeof reply.content === 'string'
    : kind === 'bytes'
    ? reply.content instanceof Uint8Array
    : isStreamBody(reply.content);
}

/**
 * Wrap a declared-response `parse` failure as the 500 it is — a SERVER
 * bug, not a client error, so it must not reuse the 400 that
 * `asValidationError` builds. A guardian failure's per-field detail is
 * carried over; anything else keeps its message.
 */
export function responseContractError(
  action: string,
  cause: unknown,
): RapidError {
  const validation = asValidationError(cause);
  const err = cause instanceof Error ? cause : undefined;
  return new RapidError('RAPID_RESPONSE_INVALID', {
    message:
      `'${action}' returned a reply that fails its declared response schema`,
    details: validation?.context.details ??
      { reason: err?.message ?? String(cause) },
    cause: err,
  });
}

/** Handlers rapid ships (`health()`, `openapi()`, …): their routes declare nothing. */
const BUILT_IN = new WeakSet<object>();

/** Mark a handler rapid ships, so its route needs no `response`. */
export function builtInHandler<H extends object>(handler: H): H {
  BUILT_IN.add(handler);
  return handler;
}

/** Body schemas of shipped handlers that read one without a `payload()` bind. */
const BODIES = new WeakMap<object, Record<string, unknown>>();

/** Record the request body `handler` reads, for the API document. */
export function documentBody<H extends object>(
  handler: H,
  schema: Record<string, unknown>,
): H {
  BODIES.set(handler, schema);
  return handler;
}

/** The schema {@link documentBody} recorded for `handler`. */
export function documentedBody(
  handler: object,
): Record<string, unknown> | undefined {
  return BODIES.get(handler);
}

/**
 * The routes that answer data and declare no `response`: every route
 * except a `uiOnly` one, a page (`prefer: 'html'`) on an app with no api
 * surface, and rapid's own endpoints.
 */
export function routesWithoutResponse(
  routes: readonly RapidRouteEntry[],
  app: { uiPrefer: 'json' | 'html'; api: boolean },
): string[] {
  return routes.filter((route) =>
    route.openapi?.response === undefined && route.uiOnly !== true &&
    !BUILT_IN.has(route.handler) &&
    !(route.template !== undefined && !app.api &&
      (route.template.prefer ?? app.uiPrefer) === 'html')
  ).map((route) =>
    `${route.method} ${route.path}${
      route.version === undefined ? '' : ` @${route.version}`
    }`
  );
}
