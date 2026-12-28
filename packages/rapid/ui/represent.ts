/**
 * @fileoverview The representer — the innermost-onion step that turns a
 * templated route's data reply into HTML when the request asks for it.
 * Three deterministic signals decide (never `Accept`): the `api`
 * surface → JSON, always; otherwise the `rapid-swap` request header
 * (our client runtime) → the FRAGMENT, always; otherwise the route's
 * `prefer` → JSON unchanged (default) or the layout-wrapped page. (One
 * deliberate exception: `representError` consults `Accept`
 * for UNMATCHED requests when `errorTemplates` are configured — see
 * its doc.) Runs before every middleware's post-`next()` view, so
 * `etag`/`compress`/loggers see the final HTML, not the data object.
 *
 * @module
 */

import { RapidError } from '../errors/mod.ts';
import type { HTTPContext } from '../context/HTTPContext.ts';
import type {
  RapidContextResponse,
  RapidContextState,
  RapidNotice,
  RapidRouteTemplate,
  RapidTemplate,
  RapidView,
} from '../types/mod.ts';
import {
  CSRF_TOKEN,
  escapeRegExp,
  isSwap,
  markOf,
  maskToken,
  negotiate,
  verifySignedValue,
} from '../utils/mod.ts';
import { isStreamBody, toReadableStream } from '../utils/streams.ts';
import { assertRedirectTarget } from '../utils/redirectTarget.ts';
import { type Html, isHtml, render } from './html.ts';
import { DefaultErrorPage } from './errorPage.ts';

export { isTemplate, normalizeRouteTemplate } from '../utils/routeTemplate.ts';

/**
 * The frozen per-request view bag (D1): `requestId`, `path` (the routed
 * path — api prefix and path-mode version stripped), raw `query` (last
 * value wins), and the `csrf` cookie's token when present. Nothing
 * from the auth bag — identity reaches templates only through the
 * `ui.view` projection configured at `Application.initialize`.
 */
export function buildView<S extends RapidContextState>(
  ctx: HTTPContext<S>,
  paging?: RapidContextResponse['paging'],
  notice?: Readonly<Required<RapidNotice>>,
): RapidView {
  const url = new URL(ctx.url);
  // Published MASKED under a fresh pad per response (BREACH: a stable
  // secret next to reflected input in a compressed body leaks by length);
  // csrf() unmasks whatever comes back, and the bare cookie value the swap
  // runtime echoes stays valid.
  const bare = csrfTokenOf(ctx);
  const csrfToken = bare === undefined ? undefined : maskToken(bare);
  // The opt-in identity projection (`ui.view` at initialize) merges OVER
  // the defaults — its fields, and only its fields, cross from ctx into
  // template reach.
  const extra = callChecked(
    () => ctx.app.uiOptions?.view?.(ctx as never),
    'the ui.view projection',
  );
  const assets = ctx.app.uiOptions?.assets;
  const app = ctx.app;
  return Object.freeze({
    requestId: ctx.requestId,
    runtimePath: ctx.app.uiOptions?.runtimePath ?? '/__rapid/ui.js',
    // Resolution: the explicit manifest map (bundler/Workers path) wins,
    // then the LAZY content hash from a fingerprint-enabled
    // `server.static` mount, then passthrough — so templates never
    // branch and an unmapped path is simply itself.
    asset: (p: string): string => {
      const version = assets?.[p] ?? app.assetVersion(p);
      return version === undefined ? p : `${p}?v=${version}`;
    },
    path: ctx.path,
    query: Object.freeze(
      Object.fromEntries(url.searchParams),
    ) as Readonly<Record<string, string>>,
    ...(csrfToken !== undefined ? { csrfToken } : {}),
    // The reply's window — RESPONSE-derived, like the notice below.
    // Page and size fall back to the resolved request window, exactly as
    // the HTTP headers do, so the two faces of a route never disagree.
    ...(paging === undefined ? {} : {
      paging: Object.freeze({
        page: paging.page ?? ctx.args.paging.page,
        size: paging.size ?? ctx.args.paging.size,
        ...(paging.total === undefined ? {} : { total: paging.total }),
      }),
    }),
    ...(notice === undefined ? {} : { notice }),
    ...extra,
  });
}

export { isSwap } from '../utils/isSwap.ts';

/** `ctx.app.uiOptions`, typed once (the accessor the helpers share). */
const uiOf = <S extends RapidContextState>(ctx: HTTPContext<S>) =>
  ctx.app.uiOptions;

/**
 * The csrf token VALID FOR THIS RESPONSE: what csrf() issued or confirmed on
 * the way in (the request cookie is absent on a first visit and stale on
 * the response that rotates the session), else the cookie.
 */
const csrfTokenOf = <S extends RapidContextState>(
  ctx: HTTPContext<S>,
): string | undefined =>
  markOf(ctx, CSRF_TOKEN) ?? ctx.cookies[uiOf(ctx)?.csrfCookie ?? 'csrf'];

/** Read one header from a reply's `headers` value (Headers or record). */
const replyHeader = (
  headers: RapidContextResponse['headers'],
  name: string,
): string | null => {
  if (headers === undefined) return null;
  if (headers instanceof Headers) return headers.get(name);
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
};

/**
 * Compiled member-tests for {@link mergeVary}, cached by name — the
 * names come from app CONFIG (plus the fixed `Cookie`/`Accept` stamps),
 * so the map is small and bounded; without it every templated request
 * would recompile one RegExp per configured name.
 */
const VARY_NAME_PATTERNS = new Map<string, RegExp>();

/** Merge one name into a `Vary` value (comma-set, case-insensitive). */
const mergeVary = (vary: string | null, name: string): string => {
  if (vary === null) return name;
  let pattern = VARY_NAME_PATTERNS.get(name);
  if (pattern === undefined) {
    pattern = new RegExp(`(^|,)\\s*${escapeRegExp(name)}\\s*(,|$)`, 'i');
    VARY_NAME_PATTERNS.set(name, pattern);
  }
  return pattern.test(vary) ? vary : `${vary}, ${name}`;
};

/**
 * Merge the swap header + every `swapUnless` name into `Vary`, seeded
 * from BOTH the accumulated ctx headers and the reply's own `vary` (the
 * reply's headers are applied AFTER ctx's at finalize, so a handler-set
 * `vary` would otherwise clobber this stamp — the cache-poisoning
 * hazard it exists to prevent). Sets the merged value on ctx and
 * returns it for callers that must also carry it on reply headers.
 */
function stampVary<S extends RapidContextState>(
  ctx: HTTPContext<S>,
  appUi: ReturnType<typeof uiOf>,
  reply?: RapidContextResponse,
): string {
  // Seed from BOTH: what middleware stamped on ctx before the handler ran
  // (cors's `origin`) and what the reply itself declares. Taking one or
  // the other let a handler's own vary silently drop the other's names.
  let vary = ctx._outboundHeader('vary');
  const declared = replyHeader(reply?.headers, 'vary');
  if (declared !== undefined && declared !== null) {
    for (const name of declared.split(',')) {
      const trimmed = name.trim();
      if (trimmed !== '') vary = mergeVary(vary, trimmed);
    }
  }
  for (
    const name of [
      appUi?.swapHeader ?? 'rapid-swap',
      ...appUi?.swapUnless ?? [],
    ]
  ) {
    vary = mergeVary(vary, name);
  }
  ctx.setHeader('vary', vary!);
  return vary!;
}

/** The kinds a reply `notice` may name. */
const NOTICE_KINDS: ReadonlySet<string> = new Set([
  'success',
  'info',
  'warning',
  'error',
]);
/** The longest notice `text` (its `length`) a reply may carry. */
const NOTICE_MAX_LENGTH = 256;
/** Every UTF-16 unit a header value must not carry raw: DEL and above. */
const NOT_HEADER_SAFE = /[\u007f-\uffff]/g;

/**
 * A reply `notice`, checked and with its kind defaulted. Called only
 * where the notice is delivered — a swap's header, a page's view — so
 * every other face drops it unchecked.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID when `text` is not a
 *   string of 1 to 256 characters or `kind` is not one of the four.
 */
function noticeOf(notice: RapidNotice): Readonly<Required<RapidNotice>> {
  // Typed, but a JS handler's reply can send anything.
  const { text, kind = 'info' } = (notice ?? {}) as Record<string, unknown>;
  if (
    typeof text !== 'string' || text === '' || text.length > NOTICE_MAX_LENGTH
  ) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        `a reply notice's text must be a string of 1 to ${NOTICE_MAX_LENGTH} characters`,
    });
  }
  if (typeof kind !== 'string' || !NOTICE_KINDS.has(kind)) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        "a reply notice's kind must be 'success', 'info', 'warning' or 'error'",
    });
  }
  return Object.freeze({ text, kind: kind as Required<RapidNotice>['kind'] });
}

/**
 * The notice header's value — and the flash cookie's, before signing:
 * JSON with every unit from U+007F up escaped as `\uXXXX`, so it is
 * printable ASCII that `JSON.parse` reads back exactly. JSON already
 * escapes CR and LF, so the value can never split the header.
 */
const noticeHeaderValue = (notice: Readonly<Required<RapidNotice>>): string =>
  JSON.stringify({ text: notice.text, kind: notice.kind }).replace(
    NOT_HEADER_SAFE,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

/** How long a notice flash waits for the next page, in seconds. */
const NOTICE_FLASH_MAX_AGE = 60;
/** The verified notice flash per request; `null` when it failed verification. */
const FLASHES = new WeakMap<object, Readonly<Required<RapidNotice>> | null>();

/** The notice flash cookie's name (`ui.noticeCookie`). */
const flashCookie = <S extends RapidContextState>(ctx: HTTPContext<S>) =>
  uiOf(ctx)?.noticeCookie ?? 'rapid-notice';

/**
 * Carry a ui-surface reply's `notice` across its `redirect` in the
 * signed one-shot flash cookie the next page consumes. Called once the
 * reply is set, so a refused redirect target fails first; a reply
 * without both keys, or on the api surface, is left alone.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID when the notice is
 *   malformed; RAPID_CONFIG when the app has no `secret` to sign it.
 */
export function flashNotice<S extends RapidContextState>(
  reply: RapidContextResponse,
  ctx: HTTPContext<S>,
): void {
  if (
    reply.notice === undefined || reply.redirect === undefined ||
    ctx.surface !== 'ui'
  ) return;
  const notice = noticeOf(reply.notice);
  if (ctx.app.option('secret') === undefined) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'a reply notice beside a redirect travels in a signed cookie, which needs the application `secret` option (≥ 32 chars)',
      details: { key: 'secret' },
    });
  }
  ctx.setCookie(flashCookie(ctx), noticeHeaderValue(notice), {
    signed: true,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: NOTICE_FLASH_MAX_AGE,
  });
  // A per-user cookie must not come back out of a shared cache.
  if (ctx._outboundHeader('cache-control') === null) {
    ctx.setHeader('cache-control', 'private');
  }
}

/**
 * Verify the notice flash a ui-surface request carries — an async HMAC,
 * so it runs before the handler and the sync representer only reads the
 * result. `undefined` when there is nothing (left) to verify.
 */
export function verifyNoticeFlash<S extends RapidContextState>(
  ctx: HTTPContext<S>,
): Promise<void> | undefined {
  if (ctx.surface !== 'ui' || FLASHES.has(ctx)) return undefined;
  const name = flashCookie(ctx);
  const raw = ctx.cookies[name];
  const secret = ctx.app.option('secret');
  // Without a secret rapid signed nothing: the page clears it unread.
  if (raw === undefined || secret === undefined) return undefined;
  return verifySignedValue(raw, secret, name).then((value) => {
    let notice = null;
    try {
      if (value !== undefined) notice = noticeOf(JSON.parse(value));
    } catch { /* signed, but not a notice */ }
    FLASHES.set(ctx, notice);
  });
}

/**
 * A page consumes the request's notice flash: the cookie's clear is
 * queued and the verified notice returned — `null` for a forged or
 * garbled cookie, `undefined` when the request carries none.
 */
function takeNoticeFlash<S extends RapidContextState>(
  ctx: HTTPContext<S>,
): Readonly<Required<RapidNotice>> | null | undefined {
  const name = flashCookie(ctx);
  if (ctx.cookies[name] === undefined) return undefined;
  ctx.deleteCookie(name, { path: '/', secure: true });
  return FLASHES.get(ctx) ?? null;
}

/** A template/layout render result must be `Html` — reject loudly. */
function assertHtml(value: unknown, what: string): Html {
  if (!isHtml(value)) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        `${what} returned a non-Html value — build markup with html\`…\` or raw()`,
    });
  }
  return value;
}

/**
 * Run one template's render under the diagnostics wrapper: a throw
 * becomes `RAPID_TEMPLATE_RENDER` carrying the template's name
 * (`details`) and the underlying throw (`debug` — rendered in
 * DEVELOPMENT, always in the server log; PRODUCTION collapses), and a
 * non-`Html` return is rejected. The most common failure in this layer
 * is a data/template mismatch reading `undefined` fields — this is
 * where it surfaces legibly instead of as a bare 500.
 */
function renderChecked<D>(
  tpl: RapidTemplate<D>,
  data: D,
  view: RapidView,
  what: string,
): Html {
  let out: unknown;
  try {
    out = tpl.render(data, view);
  } catch (cause) {
    throw templateRenderError(what, cause, tpl.name);
  }
  return assertHtml(out, what);
}

/** The RAPID_TEMPLATE_RENDER build shared by every render-layer callback. */
function templateRenderError(
  what: string,
  cause: unknown,
  template?: string,
): RapidError {
  const err = cause instanceof Error ? cause : undefined;
  return new RapidError('RAPID_TEMPLATE_RENDER', {
    message: `${what} threw while rendering`,
    ...(template ? { details: { template } } : {}),
    // WHY it threw would otherwise be invisible at every layer: the
    // payload renders code/message/details/debug only, and the
    // transport log spreads context.debug — a cause chained but not
    // copied here reaches neither.
    debug: {
      cause: err?.message ?? String(cause),
      ...(err?.stack !== undefined ? { stack: err.stack } : {}),
    },
    cause: err,
  });
}

/**
 * Run a route's `title`/`meta`/`layoutData` CALLBACK under the same diagnostics as a
 * template render — these run in the render layer and a throw would
 * otherwise escape as a bare 500 without the template-layer label.
 */
function callChecked<T>(fn: () => T, what: string): T {
  try {
    return fn();
  } catch (cause) {
    throw templateRenderError(what, cause);
  }
}

/**
 * A route's `head`/`bodyEnd` for the core: a static value passed the
 * registration check, a function's result must be `Html` like any
 * render result.
 */
function slotOf(
  slot: RapidRouteTemplate['head'],
  data: unknown,
  view: RapidView,
  name: 'head' | 'bodyEnd',
): Html | undefined {
  if (typeof slot !== 'function') return slot;
  const what = `the route ${name} callback`;
  return assertHtml(callChecked(() => slot(data, view), what), what);
}

/**
 * Represent one handler reply for one request — SYNCHRONOUS, so the
 * zero-middleware sync fast path stays promise-free. Returns the reply
 * unchanged for the JSON outcome; otherwise replaces ONLY `content`
 * (rendered HTML) and sets `content-type` without clobbering handler
 * headers — `status`/`cookies`/`redirect` pass through untouched. Adds
 * the swap header (and every `swapUnless` name) to `Vary` on every
 * templated response so an intermediary cache never serves a fragment
 * to a navigation (or vice versa). On the `api` surface none of that
 * happens: the reply is JSON with no swap Vary, and a reply `redirect`
 * — a page-flow directive — is dropped in favour of the content. A
 * reply `notice` reaches only HTML: a fragment's notice header, a
 * page's `view.notice` (beside a `redirect`, {@link flashNotice} carries
 * it to the next page, which shows and clears it).
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID when an HTML
 *   representation is asked of a stream/`Uint8Array` content — a
 *   template consumes data, not bytes — or when an HTML reply's `notice`
 *   is malformed.
 */
export function represent<S extends RapidContextState>(
  returned: RapidContextResponse,
  template: RapidRouteTemplate,
  ctx: HTTPContext<S>,
): RapidContextResponse {
  // THE FIRST ROW: the api surface is JSON, always — no page, no
  // fragment, no swap Vary. A reply `redirect` (PRG on a no-JS form, a
  // swap's redirect header) means nothing to an API client: the content
  // is the body and the directive goes, taking a 3xx `status` with it
  // (`ctx.redirect()` embeds 302 + `location`). An UNTEMPLATED route has
  // no page flow, so its redirect stays a real 3xx on either surface.
  if (ctx.surface === 'api') {
    ctx.meter?.representation('json');
    if (returned.redirect === undefined) return returned;
    const { redirect: _redirect, status, ...rest } = returned;
    const headers = new Headers(
      rest.headers instanceof Headers
        ? rest.headers
        : (rest.headers as Record<string, string> | undefined),
    );
    headers.delete('location');
    return {
      ...rest,
      status: status !== undefined && (status < 300 || status >= 400)
        ? status
        : 200,
      headers,
    };
  }

  const appUi = uiOf(ctx);
  let vary = stampVary(ctx, appUi, returned);

  const swap = isSwap(ctx, appUi);
  if (returned.redirect !== undefined) {
    // A redirect has no body to template. A navigation keeps the
    // ordinary 301/302; a swap gets `200` + the redirect header instead
    // — fetch() follows 3xx transparently and would hand the runtime the
    // TARGET's body, the wrong thing to swap (D8). The bundled runtime
    // follows it same-origin only; htmx honours its own `HX-Redirect`
    // natively when `redirectHeader` names it.
    if (!swap) {
      // The navigation path needs the swap Vary too: the same URL answers
      // a 302 here and a 200 + redirect header on a swap, so a cache keyed
      // without the swap header would cross-serve the two.
      const vary = stampVary(ctx, appUi, returned);
      const headers = new Headers(
        returned.headers instanceof Headers
          ? returned.headers
          : (returned.headers as Record<string, string> | undefined),
      );
      headers.set('vary', vary);
      return { ...returned, headers };
    }
    const { redirect: _redirect, status: _status, ...rest } = returned;
    const url = typeof returned.redirect === 'string'
      ? returned.redirect
      : returned.redirect.url;
    // The navigation path asserts this in the `ctx.response` setter; a
    // swap never reaches it, and a BYO client (htmx's HX-Redirect)
    // follows the header verbatim — so the guard lives here too.
    assertRedirectTarget(url);
    ctx.meter?.representation('redirect');
    ctx.setHeader(appUi?.redirectHeader ?? 'rapid-redirect', url);
    // Same personal-cache rule as a rendered reply: a per-user redirect
    // target on an identity-bearing page must not come out of a shared
    // cache for the next user.
    if (
      ctx.cookies[appUi?.csrfCookie ?? 'csrf'] !== undefined ||
      appUi?.view !== undefined
    ) {
      vary = mergeVary(vary, 'Cookie');
      if (ctx._outboundHeader('cache-control') === null) {
        ctx.setHeader('cache-control', 'private');
      }
    }
    // `ctx.redirect()` embeds `headers.location` too — a 200 swap reply
    // must not leak it beside the redirect header.
    const headers = new Headers(
      rest.headers instanceof Headers
        ? rest.headers
        : (rest.headers as Record<string, string> | undefined),
    );
    headers.delete('location');
    headers.set('vary', vary);
    return { ...rest, status: 200, content: '', headers };
  }
  if (!swap && (template.prefer ?? appUi?.prefer ?? 'json') === 'json') {
    ctx.meter?.representation('json');
    // The reply goes out as-is — but when it carries its OWN headers
    // with a `vary`, hand back a copy carrying the merged value (reply
    // headers overwrite ctx's at finalize).
    if (replyHeader(returned.headers, 'vary') === null) return returned;
    const headers = new Headers(
      returned.headers instanceof Headers
        ? returned.headers
        : (returned.headers as Record<string, string>),
    );
    headers.set('vary', vary);
    return { ...returned, headers };
  }
  if (
    returned.content instanceof Uint8Array || isStreamBody(returned.content)
  ) {
    if (isStreamBody(returned.content)) {
      // Release the source (a file stream's fd, a generator's finally)
      // — the representation error must not leak it.
      // An errored or locked stream REJECTS cancel(); unobserved that
      // is an unhandled rejection, a process crash on Deno/Node instead
      // of the 500 below. Same guard the base context already has.
      toReadableStream(returned.content).cancel().catch(() => {});
    }
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        'a templated route returned bytes/stream content — a template consumes data',
    });
  }

  const notice = returned.notice === undefined
    ? undefined
    : noticeOf(returned.notice);
  // A page consumes the flash a redirect left — cleared even when the
  // reply's own notice wins; a fragment leaves it for the next page.
  const flash = swap ? undefined : takeNoticeFlash(ctx);
  // A fragment's notice rides its header, never the view — a template
  // showing it too would toast twice.
  const view = buildView(
    ctx,
    returned.paging,
    swap ? undefined : notice ?? flash ?? undefined,
  );
  ctx.meter?.representation(swap ? 'fragment' : 'page');
  // An identity-bearing view — a csrf token, the app's `view` projection
  // (which typically reads ctx.auth), or a notice answering this user's
  // action — makes the rendered HTML per-user: a shared cache must never
  // hand one user's page (and token) to another. So does a flash clear.
  const personal = view.csrfToken !== undefined ||
    appUi?.view !== undefined || view.notice !== undefined ||
    flash !== undefined;
  let markup = renderChecked(
    template.render,
    returned.content,
    view,
    `template '${template.render.name || 'for this route'}'`,
  );
  const titleOf = template.title;
  const title = typeof titleOf === 'function'
    ? callChecked(() => titleOf(returned.content), 'the route title callback')
    : titleOf;
  if (!swap) {
    // THE TWO WRAPPER TIERS (pages only — a swap is always the bare
    // fragment). Page layout: route → group → app default, `false`
    // opting out; its output nests inside the CORE (the document tier,
    // app-level, never overridden below) when one is configured. `title`
    // is handed to BOTH tiers; `meta`, `head` and `bodyEnd` reach only the
    // core, `layoutData` only the layout (as `page`).
    const layout = template.layout === false
      ? undefined
      : template.layout ?? appUi?.layout;
    if (layout !== undefined) {
      const pageOf = template.layoutData;
      const page = typeof pageOf === 'function'
        ? callChecked(
          () => pageOf(returned.content),
          'the route layoutData callback',
        )
        : pageOf;
      markup = renderChecked(
        layout,
        {
          body: markup,
          ...(title !== undefined ? { title } : {}),
          ...(page !== undefined ? { page } : {}),
        },
        view,
        `layout '${layout.name || 'for this route'}'`,
      );
    }
    const core = appUi?.core;
    if (core !== undefined) {
      const metaOf = template.meta;
      const meta = typeof metaOf === 'function'
        ? callChecked(() => metaOf(returned.content), 'the route meta callback')
        : metaOf;
      const head = slotOf(template.head, returned.content, view, 'head');
      const bodyEnd = slotOf(
        template.bodyEnd,
        returned.content,
        view,
        'bodyEnd',
      );
      markup = renderChecked(
        core,
        {
          body: markup,
          ...(title !== undefined ? { title } : {}),
          ...(meta !== undefined ? { meta } : {}),
          ...(head !== undefined ? { head } : {}),
          ...(bodyEnd !== undefined ? { bodyEnd } : {}),
        },
        view,
        `core '${core.name || ''}'`,
      );
    }
  } else if (title !== undefined) {
    // Swap replies carry the page title as a header so the history
    // module can sync document.title on pushed navigations — the swap
    // itself skips the core, which is where <title> lives.
    ctx.setHeader('rapid-title', encodeURIComponent(title));
  }
  const headers = new Headers(
    returned.headers instanceof Headers
      ? returned.headers
      : (returned.headers as Record<string, string> | undefined),
  );
  if (!headers.has('content-type')) {
    headers.set('content-type', 'text/html; charset=UTF-8');
  }
  if (swap && notice !== undefined) {
    headers.set(
      appUi?.noticeHeader ?? 'rapid-notice',
      noticeHeaderValue(notice),
    );
  }
  let finalVary = vary;
  if (personal) {
    finalVary = mergeVary(vary, 'Cookie');
    ctx.setHeader('vary', finalVary);
    // `private` (not no-store): the user's own browser may cache; shared
    // caches must not. A handler's explicit cache policy wins.
    if (
      !headers.has('cache-control') &&
      ctx._outboundHeader('cache-control') === null
    ) {
      headers.set('cache-control', 'private');
    }
  }
  headers.set('vary', finalVary);
  return { ...returned, content: render(markup), headers };
}

/**
 * Render one reply through a route template as a BARE fragment — a
 * composed page's part. No layout, no core, no headers: the caller
 * places the markup. Same diagnostics as a page render.
 */
export function renderFragment<S extends RapidContextState>(
  template: RapidRouteTemplate,
  content: unknown,
  ctx: HTTPContext<S>,
  paging?: RapidContextResponse['paging'],
): Html {
  return renderChecked(
    template.render,
    content,
    buildView(ctx, paging),
    `template '${template.render.name || 'for this part'}'`,
  );
}

/**
 * The error fragment for one status and its envelope payload — the same
 * closed `errorTemplates` resolution as {@link representError}, fragment
 * only (no core). A composed part that was denied or failed renders
 * through here, so a 403 tile looks like every other 403 the app shows;
 * its payload carries `part` (the slot name) so a template can render a
 * compact notice instead of a page.
 */
export function renderErrorFragment<S extends RapidContextState>(
  status: number,
  payload: Record<string, unknown>,
  ctx: HTTPContext<S>,
  mode: 'DEVELOPMENT' | 'PRODUCTION',
): Html {
  const templates = uiOf(ctx)?.errorTemplates;
  const errorTemplate = templates?.[status] ??
    templates?.[status >= 500 ? '5xx' : '4xx'] ??
    templates?.default ?? DefaultErrorPage;
  return renderChecked(
    errorTemplate,
    { ...payload, status, mode },
    buildView(ctx),
    `errorTemplate '${errorTemplate.name || ''}'`,
  );
}

/** Whether the client names `text/html` over JSON, as a browser opening an address does. */
const prefersHtml = <S extends RapidContextState>(
  ctx: HTTPContext<S>,
): boolean =>
  negotiate(
    ctx.headers.get('accept'),
    ['application/json', 'text/html'],
  ) === 'text/html';

/**
 * Whether an error on this request is HTML: the `fragment` for a swap, the
 * `page` for a matched route / app `prefer` of `'html'`, or — on an UNMATCHED
 * request with `errorTemplates` configured — for an `Accept` that explicitly
 * prefers `text/html` (the one place Accept is consulted, so a browser
 * hitting an unknown URL gets the 404 page while API clients keep the
 * envelope; Accept joins `Vary` when read; matched routes, templated or not,
 * keep their declared shape). `undefined` for the JSON envelope. Stamps the
 * `Vary` the choice depends on, in either case.
 */
function errorFace<S extends RapidContextState>(
  ctx: HTTPContext<S>,
): { face: 'page' | 'fragment'; vary: string } | undefined {
  const appUi = uiOf(ctx);
  // The api surface never renders — and never varies on the swap header.
  if (appUi === undefined || ctx.surface === 'api') return undefined;
  const route = ctx.routeTemplate;
  // A matched route WITHOUT a template is never a page: its errors are
  // the JSON envelope whatever the app-level `prefer` says (a JSON route
  // inside a pages-first app must not answer 404s in HTML). `prefer`
  // resolves route → app only for templated routes, and app-level alone
  // for the unmatched case below.
  let prefer: 'json' | 'html' = appUi.prefer ?? 'json';
  if (route !== undefined) prefer = route.prefer ?? prefer;
  else if (ctx.matched) prefer = 'json';
  // An UNMATCHED request (the commonest error: a browser navigating to
  // an unknown URL) has no route `prefer` to consult — when the app
  // configured `errorTemplates`, the client's Accept decides instead
  // (the one place Accept is read: an explicit `text/html` earns the
  // error page, `*/*`/JSON clients keep the envelope). MATCHED routes —
  // templated or not — keep their declared representation: a JSON API
  // route's errors stay JSON no matter what a browser's Accept says.
  const negotiated = !ctx.matched && appUi.errorTemplates !== undefined;
  // Same cache rule as the success path: with HTML errors in play this
  // URL's error serves TWO representations, so the stamp lands BEFORE
  // the JSON bail — errors (a heuristically-cacheable 404 included)
  // must say so in both shapes, or a shared cache would hand a stored
  // JSON 404 to a swap. The ctx header survives into the JSON envelope
  // at finalize. When Accept was consulted it joins Vary for the same
  // reason.
  let vary = stampVary(ctx, appUi);
  if (negotiated) {
    vary = mergeVary(vary, 'Accept');
    ctx.setHeader('vary', vary);
  }
  if (isSwap(ctx, appUi)) return { face: 'fragment', vary };
  // When Accept is consulted it decides in BOTH directions: a JSON
  // client of a pages-first app keeps the envelope for an unknown URL
  // (the standard negotiation every framework does for its 404 page).
  const html = negotiated ? prefersHtml(ctx) : prefer === 'html';
  return html ? { face: 'page', vary } : undefined;
}

/**
 * The cache headers of an HTML error, or of the redirect in its place: the
 * same personal-view rule as the success path (see `represent()`).
 */
function errorCacheHeaders<S extends RapidContextState>(
  ctx: HTTPContext<S>,
  vary: string,
): Record<string, string> {
  if (csrfTokenOf(ctx) === undefined && uiOf(ctx)?.view === undefined) {
    return { vary };
  }
  const merged = mergeVary(vary, 'Cookie');
  ctx.setHeader('vary', merged);
  return {
    vary: merged,
    // `private` only when nothing stricter was already set — these reply
    // headers overwrite ctx's at finalize, and downgrading an explicit
    // `no-store` would let a browser disk-cache an authenticated error page.
    ...(ctx._outboundHeader('cache-control') === null
      ? { 'cache-control': 'private' }
      : {}),
  };
}

/**
 * The reply for an error that carries a `redirect`: a GET or HEAD goes to
 * `url` where {@link representError} would answer with a page, and where a
 * browser opens an address that has none, such as a download. Under the page's
 * own cache headers. `undefined` where the error keeps its envelope or
 * fragment, a protocol's own error message (`_errorBody`) included.
 */
export function redirectError<S extends RapidContextState>(
  url: string,
  ctx: HTTPContext<S>,
): RapidContextResponse | undefined {
  if (
    (ctx.method !== 'GET' && ctx.method !== 'HEAD') ||
    ctx.surface === 'api' || ctx._errorBody !== undefined
  ) return undefined;
  const html = errorFace(ctx);
  if (html?.face === 'fragment') return undefined;
  let vary = html?.vary;
  if (vary === undefined) {
    // Only a browser opening an address names text/html: a script sends `*/*`,
    // an <img> `image/*`. Stamped either way, since the answer depends on it.
    vary = mergeVary(ctx._outboundHeader('vary'), 'Accept');
    ctx.setHeader('vary', vary);
    if (!prefersHtml(ctx)) return undefined;
  }
  return { ...ctx.redirect(url), headers: errorCacheHeaders(ctx, vary) };
}

/**
 * The HTML error representation (D9) — called from the post-onion
 * disclosure path, AFTER `app.onError` declined to override. Returns
 * `undefined` (JSON envelope as always) unless the representation
 * resolves to HTML (see {@link errorFace}).
 * The page template resolves through the CLOSED
 * `errorTemplates` registry (exact status → '4xx'/'5xx' → 'default' →
 * the built-in `DefaultErrorPage`); a swap renders the bare fragment, a
 * page wraps in the CORE only (page layout skipped). Either carries
 * `rapid-error: 1`, which keeps the runtime from swapping it even under a
 * matching `data-swap-status`. The disclosure
 * rules are the caller's: `payload` is exactly what the JSON envelope
 * would have carried (PRODUCTION-collapsed, `requestId` included), with
 * `status` and `mode` joined for template branching.
 */
export function representError<S extends RapidContextState>(
  status: number,
  payload: Record<string, unknown>,
  ctx: HTTPContext<S>,
  mode: 'DEVELOPMENT' | 'PRODUCTION' = 'PRODUCTION',
): RapidContextResponse | undefined {
  const html = errorFace(ctx);
  if (html === undefined) return undefined;
  const appUi = uiOf(ctx)!;
  // The CLOSED registry, fixed resolution: exact status → class
  // ('4xx'/'5xx') → 'default' → the built-in DefaultErrorPage — so a
  // UI-configured app never shows a browser a raw JSON envelope.
  const templates = appUi.errorTemplates;
  const errorTemplate = templates?.[status] ??
    templates?.[status >= 500 ? '5xx' : '4xx'] ??
    templates?.default ?? DefaultErrorPage;
  const view = buildView(ctx);
  const cacheHeaders = errorCacheHeaders(ctx, html.vary);
  // The payload is the already-mode-collapsed disclosure — nothing
  // extra can leak; `status`/`mode` join it so one template can branch
  // without inferring from field absence.
  const data = { ...payload, status, mode };
  let markup = renderChecked(
    errorTemplate,
    data,
    view,
    `errorTemplate '${errorTemplate.name || ''}'`,
  );
  // Error pages wrap in the CORE only — the page layout is skipped
  // (a page layout may depend on
  // the very data that failed). The core's title: "{status} {message}".
  if (html.face === 'page' && appUi.core !== undefined) {
    const message = typeof payload.message === 'string' ? payload.message : '';
    markup = renderChecked(
      appUi.core,
      { body: markup, title: `${status} ${message}`.trim() },
      view,
      `core '${appUi.core.name || ''}'`,
    );
  }
  return {
    status: status as RapidContextResponse['status'],
    content: render(markup),
    headers: {
      'content-type': 'text/html; charset=UTF-8',
      // Marks an error page, so the runtime never swaps it over a form
      // even when the form lists this status in `data-swap-status`.
      'rapid-error': '1',
      ...cacheHeaders,
    },
  };
}
