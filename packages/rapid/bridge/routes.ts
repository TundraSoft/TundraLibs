/**
 * @fileoverview {@link routes} — serve a table of module operations — and
 * {@link listRoutes}, what an app serves.
 *
 * @module
 */

import type { HTTPMethod } from '@tundralibs/compat/http';
import {
  type ModuleFile,
  type ModuleHost,
  type ModuleOperation,
  permits,
} from '@tundralibs/modulator';
import type { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidBinder,
  RapidContextResponse,
  RapidContextState,
  RapidRouteCache,
  RapidRouteEntry,
  RapidRouteOpenApi,
  RapidRouteResponse,
  RapidTaggedReply,
} from '../types/mod.ts';
import { extractBind, pathSlug } from '../utils/mod.ts';
import { ATTACHED, type AttachedHost } from './attached.ts';
import { fileReply, moduleReply, STREAM_TYPE } from './moduleReply.ts';
import { attach, type ModulesOptions } from './modules.ts';
import { type PlannedRow, planRows, refuse } from './planRows.ts';
import { leftOver, withoutToken } from './rowBody.ts';
import type { PageRow, RouteRow, RouteRowOptions } from './rows.ts';

/** One route of an app, as {@link listRoutes} returns it. */
export type RouteListing = {
  verb: HTTPMethod;
  path: string;
  /** Set when the route answers one version of the path. */
  version?: string;
  /** A `PAGE` row: a template with no operation. */
  page?: true;
  /**
   * `namespace.name`; this and the rest are missing for a route outside a
   * table, and for a `PAGE`, which has at most a permission.
   */
  module?: string;
  command?: string;
  /** What the caller must hold; missing when anyone may call. */
  permission?: string;
  effect?: ModuleOperation['effect'];
};

type Listed = Omit<RouteListing, 'verb' | 'path' | 'version'>;

const listed = new WeakMap<object, Listed>();

/** The channels a `cache.key` may carry, as rapid allows them. */
const KEYED = new Set([
  'query',
  'paging',
  'header',
  'cookie',
  'config',
  'state',
  'auth',
  'clientAddress',
]);

/**
 * Serve `rows`, each a verb and a path for one module operation. Attaches
 * `host` first, as {@link modules} does with the same `options`; when
 * `modules()` already attached it, pass `{}`. The host starts once every row
 * is in.
 *
 * An operation's inputs are found by name: a path parameter, then rapid's
 * paging for a `paging()` input, then the query string for GET and DELETE, or
 * the body for the other verbs. A single object input left over is the whole
 * query or body. `from` overrides any of them. The module validates and judges
 * every call, a body field it does not declare included; a row adds nothing.
 *
 * @throws {RapidError} RAPID_CONFIG, naming the row and what to change,
 *   before the host starts: the operation is no access point or its module is
 *   not mounted; no input takes a path parameter; `from` names a path
 *   parameter the path lacks or an input the operation lacks; a GET changes
 *   something; a query input has a name rapid keeps; an upload has no body to
 *   come in or the app takes no files; `show` is on an operation that returns
 *   no file; two rows have the same verb and path; or rapid refuses the
 *   route.
 * @throws whatever a module's `_start` throws.
 *
 * @example
 * ```ts ignore
 * await routes(app, host, { caller }, [
 *   GET('/products', Products, 'list'),
 *   GET('/products/:id:', Products, 'view'),
 *   POST('/products', Products, 'create', { status: 201 }),
 * ]);
 * ```
 */
export async function routes<S extends RapidContextState>(
  app: Application<S>,
  host: ModuleHost,
  options: ModulesOptions,
  rows: readonly (RouteRow | PageRow)[],
): Promise<void> {
  const planned = planRows(host, rows, {
    uploads: (app.option('uploads')?.allowedExtensions ?? []).length > 0,
  });
  if (!app.container.has(ATTACHED)) attach(app, host, options);
  else if (
    app.container.dispense(ATTACHED).host !== host ||
    Object.keys(options).length > 0
  ) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'routes(): this app already has a module host. Pass that same host and {} as options; `caller` and `omit` belong to the call that attached it',
    });
  }
  const attached = app.container.dispense(ATTACHED);
  const described = describer(app, host, rows);
  for (const plan of planned) {
    const row = 'page' in plan ? plan : plan.row;
    try {
      const entry = 'page' in plan
        ? servePage(app, attached, plan)
        : serve(app, attached, plan, described(plan));
      listed.set(app.routes.at(-1)!, entry);
    } catch (error) {
      if (!(error instanceof RapidError)) throw error;
      refuse(row, error.message);
    }
  }
  await host.start();
}

/**
 * What the API document says about each row in turn. The first row of a
 * command has the command as its operation id; a later one, and one whose id
 * another route took, adds its verb and path to it.
 */
function describer<S extends RapidContextState>(
  app: Application<S>,
  host: ModuleHost,
  rows: readonly (RouteRow | PageRow)[],
): (plan: PlannedRow) => RapidRouteOpenApi {
  const about = new Map(
    host.spec().modules.map(({ module, description }) => [module, description]),
  );
  const taken = new Set([
    ...app.routes.map(({ openapi }) => openapi?.operationId),
    ...rows.map(({ options }) =>
      'openapi' in options ? options.openapi?.operationId : undefined
    ),
  ]);
  return ({ row: { verb, path, options }, operation, inputs }) => {
    const { module, command, summary, output } = operation;
    const documented = options.uiOnly !== true && options.partOnly !== true;
    const own = [verb.toLowerCase(), pathSlug(path), options.version]
      .filter((part) => part !== undefined && part !== '').join('_');
    const operationId = taken.has(command) ? `${command}_${own}` : command;
    if (documented && options.openapi?.operationId === undefined) {
      taken.add(operationId);
    }
    return {
      summary,
      operationId,
      tags: [module],
      module: {
        name: module,
        namespace: module.slice(0, module.lastIndexOf('.')),
        description: about.get(module)!,
      },
      ...options.openapi,
      ...(output.kind === 'page' ? { paging: true } : {}),
      binds: [...inputs.values()],
    };
  };
}

/** Register one operation's route. */
function serve<S extends RapidContextState>(
  app: Application<S>,
  attached: AttachedHost,
  { row, operation, inputs, taken, uploadBytes }: PlannedRow,
  openapi: RapidRouteOpenApi,
): Listed {
  const {
    from: _from,
    show: _show,
    openapi: _openapi,
    middleware = [],
    status,
    headers: _headers,
    redirect: _redirect,
    notice: _notice,
    cache,
    ...route
  } = row.options;
  // One answer for everyone, so it is made for nobody in particular.
  const shared = cache !== undefined && operation.permission === undefined &&
    cache.key?.some(({ source }) => source === 'auth') !== true;
  app.route(
    row.verb,
    row.path,
    {
      ...route,
      ...(cache === undefined
        ? {}
        : { cache: keyed(cache, attached, [...inputs.values()], shared) }),
      response: responseOf(operation, status),
      openapi,
      // The module counts each file; this only lets them in, and the fields.
      ...(uploadBytes === undefined ? {} : {
        uploads: {
          maxSize: uploadBytes +
            Math.max(0, app.option('server')?.maxBodySize ?? 0),
        },
      }),
    },
    ...middleware,
    async (ctx) => {
      const values = await Promise.all(
        [...inputs].map(async ([name, input]) => {
          const value = input.read === undefined
            ? await extractBind(input, ctx)
            : await input.read(ctx);
          return [
            name,
            input.source === 'payload' ? withoutToken(ctx, value) : value,
          ];
        }),
      );
      const extra = taken === undefined
        ? {}
        : await leftOver(ctx, taken, [...inputs.keys()]);
      return replyOf(
        await attached.host.command(
          operation.command,
          { ...extra, ...Object.fromEntries(values) },
          shared ? undefined : attached.callerOf(ctx.auth),
        ),
        operation,
        row.options as RouteRowOptions,
        ctx.surface === 'ui',
      );
    },
  );
  const { module, command, permission, effect } = operation;
  return {
    module,
    command,
    ...(permission === undefined ? {} : { permission }),
    effect,
  };
}

/** The row's own key, then every input it takes and, unless shared, the caller. */
const keyed = (
  cache: RapidRouteCache,
  attached: AttachedHost,
  inputs: readonly RapidBinder[],
  shared: boolean,
): RapidRouteCache => ({
  ...cache,
  key: [
    ...cache.key ?? [],
    ...inputs.filter(({ source }) => KEYED.has(source)),
    ...(shared ? [] : [{
      source: 'auth' as const,
      validate: (identity: unknown) => attached.callerOf(identity) ?? null,
    }]),
  ],
});

/** Register a page that has no operation. */
function servePage<S extends RapidContextState>(
  app: Application<S>,
  attached: AttachedHost,
  { path, options: { data = {}, permission, ...route } }: PageRow,
): Listed {
  const { template } = route;
  app.route(
    'GET',
    path,
    {
      ...route,
      template: {
        prefer: 'html',
        ...('name' in template ? { render: template } : template),
      },
      ...(route.partOnly ? {} : { uiOnly: true }),
    },
    (ctx) => {
      if (permission !== undefined) {
        const caller = attached.callerOf(ctx.auth);
        if (caller === undefined || !permits(caller, permission)) {
          throw new RapidError(
            caller === undefined
              ? 'RAPID_UNAUTHENTICATED'
              : 'RAPID_ACCESS_DENIED',
          );
        }
      }
      return { content: data };
    },
  );
  return { page: true, ...(permission === undefined ? {} : { permission }) };
}

/** Every route of `app` in registration order, function-style ones included. */
export const listRoutes = <S extends RapidContextState>(
  app: Application<S>,
): RouteListing[] =>
  app.routes.map((entry: RapidRouteEntry<S>) => ({
    verb: entry.method,
    path: entry.path,
    ...(entry.version === undefined ? {} : { version: entry.version }),
    ...listed.get(entry),
  }));

/** The operation's declared output as the route's `response`: described, not checked. */
function responseOf(
  { output: { kind, schema } }: ModuleOperation,
  status: number | undefined,
): RapidRouteResponse {
  if (kind === 'nothing') return 'none';
  if (kind === 'link') return 'redirect';
  const row = schema?.toJSONSchema();
  if (kind === 'stream') {
    return {
      body: 'stream',
      type: STREAM_TYPE,
      item: { toJSONSchema: () => row },
    };
  }
  return {
    body: {
      toJSONSchema: () =>
        kind === 'file'
          ? { type: 'string', format: 'binary' }
          : kind === 'one'
          ? row
          : { type: 'array', items: row },
    },
    ...(kind === 'file' ? { type: 'application/octet-stream' } : {}),
    // rapid refuses a status that carries no body.
    ...(status === undefined ? {} : { status: status as 200 }),
  };
}

/** A result as a reply, before the row's own status and headers. */
function contentOf(
  result: unknown,
  { output: { kind } }: ModuleOperation,
  show: RouteRowOptions['show'],
): RapidContextResponse {
  if (kind === 'file') return fileReply(result as ModuleFile, show);
  if (kind === 'page' || kind === 'link' || kind === 'stream') {
    return moduleReply(result as RapidTaggedReply)!;
  }
  if (kind === 'nothing') return { status: 204, content: '' };
  if (typeof result === 'string') return { content: result };
  // A reply's content is text or an object; JSON has numbers and null as well.
  return typeof result === 'object' && result !== null
    ? { content: result as Record<string, unknown> }
    : {
      content: JSON.stringify(result ?? null),
      headers: { 'content-type': 'application/json' },
    };
}

const valueOf = <V>(
  option: V | ((result: unknown) => V) | undefined,
  result: unknown,
): V | undefined =>
  typeof option === 'function'
    ? (option as (result: unknown) => V)(result)
    : option;

function replyOf(
  result: unknown,
  operation: ModuleOperation,
  { status, headers, redirect, notice, show }: RouteRowOptions,
  asPage: boolean,
): RapidContextResponse {
  const reply = contentOf(result, operation, show);
  // One of the two: `redirect` is where a browser goes next, and a `location`
  // header tells an API client what was made. Together they fight.
  const to = asPage ? valueOf(redirect, result) : undefined;
  const own = Object.entries(valueOf(headers, result) ?? {}).filter(([name]) =>
    to === undefined || name.toLowerCase() !== 'location'
  );
  const say = valueOf(notice, result);
  return {
    ...reply,
    ...(status === undefined ? {} : { status }),
    ...(headers === undefined ? {} : {
      headers: {
        ...reply.headers as Record<string, string>,
        ...Object.fromEntries(own),
      },
    }),
    ...(to === undefined ? {} : { redirect: to }),
    ...(say === undefined ? {} : { notice: say }),
  };
}
