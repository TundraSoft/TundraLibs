/**
 * @fileoverview The binder factories — `bind:` entries for the route/
 * command/job decorators. Each factory returns a pure
 * {@link RapidBinder} DESCRIPTOR (source + optional validator); the
 * generic parameter it carries is what types the decorated method's
 * corresponding PARAMETER, so the bind tuple and the method signature
 * are checked against each other at the `@` site. Extraction and
 * validation execute at mount time (module tier), never here.
 *
 * These descriptors are also the raw material for generated OpenAPI
 * documentation later — declare intent, not mechanics.
 *
 * @module
 */

import type {
  RapidBinder,
  RapidContextPaging,
  RapidContextQuery,
  RapidContextSurface,
  RapidSchema,
  RapidSurfacePayload,
} from '../types/mod.ts';
import type { SOCKETConnection } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidSession } from '../middlewares/session.ts';

/** A schema object (anything with `.parse`) as opposed to a bare validator function. */
const isSchema = (arg: unknown): arg is RapidSchema =>
  typeof arg === 'object' && arg !== null &&
  typeof (arg as RapidSchema).parse === 'function';

/**
 * The parsed query as a PLAIN object — what a page reads, as opposed to
 * the `$op` grammar a list filters by. Every filter is a single-operator
 * object, so the value is its one operand: `?next=/users` → `{ next:
 * '/users' }`, `?tag=a,b` → `{ tag: ['a', 'b'] }`, `?deleted=null` →
 * `{ deleted: true }`. Sorting is not carried — a list keeps `query()`.
 */
export function flatQuery(query: RapidContextQuery): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, filter] of Object.entries(query.filters)) {
    out[key] = Object.values(filter)[0];
  }
  return out;
}

/** The unknown-key policies `payload(schema, { unknown })` accepts. */
const POLICIES: ReadonlySet<string> = new Set(['drop', 'reject']);

/** The property names a schema documents, when it can describe itself. */
const keysOf = (schema: RapidSchema): ReadonlySet<string> | undefined => {
  const doc = (schema.toJSONSchema?.() ?? schema.toOpenAPI?.()) as
    | { properties?: Record<string, unknown> }
    | undefined;
  return doc?.properties === undefined
    ? undefined
    : new Set(Object.keys(doc.properties));
};

/**
 * Bind one invocation param (`ctx.args.params[name]`): a route param
 * on HTTP, a frame-payload key on SOCKET, a job-args key on JOB.
 * Without a validator the parameter is PINNED to `string` (the HTTP
 * route case) — the overload split is deliberate: it stops contextual
 * inference from silently flexing an unvalidated binder to whatever
 * type the method parameter claims. Pass a guardian schema (or any
 * function) to coerce/narrow.
 *
 * @throws {RapidError} RAPID_VALIDATION_FAILED (400) at invocation when
 *   the value is present but not a string and no validator was given;
 *   a validator's own throw follows the usual rules (guardian → 400,
 *   anything else → 500 unless wrapped in `validated()`).
 */
export function param(name: string): RapidBinder<string>;
/** With a validator — the parameter takes the validator's return type. */
export function param<T>(
  name: string,
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
/**
 * With a schema OBJECT (`param('id', Id)`, anything with `.parse` — a
 * guardian): `parse` is called as a method, and `buildOpenApi` documents
 * the path parameter with the schema's `toOpenAPI()` instead of a bare
 * string.
 */
export function param<T>(name: string, schema: RapidSchema<T>): RapidBinder<T>;
export function param(
  name: string,
  arg?: ((value: unknown) => unknown) | RapidSchema,
): RapidBinder<unknown> {
  if (!isSchema(arg)) return { source: 'param', name, validate: arg };
  return {
    source: 'param',
    name,
    validate: (value) => arg.parse(value),
    schema: arg,
  };
}

/**
 * Bind the invocation payload (`await ctx.payload` — parsed HTTP body,
 * raw socket frame value; jobs have none). Without a validator the
 * parameter is PINNED to `unknown` — a typed payload parameter must
 * earn its type through a validator; the binder never just asserts
 * it.
 *
 * @throws {RapidError} As a rejection at invocation, from the body
 *   parse: RAPID_PAYLOAD_TOO_LARGE (413), RAPID_VALIDATION_FAILED (400,
 *   malformed JSON/form), RAPID_UNSUPPORTED_MEDIA (415, upload gauntlet).
 */
export function payload(): RapidBinder<unknown>;
/** With a validator — the parameter takes the validator's return type. */
export function payload<T>(
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
/**
 * Pass a schema OBJECT (`payload(UserSchema)`, anything with `.parse` —
 * a guardian schema) and the binder both validates the body AND documents
 * it: `buildOpenApi` emits the schema's `toOpenAPI()` as the request body.
 * `payload(Schema.parse)` still works but cannot document. This is the
 * ONLY binder that takes a schema object — the body is the one client-sent
 * value with a schema; context-derived binders never appear in OpenAPI.
 */
export function payload<T>(schema: RapidSchema<T>): RapidBinder<T>;
/**
 * With a schema OBJECT and `parse: { api, ui }`: the schema parses the body
 * only on a surface marked `true`; a surface marked `false` gets the raw
 * body, so a page form can bind it for `formState()` while the API keeps
 * its 400. The method receives a {@link RapidSurfacePayload} — check
 * `surface` to narrow `body`. A socket frame or a job counts as `api`;
 * `invoke()` runs no binders, so its caller passes the tagged value. The
 * request body still documents as the schema, and `unknown` (as below)
 * applies first.
 *
 * @throws {RapidError} RAPID_CONFIG when `parse` is not `{ api, ui }` of
 *   booleans, or for `unknown` as below.
 */
export function payload<
  T,
  const P extends { api: boolean; ui: boolean },
>(
  schema: RapidSchema<T>,
  options: {
    parse: P;
    unknown?: 'drop' | 'reject' | {
      api: 'drop' | 'reject';
      ui: 'drop' | 'reject';
    };
  },
): RapidBinder<
  RapidSurfacePayload<
    P['api'] extends true ? T : unknown,
    P['ui'] extends true ? T : unknown
  >
>;
/**
 * With a schema OBJECT and an `unknown` policy: what happens to a key of
 * an object body that the schema does not declare, before it parses —
 * `'reject'` answers RAPID_VALIDATION_FAILED (400) with one field error
 * per such key, `'drop'` removes it. Pass `{ api, ui }` to decide per
 * surface: one strict schema for a route whose page form also carries
 * page-only keys (`_csrf`) can drop them on `ui` and reject them on
 * `api`. Off-HTTP (a socket frame, no surface) such a key is always
 * rejected. Only top-level keys are screened, and the schema must list
 * them (`toJSONSchema()` / `toOpenAPI()` with `properties`); the request
 * body documents as the schema alone. Without `unknown` the schema
 * decides, as with `payload(Schema)`.
 *
 * @throws {RapidError} RAPID_CONFIG when the schema cannot describe its
 *   keys, or `unknown` names no policy.
 */
export function payload<T>(
  schema: RapidSchema<T>,
  options: {
    unknown: 'drop' | 'reject' | {
      api: 'drop' | 'reject';
      ui: 'drop' | 'reject';
    };
  },
): RapidBinder<T>;
export function payload(
  arg?: ((value: unknown) => unknown) | RapidSchema,
  options?: {
    parse?: { api: boolean; ui: boolean };
    unknown?: 'drop' | 'reject' | {
      api: 'drop' | 'reject';
      ui: 'drop' | 'reject';
    };
  },
): RapidBinder<unknown> {
  if (arg === undefined || typeof arg === 'function') {
    return { source: 'payload', validate: arg };
  }
  // Called as a method so a schema whose `parse` reads `this` keeps working.
  let binder: RapidBinder<unknown> = {
    source: 'payload',
    validate: (value) => arg.parse(value),
    schema: arg,
  };
  if (options === undefined) return binder;
  const { parse, unknown } = options;
  if (parse !== undefined) {
    if (typeof parse?.api !== 'boolean' || typeof parse?.ui !== 'boolean') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'payload(schema, { parse }) takes { api, ui } of booleans',
      });
    }
    binder = { ...binder, parse: { api: parse.api, ui: parse.ui } };
    if (unknown === undefined) return binder;
  }
  const policy = typeof unknown === 'string'
    ? { api: unknown, ui: unknown }
    : { api: unknown?.api, ui: unknown?.ui };
  const known = keysOf(arg);
  if (
    known === undefined ||
    !POLICIES.has(policy.api as string) || !POLICIES.has(policy.ui as string)
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message: known === undefined
        ? 'payload(schema, { unknown }) needs a schema that lists its keys (toJSONSchema()/toOpenAPI() with `properties`)'
        : "payload(schema, { unknown }) takes 'drop', 'reject' or { api, ui } of those",
    });
  }
  return {
    ...binder,
    unknownKeys: {
      known,
      api: policy.api as 'drop' | 'reject',
      ui: policy.ui as 'drop' | 'reject',
    },
  };
}

/**
 * Bind the parsed query (`ctx.args.query` — `$op` filters + sorting).
 * UNTRUSTED as-is: the validator is where the allowlist/re-casing
 * belongs. Without one the parameter is PINNED to the raw
 * {@link RapidContextQuery} shape. Only the schema-object form is emitted
 * into OpenAPI, one query parameter per declared key (the `$op` grammar
 * is uniform, not per-route).
 *
 * @throws {RapidError} RAPID_QUERY_INVALID (400) at invocation when the
 *   query string breaches a `server.query` cap.
 */
export function query(): RapidBinder<RapidContextQuery>;
/** With a validator — the parameter takes the validator's return type. */
export function query<T>(
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
/**
 * With a schema OBJECT: the query is FLATTENED first ({@link flatQuery} —
 * `?next=/users` is `{ next: '/users' }`, not `{ next: { $eq: … } }`) and
 * the schema parses the plain object, so a page declares its parameters
 * as a guardian object. `unknown` decides keys the schema does not
 * describe: `'drop'` removes them before parsing (a stale link still
 * renders), `'reject'` answers 400 naming them. Either needs a schema that
 * can list its keys (`toJSONSchema()` / `toOpenAPI()` with `properties`);
 * a guardian object already strips unknown keys on its own.
 *
 * @throws {RapidError} RAPID_CONFIG when `unknown` is given and the schema
 *   cannot describe its keys.
 */
export function query<T>(
  schema: RapidSchema<T>,
  options?: { unknown?: 'drop' | 'reject' },
): RapidBinder<T>;
export function query(
  arg?: ((value: unknown) => unknown) | RapidSchema,
  options: { unknown?: 'drop' | 'reject' } = {},
): RapidBinder<unknown> {
  if (!isSchema(arg)) return { source: 'query', validate: arg };
  const known = options.unknown === undefined ? undefined : keysOf(arg);
  if (options.unknown !== undefined && known === undefined) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'query(schema, { unknown }) needs a schema that lists its keys (toJSONSchema()/toOpenAPI() with `properties`)',
    });
  }
  return {
    source: 'query',
    schema: arg,
    validate: (value) => {
      const flat = flatQuery(value as RapidContextQuery);
      if (known !== undefined) {
        const extra = Object.keys(flat).filter((k) => !known.has(k));
        if (extra.length > 0 && options.unknown === 'reject') {
          throw new RapidError('RAPID_VALIDATION_FAILED', {
            message: `unknown query parameter(s): ${extra.join(', ')}`,
            details: { unknown: extra },
          });
        }
        for (const k of extra) delete flat[k];
      }
      return arg.parse(flat);
    },
  };
}

/** Bind the resolved paging window (`ctx.args.paging` — always valid). */
export function paging(): RapidBinder<RapidContextPaging> {
  return { source: 'paging' };
}

/**
 * Bind one request header (HTTP; `null` when absent — off-HTTP
 * semantics are settled in the modules round). Without a validator
 * the parameter is PINNED to `string | null`.
 */
export function header(name: string): RapidBinder<string | null>;
/** With a validator — the parameter takes the validator's return type. */
export function header<T>(
  name: string,
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
export function header(
  name: string,
  validate?: (value: unknown) => unknown,
): RapidBinder<unknown> {
  return { source: 'header', name, validate };
}

/**
 * Bind one inbound cookie (HTTP; `null` when absent or off-HTTP). Without
 * a validator the parameter is PINNED to `string | null`. Mirrors
 * {@link header} — read from the parsed request cookies.
 */
export function cookie(name: string): RapidBinder<string | null>;
/** With a validator — the parameter takes the validator's return type. */
export function cookie<T>(
  name: string,
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
export function cookie(
  name: string,
  validate?: (value: unknown) => unknown,
): RapidBinder<unknown> {
  return { source: 'cookie', name, validate };
}

/**
 * Bind the per-invocation auth bag (`ctx.auth`; `undefined` until an auth
 * middleware sets it). Without a validator the parameter is PINNED to
 * `Record<string, unknown> | undefined`; pass one to narrow to your typed
 * principal (`auth(asUser)`).
 */
export function auth(): RapidBinder<Record<string, unknown> | undefined>;
/** With a validator — the parameter takes the validator's return type. */
export function auth<T>(
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
export function auth(
  validate?: (value: unknown) => unknown,
): RapidBinder<unknown> {
  return { source: 'auth', validate };
}

/**
 * Bind the request session (`await getSession(ctx)` — this binder is what
 * LOADS the lazy session; `undefined` when the {@link session} middleware
 * is not installed or off-HTTP). Read/write it in the method without
 * touching `ctx`.
 */
export function session(): RapidBinder<RapidSession | undefined> {
  return { source: 'session' };
}

/**
 * Bind the socket connection envelope (`ctx.connection` — upgrade
 * identity). SOCKET-only.
 *
 * @throws {RapidError} RAPID_CONFIG at MOUNT when used on a method that
 *   is not a `@SOCKET` command.
 */
export function connection(): RapidBinder<SOCKETConnection> {
  return { source: 'connection' };
}

/**
 * Bind one key of the invocation state (`ctx.state[key]`) — the value a
 * middleware wrote for this request (a resolved tenant, a feature flag),
 * on any transport. Without a validator the parameter is PINNED to
 * `unknown`; pass one to narrow or require it. A cached route that binds
 * `state(key)` must carry the same `state(key)` in its `cache.key`.
 */
export function state(key: string): RapidBinder<unknown>;
/** With a validator — the parameter takes the validator's return type. */
export function state<T>(
  key: string,
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
export function state(
  key: string,
  validate?: (value: unknown) => unknown,
): RapidBinder<unknown> {
  return { source: 'state', name: key, validate };
}

/**
 * Bind the surface the request came on (`ctx.surface`: `'api'` under the
 * api surface, else `'ui'`); `undefined` off-HTTP. For a method that
 * answers the API differently from its page.
 */
export function surface(): RapidBinder<RapidContextSurface | undefined> {
  return { source: 'surface' };
}

/**
 * Bind the TRUSTED client address (`ctx.remoteAddress`: the socket peer,
 * or the proxy hop `server.trustProxy` vouches for; `''` when none is
 * trustworthy); `undefined` off-HTTP. A cached route that binds it must
 * key on it too (`cache.key: [clientAddress()]`).
 */
export function clientAddress(): RapidBinder<string | undefined> {
  return { source: 'clientAddress' };
}

/**
 * Bind a configuration value (`ctx.config.get(path)`) — on ANY transport,
 * since config is not request-bound. `path` is `set.key.sub`: the SET is
 * the config file's basename LOWERCASED at load (`configs/Auth.yaml` →
 * `auth.hmac.maxSkew`); every key after it is case-sensitive. A missing
 * path yields `undefined` and the parameter is PINNED to `unknown` — pass
 * a validator to narrow or require it. Never documented in OpenAPI: config
 * is not part of the request contract.
 */
export function config(path: string): RapidBinder<unknown>;
/** With a validator — the parameter takes the validator's return type. */
export function config<T>(
  path: string,
  validate: (value: unknown) => T | Promise<T>,
): RapidBinder<T>;
export function config(
  path: string,
  validate?: (value: unknown) => unknown,
): RapidBinder<unknown> {
  return { source: 'config', name: path, validate };
}
