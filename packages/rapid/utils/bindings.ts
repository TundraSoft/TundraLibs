/**
 * @fileoverview How a handler gets its arguments: each binder's value read
 * from the context and validated, then the call, then the reply checked.
 *
 * @module
 */

import { RapidError } from '../errors/mod.ts';
import { getSession } from '../middlewares/session.ts';
import type {
  RapidBinder,
  RapidContext,
  RapidContextResponse,
  RapidContextState,
} from '../types/mod.ts';
import { isStreamBody } from './streams.ts';

/**
 * Extract and validate ONE bind's value from `ctx`. `param`/`query`/
 * `paging` read `ctx.args`, the same on both transports. `payload` awaits
 * `ctx.payload` (HTTP's cached parse promise, a socket frame's value);
 * with `parse` set it returns the body tagged by surface, parsed only
 * where that surface says so. `connection` is refused on a route at
 * registration, so it only ever reaches this function on a socket context.
 */
export async function extractBind<S extends RapidContextState>(
  binder: RapidBinder,
  ctx: RapidContext<S>,
): Promise<unknown> {
  let raw: unknown;
  switch (binder.source) {
    case 'param':
      raw = ctx.args.params[binder.name!];
      // A router param is always a string; a socket frame may carry
      // anything. Without a validator the binder is
      // TYPED `string`, so anything else must be a 400 — not a `.trim()`
      // TypeError, and never a `{ $gt: '' }` reaching a query filter.
      if (
        raw !== undefined && typeof raw !== 'string' &&
        binder.validate === undefined
      ) {
        throw new RapidError('RAPID_VALIDATION_FAILED', {
          message:
            `param '${binder.name}' must be a string (got ${typeof raw}) — pass a validator to accept other shapes`,
          details: { param: binder.name },
        });
      }
      break;
    case 'payload': {
      raw = await ctx.payload;
      const surface = ctx.type === 'HTTP' ? ctx.surface : undefined;
      if (binder.unknownKeys !== undefined) {
        raw = screenUnknownKeys(raw, binder.unknownKeys, surface);
      }
      if (binder.parse !== undefined) {
        const on = surface ?? 'api';
        return {
          surface: on,
          body: binder.parse[on] && binder.validate !== undefined
            ? await binder.validate(raw)
            : raw,
        };
      }
      break;
    }
    case 'query':
      raw = ctx.args.query;
      break;
    case 'paging':
      raw = ctx.args.paging;
      break;
    case 'header':
      raw = ctx.type === 'HTTP'
        ? ctx.headers.get(binder.name!)
        : ctx.type === 'SOCKET'
        ? ctx.connection.headers.get(binder.name!)
        : null;
      break;
    case 'cookie':
      raw = ctx.type === 'HTTP' ? (ctx.cookies[binder.name!] ?? null) : null; // cookies are HTTP-only.
      break;
    case 'auth':
      raw = ctx.auth; // undefined when nobody signed in.
      break;
    case 'session':
      raw = ctx.type === 'HTTP' ? await getSession(ctx) : undefined; // HTTP-only.
      break;
    case 'connection':
      raw = (ctx as Extract<RapidContext<S>, { type: 'SOCKET' }>).connection;
      break;
    case 'config':
      // Any transport. An explicit `undefined` default turns a missing set
      // or key into `undefined` instead of Config's throw — the validator
      // (if any) decides whether absence is an error.
      raw = ctx.app.config.get<unknown>(binder.name!, undefined);
      break;
    case 'state':
      raw = (ctx.state as Record<string, unknown>)[binder.name!];
      break;
    case 'surface':
      raw = ctx.type === 'HTTP' ? ctx.surface : undefined;
      break;
    case 'clientAddress':
      raw = ctx.type === 'HTTP' ? ctx.remoteAddress : undefined;
      break;
  }
  return binder.validate ? await binder.validate(raw) : raw;
}

/**
 * Apply a `payload(schema, { unknown })` policy to an object body: the
 * keys the schema does not declare are rejected (one field error each)
 * or dropped from a COPY — the parsed body is shared through
 * `ctx.payload`, so it is never mutated. Off-HTTP there is no surface,
 * and such a key is rejected. A non-object body passes through for the
 * schema to judge.
 *
 * @throws {RapidError} RAPID_VALIDATION_FAILED (400) for a key the
 *   policy rejects.
 */
function screenUnknownKeys(
  body: unknown,
  policy: NonNullable<RapidBinder['unknownKeys']>,
  surface: 'api' | 'ui' | undefined,
): unknown {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return body;
  }
  const extra = Object.keys(body).filter((k) => !policy.known.has(k));
  if (extra.length === 0) return body;
  if ((surface === undefined ? 'reject' : policy[surface]) === 'reject') {
    throw new RapidError('RAPID_VALIDATION_FAILED', {
      message: `unknown payload key(s): ${extra.join(', ')}`,
      details: {
        fields: Object.fromEntries(extra.map((k) => [k, 'Unknown property'])),
      },
    });
  }
  const kept = { ...body } as Record<string, unknown>;
  for (const k of extra) delete kept[k];
  return kept;
}

/**
 * The runtime half of the {@link RapidBoundReply} contract — nothing
 * downstream re-checks the shape (the `response` SETTER only reads
 * `.content`, it does not validate it exists or is well-formed). This
 * is that check: a plain, non-array object with a `content` of one of
 * the three legal shapes. `status`/`headers` are left to the
 * per-transport `response` setters, which already validate what they
 * care about (3xx rejection off-HTTP, header composition) — revalidating
 * here would just drift out of sync with them.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID when `reply` is not a
 *   `{ content }` object, or `content` is not string/plain-object/
 *   `Uint8Array`.
 */
function assertReply(
  reply: unknown,
  label: string,
): RapidContextResponse {
  if (
    reply === null || typeof reply !== 'object' || Array.isArray(reply)
  ) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `${label} must return a { content } response — got ${
        reply === null
          ? 'null'
          : Array.isArray(reply)
          ? 'an array'
          : typeof reply
      }`,
      details: { label },
    });
  }
  if (!('content' in reply)) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `${label} response is missing "content"`,
      details: { label },
    });
  }
  const content = (reply as RapidContextResponse).content;
  if (!isReplyContent(content)) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        `${label} response "content" must be a string, array, plain object, Uint8Array, or a stream`,
      details: { label },
    });
  }
  return reply as RapidContextResponse;
}

/** Whether a transport can send `content`: text, bytes, an object or array, a stream. */
export const isReplyContent = (content: unknown): boolean =>
  typeof content === 'string' ||
  (typeof content === 'object' && content !== null) ||
  // A stream may be an async iterable that is a function.
  isStreamBody(content as RapidContextResponse['content']);

/**
 * What a handler that takes the context returned: nothing, or a reply.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID for a value that is neither.
 */
export const checkReturned = <S extends RapidContextState>(
  reply: RapidContextResponse | void,
  ctx: RapidContext<S>,
): RapidContextResponse | void =>
  // `null` is no reply, the same as `undefined`.
  reply === undefined || reply === null
    ? undefined
    : typeof reply === 'object' && 'content' in reply
    ? reply
    : assertReply(reply, ctx.action);

/**
 * Refuse `connection()` on an HTTP route: only a socket command has one.
 *
 * @throws {RapidError} RAPID_CONFIG naming the route.
 */
export function assertBindable(
  binds: readonly RapidBinder[],
  label: string,
): void {
  if (binds.some(({ source }) => source === 'connection')) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${label}: connection() binds only on a socket command, app.socket()`,
      details: { label },
    });
  }
}

/**
 * Reject a `param()` whose name is in none of `paths`: it could only ever
 * bind `undefined`. One path is enough, because a handler served on several
 * may take a parameter only some of them have (`/invoices` and
 * `/orgs/:org:/invoices`).
 *
 * @throws {RapidError} RAPID_CONFIG naming the parameter and the paths.
 */
export function assertBoundParams(
  binds: readonly RapidBinder[],
  paths: readonly string[],
  label: string,
): void {
  const missing = binds.find(({ source, name }) =>
    source === 'param' && !paths.some((path) => path.includes(`:${name}:`))
  );
  if (missing !== undefined) {
    throw new RapidError('RAPID_CONFIG', {
      message: `${label}: param('${missing.name}') is not in ${
        paths.map((path) => `'${path}'`).join(' or ')
      }`,
      details: { label, param: missing.name, paths },
    });
  }
}

/**
 * The handler a route or a command stores for one declared with `bind`: it
 * reads every binder, calls `fn` with the values, and checks the reply.
 */
export function buildInvoker<S extends RapidContextState>(
  fn: (...args: unknown[]) => unknown,
  binds: readonly RapidBinder[],
  label: string,
): (ctx: RapidContext<S>) => Promise<RapidContextResponse> {
  // No binds: no per-request array and no `Promise.all([])` microtask.
  if (binds.length === 0) {
    return async () => assertReply(await fn(), label);
  }
  return async (ctx) => {
    const args = await Promise.all(
      binds.map((binder) => extractBind<S>(binder, ctx)),
    );
    return assertReply(await fn(...args), label);
  };
}
