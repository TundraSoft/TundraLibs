/**
 * @fileoverview `mountModule` — the module tier's mount engine. Turns
 * a decorated INSTANCE into route/command/job registrations on
 * whatever accepts them (structurally an {@link Application}, never
 * imported directly here — see {@link ModuleMountTarget}).
 *
 * Three problems, one resolution (full reasoning in
 * `DESIGN.md`, "Decorators, binders and modules"): the decoration side-table is a `WeakMap`
 * keyed by METHOD FUNCTION, so it cannot be enumerated and knows no
 * constructor — the mount tier never asks "what has been decorated?",
 * it walks the INSTANCE it was handed and asks the registry about each
 * method it finds. Explicit, per-call, nothing global — two
 * `Application`s mounting the same class never see each other's
 * routes.
 *
 * @module
 */

import type { HTTPMethod } from '@tundralibs/compat/http';
import {
  decoratedNamesOf,
  decorationsOf,
  moduleMetaOf,
} from '../decorators/mod.ts';
import {
  accessOf,
  isActionOf,
  middlewareOf,
  onEventsOf,
} from '../decorators/registry.ts';
import { _isAttached, RapidModule } from '../modules/RapidModule.ts';
import { _seedRequestFrame } from '../modules/ModuleRuntime.ts';
import { getSession } from '../middlewares/session.ts';
import { isStreamBody } from './streams.ts';
import type {
  RapidModuleMeta,
  RapidRouteOpenApi,
  RapidRouteOptions,
} from '../types/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidBinder,
  RapidContext,
  RapidContextResponse,
  RapidContextState,
  RapidDecoration,
  RapidHTTPHandler,
  RapidHTTPMiddleware,
  RapidJOBHandler,
  RapidMiddleware,
  RapidSOCKETHandler,
  RapidSOCKETMiddleware,
} from '../types/mod.ts';

/**
 * The three registration primitives `mountModule` needs — structurally
 * satisfied by {@link Application} (never imported here, so this file
 * cannot participate in a cycle with `Application.ts`; every other
 * `utils/` helper follows the same take-only-what-you-need shape).
 */
export type ModuleMountTarget<S extends RapidContextState> = {
  route(
    method: HTTPMethod,
    path: string,
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): unknown;
  socket(
    command: string,
    options: { access?: string },
    ...chain: [...RapidSOCKETMiddleware[], RapidSOCKETHandler<S>]
  ): unknown;
  job(
    name: string,
    schedule: string,
    handler: RapidJOBHandler<S>,
    options?: { args?: Readonly<Record<string, unknown>>; access?: string },
  ): unknown;
};

/** A bound, callable class method — what the prototype walk collects. */
type BoundMethod = (...args: unknown[]) => unknown;

/**
 * Extract and validate ONE bind's value from `ctx`. `param`/`query`/
 * `paging` read `ctx.args` (already uniform across transports —
 * empty/default off their native transport, never an error). `payload`
 * awaits `ctx.payload` (the reserved lazy channel: HTTP's cached parse
 * promise, SOCKET's frame value, `undefined` on JOB — `await` treats
 * all three identically); with `parse` set it returns the body tagged
 * by surface, parsed only where that surface says so. `header` and
 * `connection` differ per
 * transport; `connection` is validated transport-exclusive at MOUNT
 * time (see `assertBindableOnKind`), so it only ever reaches this
 * function on a SOCKET context.
 */
export async function extractBind<S extends RapidContextState>(
  binder: RapidBinder,
  ctx: RapidContext<S>,
): Promise<unknown> {
  let raw: unknown;
  switch (binder.source) {
    case 'param':
      raw = ctx.args.params[binder.name!];
      // A router param is always a string; a SOCKET frame / JOB args
      // object may carry anything. Without a validator the binder is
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
        : null; // JOB has no header source.
      break;
    case 'cookie':
      raw = ctx.type === 'HTTP' ? (ctx.cookies[binder.name!] ?? null) : null; // cookies are HTTP-only.
      break;
    case 'auth':
      raw = ctx.auth; // base-context bag; any transport, undefined until set.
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
 * The runtime half of the {@link RapidModuleReply} contract — the
 * compile-time check at the `@` site is erased at runtime, and nothing
 * downstream re-checks shape (the `response` SETTER only reads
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
function assertModuleReply(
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
  // An ARRAY is a first-class body: a collection route answers with the
  // collection, and its result-set metadata rides the `paging` key
  // instead of an envelope around the rows.
  const validContent = typeof content === 'string' ||
    content instanceof Uint8Array ||
    isStreamBody(content) ||
    (typeof content === 'object' && content !== null);
  if (!validContent) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        `${label} response "content" must be a string, array, plain object, Uint8Array, or a stream`,
      details: { label },
    });
  }
  return reply as RapidContextResponse;
}

/**
 * Reject a bind source that cannot exist on `kind` — today only
 * `connection` (SOCKET-only by nature: `ctx.connection` is not a
 * member of `HTTPContext`/`JOBContext`). Checked ONCE per decoration
 * at mount time rather than per-invocation: a transport/bind mismatch
 * is a configuration mistake, not a runtime condition, so it fails at
 * the loudest possible moment instead of on first request.
 *
 * @throws {RapidError} RAPID_CONFIG when `binds` contains `connection`
 *   and `kind` is not `'SOCKET'`.
 */
function assertBindableOnKind(
  decoration: RapidDecoration,
  label: string,
): void {
  const badBind = decoration.binds.find((b) =>
    b.source === 'connection' && decoration.kind !== 'SOCKET'
  );
  if (badBind !== undefined) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `${label}: connection() only binds on @SOCKET methods, not @${decoration.kind}`,
      details: { label, kind: decoration.kind },
    });
  }
}

/** The owning module's OpenAPI identity, resolved once per mount. */
type ModuleDoc = {
  name: string | undefined;
  tags: readonly string[];
  security: readonly string[] | undefined;
  description: string | undefined;
  /** The `@Module` layout default (route's own wins). */
  layout: RapidModuleMeta['layout'];
  /** The `@Module` middleware, run before each route's / command's own. */
  middleware: readonly RapidMiddleware[];
};

/** Build the per-transport closure `route`/`socket`/`job` receives. */
function buildInvoker<S extends RapidContextState>(
  fn: BoundMethod,
  binds: readonly RapidBinder[],
  instance: object,
  label: string,
): (ctx: RapidContext<S>) => Promise<RapidContextResponse> {
  // A RapidModule method may `this.invoke()` others: seed the ambient
  // frame with the request's identity/state first, so the nested
  // invocation inherits them (a plain @Module class has no invoke tier —
  // nothing to seed, nothing allocated).
  const seeded = instance instanceof RapidModule;
  const dot = label.lastIndexOf('.');
  const target = label.slice(0, dot);
  const method = label.slice(dot + 1);
  const seed = (ctx: RapidContext<S>, args: readonly unknown[]): void =>
    _seedRequestFrame({
      requestId: ctx.requestId,
      action: ctx.action,
      target,
      method,
      args,
      state: ctx.state as Record<string, unknown>,
      auth: () => ctx.auth,
    });
  // No binds (e.g. `@GET('/health')`) → skip the per-request `binds.map` array
  // AND the `Promise.all([])` microtask; call the method with no arguments.
  if (binds.length === 0) {
    return async (ctx: RapidContext<S>): Promise<RapidContextResponse> => {
      if (seeded) seed(ctx, []);
      return assertModuleReply(await fn.apply(instance), label);
    };
  }
  return async (ctx: RapidContext<S>): Promise<RapidContextResponse> => {
    const args = await Promise.all(
      binds.map((binder) => extractBind<S>(binder, ctx)),
    );
    if (seeded) seed(ctx, args);
    const reply = await fn.apply(instance, args);
    return assertModuleReply(reply, label);
  };
}

/**
 * A path reduced to an operationId-safe suffix: parameters unwrapped,
 * every other run of non-alphanumerics collapsed to `_`. `/users` →
 * `users`, `/:orgCode:/users` → `orgCode_users`, `/` → `root`. Derived
 * from the path rather than a counter so the id is stable when the list
 * is reordered.
 */
function pathSlug(path: string): string {
  const slug = path
    .replace(/:([^:/]+):/g, '$1')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug === '' ? 'root' : slug;
}

/** Register one decoration's closure onto `target`, dispatched by kind. */
function registerDecoration<S extends RapidContextState>(
  target: ModuleMountTarget<S>,
  decoration: RapidDecoration,
  fn: BoundMethod,
  instance: object,
  prefixes: readonly string[],
  namespace: string | undefined,
  moduleVersion: string | undefined,
  label: string,
  doc: ModuleDoc,
  disambiguate: boolean,
  multiVerb: boolean,
): void {
  assertBindableOnKind(decoration, label);
  switch (decoration.kind) {
    case 'HTTP': {
      // Per-route version wins; falls back to the owning @Module's
      // default; either may be absent (an unversioned route).
      const version = decoration.version ?? moduleVersion;
      const invoker = buildInvoker<S>(fn, decoration.binds, instance, label);
      // OpenAPI grouping: module tags (its name by default) under the
      // route's own, deduplicated; security and operationId likewise
      // resolve route → module → derived default.
      const tags = [...new Set([...doc.tags, ...(decoration.tags ?? [])])];
      const security = decoration.security ?? doc.security;
      const baseOperationId = decoration.operationId ??
        (doc.name !== undefined
          ? `${doc.name}_${decoration.methodName}`
          : decoration.methodName);
      const module = {
        ...(doc.name !== undefined ? { name: doc.name } : {}),
        ...(namespace !== undefined ? { namespace } : {}),
        ...(doc.description !== undefined
          ? { description: doc.description }
          : {}),
      };
      const openapiFor = (fullPath: string): RapidRouteOpenApi => ({
        binds: decoration.binds,
        // One method serving several paths would repeat one operationId,
        // which OpenAPI requires to be unique across the document (and
        // which breaks every SDK generator). Suffix by PATH — stable and
        // order-independent, unlike an index.
        // The verb joins the suffix only when the SAME method stacks
        // several HTTP decorations — @GET + @POST on one path would
        // otherwise share an id — so a single-decoration multi-path
        // method keeps the ids it has today.
        operationId: disambiguate
          ? `${baseOperationId}_${
            multiVerb ? `${decoration.method.toLowerCase()}_` : ''
          }${pathSlug(fullPath)}`
          : baseOperationId,
        ...(decoration.summary !== undefined
          ? { summary: decoration.summary }
          : {}),
        ...(decoration.description !== undefined
          ? { description: decoration.description }
          : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(security !== undefined ? { security } : {}),
        ...(Object.keys(module).length > 0 ? { module } : {}),
        ...(decoration.paging !== undefined
          ? { paging: decoration.paging }
          : {}),
        ...(decoration.response !== undefined
          ? { response: decoration.response }
          : {}),
      });
      // Every prefix × every path: one declaration, the whole cross
      // product. The invoker is built once and carries no path state.
      for (const prefix of prefixes) {
        for (const path of decoration.paths) {
          // Collapse a doubled separator: a prefix ending in `/` routes
          // fine (radrouter normalises) but the RECORDED path — app.routes,
          // OpenAPI — would name a URL the server never serves.
          const fullPath = (prefix + path).replace(/\/{2,}/g, '/');
          target.route(
            decoration.method,
            fullPath,
            {
              ...(version !== undefined ? { version } : {}),
              openapi: openapiFor(fullPath),
              ...(decoration.apiOnly === true ? { apiOnly: true } : {}),
              ...(decoration.uiOnly === true ? { uiOnly: true } : {}),
              // Raw forms pass through; Application.route normalizes and
              // fail-fast-validates them (RAPID_CONFIG on a wrong import).
              ...(decoration.template !== undefined
                ? { template: decoration.template }
                : {}),
              // The module-wide layout default applies only to TEMPLATED
              // routes (a layout without a template is a loud config error
              // at route()); an explicit per-route layout still surfaces so
              // the same error fires for `@GET(path, { layout })` with no
              // template.
              ...(decoration.layout !== undefined ||
                  (decoration.template !== undefined &&
                    doc.layout !== undefined)
                ? { layout: decoration.layout ?? doc.layout }
                : {}),
              ...(decoration.access !== undefined
                ? { access: decoration.access }
                : {}),
              ...(decoration.compose !== undefined
                ? { compose: decoration.compose }
                : {}),
              ...(decoration.cache !== undefined
                ? { cache: decoration.cache }
                : {}),
              // The action identity, when the class has one — the cache
              // keys by it so a composed part and a direct visit share an
              // entry.
              ...(namespace !== undefined && doc.name !== undefined
                ? {
                  source: `${namespace}:${doc.name}:${decoration.methodName}`,
                }
                : {}),
              // Module chain first, then the route's own — the same order a
              // plain route lists them; a universal middleware narrows to
              // HTTP here by contravariance.
            },
            ...doc.middleware,
            ...(decoration.middleware ?? []),
            invoker,
          );
        }
      }
      break;
    }
    case 'SOCKET':
      target.socket(
        namespace !== undefined
          ? `${namespace}.${decoration.command}`
          : decoration.command,
        decoration.access !== undefined ? { access: decoration.access } : {},
        ...doc.middleware,
        ...(decoration.middleware ?? []),
        buildInvoker<S>(fn, decoration.binds, instance, label),
      );
      break;
    case 'JOB':
      target.job(
        namespace !== undefined
          ? `${namespace}.${decoration.name}`
          : decoration.name,
        decoration.schedule,
        buildInvoker<S>(fn, decoration.binds, instance, label),
        {
          args: decoration.args,
          ...(decoration.access !== undefined
            ? { access: decoration.access }
            : {}),
          ...(decoration.timezone !== undefined
            ? { timezone: decoration.timezone }
            : {}),
        },
      );
      break;
  }
}

/**
 * Mount one decorated instance onto `target`: prototype-walk it, read
 * `DECORATIONS` per method, register onto `target.route`/`.socket`/
 * `.job` — the SAME core every plain `app.get()`/`app.socket()`/
 * `app.job()` call uses, so duplicate-command/duplicate-job/malformed-
 * path detection all come for free.
 *
 * SUBCLASS-OVERRIDE POLICY (decided here, not left ambiguous): the
 * registry is keyed by the exact function a decorator recorded. If a
 * subclass overrides a decorated method WITHOUT re-applying the
 * decorator, the override — the function `instance[name]` actually
 * resolves to — carries no entry, while an ancestor prototype still
 * does. Silently keeping the ancestor's registration would bind routes
 * to a method the instance no longer runs (the override becomes
 * unreachable through them, a "silently lost" bug in the same family
 * the wrapping-decorator caveat in `registry.ts` already documents as
 * the outcome to avoid). So this REJECTS LOUDLY instead: walking the
 * prototype chain top-down (most-derived first) and comparing each
 * decorated ancestor function against `instance[name]`'s actual
 * resolution catches the mismatch — and, symmetrically, a subclass
 * that DOES re-decorate its override resolves identically and mounts
 * normally, with the ancestor's now-shadowed entry skipped via `seen`.
 *
 * @throws {RapidError} RAPID_CONFIG when a decorated method is
 *   overridden without re-decorating, when a decoration binds
 *   `connection()` off SOCKET, or when `instance` has no decorated
 *   methods anywhere in its prototype chain.
 */
export function mountModule<S extends RapidContextState>(
  target: ModuleMountTarget<S>,
  instance: object,
): void {
  const ctor = (instance as { constructor: object }).constructor;
  const meta = moduleMetaOf(ctor);
  const ctorName = (ctor as { name?: string }).name ?? '(anonymous)';
  // A RapidModule's identity lives on its fields; @Module may add the mount
  // shape and OpenAPI grouping, never name/namespace. Declaring those in
  // both places is an error, not an override — one source of truth.
  const isModule = instance instanceof RapidModule;
  // A RapidModule mounted here without a runtime would serve its routes
  // while `@On` stays silently inert and `this.log/emit/invoke` 500 on
  // first use — the exact silent outcome the @Use/@On check below throws
  // to prevent for plain classes. Fail loud on the same principle.
  if (isModule && !_isAttached(instance)) {
    throw new RapidError('RAPID_CONFIG', {
      message: `${ctorName} is a RapidModule — mount it through ` +
        `app.modules() / initModules() (which host its log, events and ` +
        `invoke), not app.module()`,
      details: { class: ctorName },
    });
  }
  if (
    isModule && meta !== undefined &&
    (meta.name !== undefined || meta.namespace !== undefined)
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message: `${ctorName} is a RapidModule — its name/namespace come ` +
        `from the class fields; @Module on it takes only ` +
        `{ prefix, version, description, tags, security, layout }`,
      details: { class: ctorName, meta },
    });
  }
  const prefixes = meta?.prefixes ?? [''];
  const namespace = isModule
    ? (instance as RapidModule).namespace
    : meta?.namespace;
  const moduleVersion = meta?.version;
  const moduleName = isModule ? (instance as RapidModule).name : meta?.name;
  const doc: ModuleDoc = {
    name: moduleName,
    // The module's name is its default tag; an explicit `tags: []` opts out.
    tags: meta?.tags ?? (moduleName !== undefined ? [moduleName] : []),
    security: meta?.security,
    description: meta?.description,
    layout: meta?.layout,
    middleware: meta?.middleware ?? [],
  };

  const seen = new Set<PropertyKey>();
  let mounted = 0;
  let proto: object | null = Object.getPrototypeOf(instance);
  while (proto !== null && proto !== Object.prototype) {
    // The class that owns this prototype level — its OWN records are the
    // decorations declared at this level (name-keyed; see registry.ts).
    const level = Object.getOwnPropertyDescriptor(proto, 'constructor')
      ?.value as object | undefined;
    const names = level === undefined ? [] : decoratedNamesOf(level);
    for (const name of names) {
      if (seen.has(name)) continue;
      const decorations = decorationsOf(level!, name);
      if (decorations === undefined) {
        // A method carrying ONLY @Use/@On (no route/command/job). A
        // RapidModule handles those through its runtime — skip quietly. A
        // plain @Module class has NO invoke/event tier, so the guard or
        // subscription would be silently inert: fail loud instead.
        if (
          !isModule &&
          (middlewareOf(level!, name) !== undefined ||
            onEventsOf(level!, name) !== undefined ||
            isActionOf(level!, name) || accessOf(level!, name) !== undefined)
        ) {
          throw new RapidError('RAPID_CONFIG', {
            message: `${ctorName}.${String(name)} has @Use/@On/@Action, but ` +
              `${ctorName} is not a RapidModule — only a RapidModule runs the ` +
              `invoke/event tier those decorators need, so here they would be ` +
              `ignored silently. Extend RapidModule, or remove them.`,
            details: { class: ctorName, method: String(name) },
          });
        }
        continue;
      }
      seen.add(name);
      // A transport decoration + @Use on the SAME method: @Use runs ONLY on
      // the in-process invoke() path — buildInvoker calls the method directly,
      // so @Use would NOT guard an HTTP/SOCKET/JOB request. A guard that reads
      // as protecting the route but silently doesn't is worse than none. Route
      // guards belong in route-scoped middleware / guardHTTP.
      if (middlewareOf(level!, name) !== undefined) {
        throw new RapidError('RAPID_CONFIG', {
          message: `${ctorName}.${String(name)} stacks @Use on a route/` +
            `command/job decorator — @Use only runs on invoke(), so it would ` +
            `NOT guard real requests. Move the guard to route-scoped ` +
            `middleware (e.g. guardHTTP(authorize(...))).`,
          details: { class: ctorName, method: String(name) },
        });
      }

      // The function INSTALLED under this name at this level — a wrapping
      // decorator's replacement, if one was stacked — via the descriptor,
      // not `proto[name]` (an accessor's getter would run with `this = proto`).
      const fn = Object.getOwnPropertyDescriptor(proto, name)?.value;
      const resolved = (instance as Record<PropertyKey, unknown>)[name];
      if (resolved !== fn) {
        const declaredOn = (level as { name?: string } | undefined)?.name ??
          '(anonymous)';
        // An OWN instance property shadowing the prototype method is the
        // constructor-autobind idiom (`this.find = this.find.bind(this)`)
        // — a different mistake from an un-decorated subclass override,
        // with different advice.
        const shadowed = Object.hasOwn(instance, name);
        throw new RapidError('RAPID_CONFIG', {
          message: shadowed
            ? `${ctorName}.${String(name)}: an own instance property shadows ` +
              `the decorated method (constructor autobind?) — rapid binds ` +
              `\`this\` for you; remove the assignment.`
            : `${ctorName}.${String(name)} overrides a method decorated on ` +
              `${declaredOn} without re-declaring its decorators — the ` +
              `base class's routes/commands/jobs are unreachable through ` +
              `this override. Either remove the override or re-apply the ` +
              `same decorator(s) on ${ctorName}.prototype.${String(name)}.`,
          details: { class: ctorName, method: String(name), declaredOn },
        });
      }

      const label = `${ctorName}.${String(name)}`;
      // How many ROUTES this one method ends up serving, across every
      // decoration on it (aliases included) — more than one means their
      // operationIds must be disambiguated, or the OpenAPI document
      // repeats an id it requires to be unique.
      const httpRoutes = decorations.reduce(
        (total, d) =>
          d.kind === 'HTTP' ? total + prefixes.length * d.paths.length : total,
        0,
      );
      const httpDecorations = decorations.filter((d) =>
        d.kind === 'HTTP'
      ).length;
      for (const decoration of decorations) {
        registerDecoration(
          target,
          decoration,
          resolved as BoundMethod,
          instance,
          prefixes,
          namespace,
          moduleVersion,
          label,
          doc,
          httpRoutes > 1,
          httpDecorations > 1,
        );
        mounted++;
      }
    }
    proto = Object.getPrototypeOf(proto);
  }

  if (mounted === 0) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        `app.module(new ${ctorName}(...)) found no @GET/@POST/@PUT/@PATCH/` +
        `@DELETE/@SOCKET/@JOB decorated methods anywhere on its prototype ` +
        `chain — nothing to mount`,
      details: { class: ctorName },
    });
  }
}

/**
 * Does this instance carry any route/socket/job decoration on its
 * prototype chain? `app.modules()` mounts only the instances that do —
 * an event-only or invoke-only module has nothing for a transport.
 */
export function hasDecorations(instance: object): boolean {
  let proto: object | null = Object.getPrototypeOf(instance);
  while (proto !== null && proto !== Object.prototype) {
    const level = Object.getOwnPropertyDescriptor(proto, 'constructor')
      ?.value as object | undefined;
    if (level !== undefined) {
      for (const name of decoratedNamesOf(level)) {
        if (decorationsOf(level, name) !== undefined) return true;
      }
    }
    proto = Object.getPrototypeOf(proto);
  }
  return false;
}
