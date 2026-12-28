/**
 * @fileoverview The composer — a page declared as `compose: { slot:
 * '/orgs/:code:/stats' }` runs those routes IN-PROCESS under its own
 * request: one authentication, every part behind its own `access` and its
 * own middleware, rendered through its own template, the results attached
 * to the reply as `content.parts`. Deferred parts render a placeholder; the
 * client runtime fetches them all in ONE follow-up request
 * (`GET <page>?parts=a,b`), which this module also answers.
 *
 * Planned once at boot ({@link planCompose}: every part is a GET route
 * whose params the page can supply), run per request ({@link runCompose})
 * under the app's `ui.compose` caps.
 *
 * @module
 */

import { ambient } from '@tundralibs/ambient';
import type { DoctorContainer } from '@tundralibs/doctor';
import type { HTTPContext } from '../context/HTTPContext.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidComposeSlot,
  RapidContextResponse,
  RapidContextState,
  RapidRouteEntry,
  RapidUiComposeOptions,
} from '../types/mod.ts';
import { type Html, html, render } from '../ui/html.ts';
import { renderErrorFragment, renderFragment } from '../ui/represent.ts';
import { accessGuard, type AccessHost } from './access.ts';
import { checkReturned } from './bindings.ts';
import type { CacheHost } from './cache.ts';
import { compose } from './compose.ts';
import { type ErrorMapperHost, mapError } from './mapError.ts';
import { attachContainer } from './requestContainer.ts';
import { runHandler } from './runHandler.ts';
import { isStreamBody, toReadableStream } from './streams.ts';

/** The caps with every default filled in (see `RapidUiComposeOptions`). */
export type ComposeLimits = Required<RapidUiComposeOptions>;

/** The defaults `ui.compose` leaves unset. */
export const COMPOSE_DEFAULTS: ComposeLimits = Object.freeze({
  maxParts: 5,
  concurrency: 4,
  timeout: 2,
});

/** One planned part: the route it is and how the page feeds it. */
export type ComposePlanPart = {
  name: string;
  /** `GET /orgs/:code:/stats` — what logs, `access` and `ctx.action` call it. */
  action: string;
  route: RapidRouteEntry;
  /** The part's path param name → the page's, fully resolved. */
  params: Readonly<Record<string, string>>;
  defer: boolean;
};

/** A page's resolved parts, in declaration order. */
export type ComposePlan = {
  readonly parts: readonly ComposePlanPart[];
  readonly byName: ReadonlyMap<string, ComposePlanPart>;
};

const PATH_PARAM = /:([^:/]+):/g;

const configError = (
  label: string,
  message: string,
  details: Record<string, unknown>,
) =>
  new RapidError('RAPID_CONFIG', {
    message: `${label}: ${message}`,
    details,
  });

const paramsOf = (path: string): string[] =>
  [...path.matchAll(PATH_PARAM)].map((match) => match[1]!);

/** The GET route at `path` for a page of `version`: it, `fallback`, unversioned. */
function findPart(
  routes: readonly RapidRouteEntry[],
  path: string,
  version: string | undefined,
  fallback: string | undefined,
): RapidRouteEntry | undefined {
  const found = routes.filter((r) => r.method === 'GET' && r.path === path);
  return found.find((r) => r.version === version) ??
    found.find((r) => r.version === fallback) ??
    found.find((r) => r.version === undefined);
}

/**
 * Find the routes a page's `compose` names.
 *
 * @param fallback - `server.versioning.default`, tried after the page's own.
 * @throws {RapidError} RAPID_CONFIG — compose on a non-GET route, an
 *   empty set, more parts than `maxParts`, a part that is only served by
 *   another verb, binds the payload or is itself composed, a param the page
 *   path cannot supply, a `params` key the part does not have, or a deferred
 *   part with no template (nothing to deliver);
 *   RAPID_COMPOSE_UNKNOWN_ROUTE — a path no route has.
 */
export function planCompose<S extends RapidContextState>(
  route: RapidRouteEntry<S>,
  routes: readonly RapidRouteEntry<S>[],
  limits: ComposeLimits,
  fallback?: string,
): ComposePlan {
  const label = `${route.method} ${route.path}`;
  const slots = route.compose!;
  if (route.method !== 'GET') {
    throw configError(label, 'compose is for GET routes — a page is a read', {
      method: route.method,
      path: route.path,
    });
  }
  const names = Object.keys(slots);
  if (names.length === 0) {
    throw configError(label, 'compose declares no parts', { path: route.path });
  }
  if (names.length > limits.maxParts) {
    throw configError(
      label,
      `compose declares ${names.length} parts; ui.compose.maxParts is ${limits.maxParts}`,
      { path: route.path, parts: names.length, maxParts: limits.maxParts },
    );
  }
  const all = routes as unknown as readonly RapidRouteEntry[];
  const pageParams = new Set(paramsOf(route.path));
  const parts = names.map((name): ComposePlanPart => {
    const raw = slots[name]!;
    const { route: path, params: mapped = {}, defer = false } =
      typeof raw === 'string' ? { route: raw } : raw;
    const where = `part '${name}'`;
    const refuse = (message: string, detail: Record<string, unknown> = {}) =>
      configError(label, `${where} ${message}`, {
        part: name,
        route: path,
        ...detail,
      });
    const target = findPart(all, path, route.version, fallback);
    if (target === undefined) {
      const other = all.find((r) => r.path === path);
      if (other !== undefined && other.method !== 'GET') {
        throw refuse(
          `is '${path}', served by ${other.method} — a part is a read`,
          { method: other.method },
        );
      }
      throw new RapidError('RAPID_COMPOSE_UNKNOWN_ROUTE', {
        message:
          `${label}: ${where} is '${path}', but no GET route has that path`,
        details: { part: name, route: path },
      });
    }
    if (target.compose !== undefined) {
      throw refuse(`is '${path}', itself a composed page`);
    }
    if (target.openapi?.binds?.some((b) => b.source === 'payload')) {
      throw refuse(
        `is '${path}', which binds the request payload — a part has none`,
      );
    }
    const own = paramsOf(path);
    const loose = Object.keys(mapped).find((key) => !own.includes(key));
    if (loose !== undefined) {
      throw refuse(`maps param '${loose}', which '${path}' does not have`, {
        param: loose,
      });
    }
    const params = Object.fromEntries(
      own.map((param) => [param, mapped[param] ?? param]),
    );
    const missing = own.find((param) => !pageParams.has(params[param]!));
    if (missing !== undefined) {
      throw refuse(
        `needs param '${missing}', which the page path does not carry — map it with params: { ${missing}: '<page param>' }`,
        { param: missing },
      );
    }
    if (defer && target.template === undefined) {
      throw refuse(
        `is deferred but '${path}' has no template — the follow-up fetch delivers markup`,
      );
    }
    return { name, action: `GET ${path}`, route: target, params, defer };
  });
  return { parts, byName: new Map(parts.map((p) => [p.name, p])) };
}

/**
 * Read a handler's `reply.compose`: `undefined` when it chose nothing
 * (every declared part), else the set it named.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID — not an array of strings,
 *   or a name the page does not declare: a reply only narrows the
 *   declared set, it never adds to it.
 */
export function chosenParts(
  plan: ComposePlan,
  compose: unknown,
  action: string,
): ReadonlySet<string> | undefined {
  if (compose === undefined) return undefined;
  const invalid = (detail: Record<string, unknown>): never => {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `${action}: reply.compose must name parts this page declares (${
        [...plan.byName.keys()].join(', ')
      })`,
      details: detail,
    });
  };
  if (!Array.isArray(compose)) invalid({ compose: typeof compose });
  for (const name of compose as unknown[]) {
    if (typeof name !== 'string' || !plan.byName.has(name)) {
      invalid({ part: String(name) });
    }
  }
  return new Set(compose as string[]);
}

/**
 * Read a `?parts=` selection: `undefined` when the query carries none
 * (a first paint), else the validated set of part names.
 *
 * @throws {RapidError} RAPID_COMPOSE_PARTS (400) — several `parts`
 *   values, an empty name, a repeated name, or one the page does not
 *   declare. (A selection can never exceed `maxParts`: it is drawn from
 *   a declared set the boot already capped.)
 */
export function selectParts(
  plan: ComposePlan,
  query: URLSearchParams,
): ReadonlySet<string> | undefined {
  const values = query.getAll('parts');
  if (values.length === 0) return undefined;
  const refuse = (reason: string, part?: string): never => {
    throw new RapidError('RAPID_COMPOSE_PARTS', {
      details: { reason, ...(part !== undefined ? { part } : {}) },
    });
  };
  if (values.length > 1) refuse('repeated-query');
  const names = values[0]!.split(',').map((n) => n.trim());
  const selected = new Set<string>();
  for (const name of names) {
    if (name === '') refuse('empty');
    if (!plan.byName.has(name)) refuse('unknown', name);
    if (selected.has(name)) refuse('repeated', name);
    selected.add(name);
  }
  return selected;
}

/** What one part came back with, before representation. */
type Outcome = {
  status: number;
  content: unknown;
  paging?: RapidContextResponse['paging'];
  ok: boolean;
};

/** What {@link runCompose} needs from the request beyond the context. */
export type ComposeRun = {
  /** The app: its cache store, auth binding, error mapper and container. */
  app: CacheHost & AccessHost & ErrorMapperHost & {
    readonly container: DoctorContainer;
  };
  limits: ComposeLimits;
  mode: 'DEVELOPMENT' | 'PRODUCTION';
  /** Render parts as markup (the page is HTML) or hand back data (JSON). */
  asHtml: boolean;
  /** The `?parts=` selection; absent on first paint (non-deferred parts run, deferred ones place a loader). */
  select?: ReadonlySet<string>;
  /** First paint only: the parts the handler chose (`reply.compose`); absent = all declared. */
  chosen?: ReadonlySet<string>;
};

/** The page URL that fetches exactly `names` — the same path and query, `parts` set. */
function partsUrl(
  ctx: HTTPContext<RapidContextState>,
  names: readonly string[],
): string {
  const url = new URL(ctx.url);
  url.searchParams.set('parts', names.join(','));
  url.searchParams.delete('retry');
  return `${url.pathname}${url.search}`;
}

/** The page's context as the part's own request. */
function partView(
  ctx: HTTPContext<RapidContextState>,
  { action, route, params: mapped }: ComposePlanPart,
): HTTPContext<RapidContextState> {
  const params = Object.fromEntries(
    Object.entries(mapped).map(([own, page]) => [own, ctx.params[page]!]),
  );
  return ctx._part({
    action,
    path: route.path.replace(
      PATH_PARAM,
      (_, name) => encodeURIComponent(params[name]!),
    ),
    params,
    template: route.template,
  });
}

/** The outcome of a throw: the mode-collapsed envelope the API would answer. */
async function failed(
  ctx: HTTPContext<RapidContextState>,
  view: HTTPContext<RapidContextState>,
  part: ComposePlanPart,
  run: ComposeRun,
  error: unknown,
): Promise<Outcome> {
  const err = RapidError.from(
    (await mapError(run.app, error, view, ctx)).error,
  );
  const server = err.status >= 500;
  ctx.app.log[server ? 'error' : 'warn'](
    `compose part '${part.name}' (${part.action}) ${
      server ? 'failed' : 'refused'
    }: ${err.message}`,
    {
      code: err.code,
      status: err.status,
      requestId: ctx.requestId,
      action: ctx.action,
      part: part.name,
      ...(server ? { stack: err.stack, ...err.context.debug } : {}),
    },
  );
  const payload = err.payload(run.mode);
  return {
    status: err.status,
    content: typeof payload === 'object' && payload !== null
      ? { ...payload, requestId: ctx.requestId }
      : payload,
    ok: false,
  };
}

/** A `uiOnly` part does not exist on the api surface, as asked directly. */
const hiddenOnApi = (
  ctx: HTTPContext<RapidContextState>,
  part: ComposePlanPart,
): boolean => ctx.surface === 'api' && part.route.uiOnly === true;

/**
 * The part's route as a request would run it, less what already ran for the
 * page: its `access`, its own middleware, then its handler through its cache.
 */
async function serve(
  ctx: HTTPContext<RapidContextState>,
  view: HTTPContext<RapidContextState>,
  part: ComposePlanPart,
  { app }: ComposeRun,
): Promise<Outcome> {
  if (hiddenOnApi(ctx, part)) {
    throw new RapidError('RAPID_NOT_FOUND', { message: 'Not found' });
  }
  const { route, action } = part;
  let handled = false;
  const chain = [
    ...(route.access === undefined
      ? []
      : [accessGuard(app, route.access, action)]),
    ...route.middlewares,
  ];
  await compose<RapidContextState, HTTPContext<RapidContextState>>(
    chain as never,
  )(view, async () => {
    const reply = checkReturned(await runHandler(view, app, route), view);
    handled = true;
    if (reply !== undefined && view.response === null) view.response = reply;
  });
  const reply = view.response;
  const content = reply?.content ?? null;
  if (content instanceof Uint8Array || isStreamBody(content)) {
    // Nobody will read it: release the source.
    if (isStreamBody(content)) {
      toReadableStream(content).cancel().catch(() => {});
    }
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `${action} answers bytes — a part answers data`,
      details: { part: part.name },
    });
  }
  return {
    status: view.status,
    content,
    ...(reply?.paging === undefined ? {} : { paging: reply.paging }),
    // A middleware that answered 4xx itself refused the part.
    ok: handled || view.status < 400,
  };
}

/** Run one part within its time budget; a throw becomes its error envelope. */
async function runPart(
  ctx: HTTPContext<RapidContextState>,
  view: HTTPContext<RapidContextState>,
  part: ComposePlanPart,
  run: ComposeRun,
): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new RapidError('RAPID_TIMEOUT', {
            message: `part '${part.name}' exceeded ${run.limits.timeout}s`,
            details: { part: part.name, action: part.action },
          }),
        ),
      run.limits.timeout * 1000,
    );
  });
  // Its own ambient scope, so the part's log lines name the part.
  const served = ambient.child({ action: part.action }, () => {
    attachContainer(run.app.container);
    return serve(ctx, view, part, run);
  });
  // A part that outlives its budget keeps running; its late result is
  // simply never read.
  served.catch(() => {});
  try {
    return await Promise.race([served, expiry]);
  } catch (error) {
    return await failed(ctx, view, part, run, error);
  } finally {
    clearTimeout(timer);
  }
}

/** The part's wrapper: what the runtime matches a deferred result against. */
const wrap = (
  name: string,
  status: number,
  inner: Html | undefined,
  loader?: string,
): Html => {
  // The formatter would reflow an `html` literal with whitespace the
  // runtime and the tests would then have to tolerate — kept verbatim.
  // deno-fmt-ignore
  const load = loader === undefined ? undefined : html` data-action="${loader}" data-load data-compose aria-busy="true"`;
  // deno-fmt-ignore
  return html`<div data-part="${name}" data-status="${status}"${load}>${inner}</div>`;
};

/**
 * Run a page's parts for this request. On first paint (`select` absent)
 * the non-deferred parts run, up to `concurrency` at once, each within
 * `timeout`; deferred parts become placeholders carrying ONE follow-up
 * URL — both narrowed to `chosen` when the handler named parts. With
 * `select`, exactly those parts run. A part the caller may not
 * reach, or that failed, is its error envelope — rendered through the
 * app's error templates when `asHtml` — never its content. A part that
 * timed out (504) carries a one-shot retry loader unless this request IS
 * the retry (`?retry`).
 */
export async function runCompose(
  ctx: HTTPContext<RapidContextState>,
  plan: ComposePlan,
  run: ComposeRun,
): Promise<Record<string, RapidComposeSlot>> {
  // A part the handler did not choose runs nothing and gets no slot —
  // not an error slot, which would name an action the page did not show.
  const chosen = (p: ComposePlanPart) => run.chosen?.has(p.name) ?? true;
  // A hidden part has its answer already: nothing to defer.
  const later = (p: ComposePlanPart) => p.defer && !hiddenOnApi(ctx, p);
  const active = run.select === undefined
    ? plan.parts.filter((p) => !later(p) && chosen(p))
    : plan.parts.filter((p) => run.select!.has(p.name));
  if (run.asHtml && run.select !== undefined) {
    const untemplated = active.find((p) => p.route.template === undefined);
    if (untemplated !== undefined) {
      throw new RapidError('RAPID_COMPOSE_PARTS', {
        details: { reason: 'untemplated', part: untemplated.name },
      });
    }
  }
  const retrying = new URL(ctx.url).searchParams.has('retry');
  const views = active.map((part) => partView(ctx, part));
  const outcomes = new Array<Outcome>(active.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < active.length) {
      const i = next++;
      outcomes[i] = await runPart(ctx, views[i]!, active[i]!, run);
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(run.limits.concurrency, active.length) },
      worker,
    ),
  );
  const slots: Record<string, RapidComposeSlot> = {};
  for (const [i, part] of active.entries()) {
    let out = outcomes[i]!;
    if (!run.asHtml) {
      slots[part.name] = { status: out.status, content: out.content };
      continue;
    }
    if (out.ok) {
      if (part.route.template === undefined) {
        slots[part.name] = { status: out.status, content: out.content };
        continue;
      }
      try {
        slots[part.name] = {
          status: out.status,
          html: wrap(
            part.name,
            out.status,
            renderFragment(part.route.template, out.content, ctx, out.paging),
          ),
        };
        continue;
      } catch (error) {
        // A template that throws fails its own part, as its handler would.
        out = await failed(ctx, views[i]!, part, run, error);
      }
    }
    const retry = out.status === 504 && !retrying
      ? partsUrl(ctx, [part.name]) + '&retry=1'
      : undefined;
    slots[part.name] = {
      status: out.status,
      html: wrap(
        part.name,
        out.status,
        renderErrorFragment(
          out.status,
          // `part` tells the template it renders inside a tile, not a page.
          {
            ...(typeof out.content === 'object'
              ? out.content
              : { message: String(out.content) }),
            part: part.name,
          },
          ctx,
          run.mode,
        ),
        retry,
      ),
    };
  }
  if (run.select === undefined) {
    const deferred = plan.parts.filter((p) => later(p) && chosen(p));
    const loader = deferred.length === 0
      ? undefined
      : partsUrl(ctx, deferred.map((p) => p.name));
    for (const part of deferred) {
      slots[part.name] = {
        status: 202,
        deferred: true,
        ...(run.asHtml
          ? { html: wrap(part.name, 202, undefined, loader) }
          : {}),
      };
    }
  }
  return slots;
}

/** The `?parts=` response body on the ui surface: every selected part's wrapper, in declaration order. */
export function partsFragment(
  slots: Readonly<Record<string, RapidComposeSlot>>,
): string {
  return Object.values(slots).map((s) => render(s.html!)).join('');
}
