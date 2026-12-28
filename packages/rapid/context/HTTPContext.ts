/**
 * @fileoverview `HTTPContext` — the HTTP transport's per-request context.
 * Wraps the inbound Fetch `Request`, exposes headers/method/url and the
 * lazily-parsed query, cookies, and body, resolves the client address,
 * and interprets the full `status`/`headers` response — materializing a
 * Fetch `Response` at {@link HTTPContext.respond}. Also carries the
 * file-serving, redirect, and cookie helpers.
 *
 * @module
 */

import {
  deleteFile,
  FileNotFound,
  readFileStream,
  stat,
} from '@tundralibs/compat/file';
import type { HTTPMethod, StatusCode } from '@tundralibs/compat/http';
import { contentTypeFor } from '@tundralibs/compat/http';
import type { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import { assertRedirectTarget } from '../utils/redirectTarget.ts';
import { assertHeader } from '../utils/assertHeader.ts';
import {
  assertCookieAttributes,
  bodyCapFor,
  type CookieOptions,
  isSwap,
  negotiate,
  pagingFromHeaders,
  pagingFromQuery,
  parseBody,
  parseBodyBytes,
  parseCookies,
  parsePaging,
  parseQueryFilters,
  readCapped,
  resolveClientAddress,
  type ResolvedClientAddress,
  serializeCookie,
  serializeResponse,
  signValue,
  type SseEvent,
  sseStream,
  verifySignedValue,
} from '../utils/mod.ts';
import type {
  RapidApplicationServerOptions,
  RapidContextArgs,
  RapidContextPaging,
  RapidContextQuery,
  RapidContextResponse,
  RapidContextState,
  RapidContextSurface,
  RapidHTTPRequestBody,
  RapidRouteTemplate,
} from '../types/mod.ts';
import { Context, CTX_READ } from './Context.ts';

/** Shared empty params map (already frozen — no per-request allocation). */
const EMPTY_HTTP_PARAMS: Readonly<Record<string, string>> = Object.freeze({});

/** Construction data for an {@link HTTPContext}. */
export type HTTPContextInit = {
  /** The inbound Fetch-standard request. */
  request: Request;
  /** Transport-reported peer address ('' when unavailable/unix). */
  remoteAddress: string;
  /** Pre-normalized uppercase HTTP method, when already computed by the transport. */
  method?: HTTPMethod;
  /** The surface the transport resolved (see {@link HTTPContext.surface}). */
  surface?: RapidContextSurface;
  /** The stripped api prefix, `''` when none (see {@link HTTPContext.basePath}). */
  basePath?: string;
  /** The routed pathname (see {@link HTTPContext.path}). */
  path?: string;
  /** Route params from the matched pattern; empty until matched. */
  params?: Readonly<Record<string, string>>;
  /**
   * Invocation identity — the transport passes the MATCHED route
   * pattern (`GET /users/:id:`); defaults to method + raw pathname.
   */
  action?: string;
  /** Whether a route matched (see {@link HTTPContext.matched}). */
  matched?: boolean;
  /**
   * Correlation id — the transport sources the inbound candidate and
   * validates it through `app.newRequestId()`. Minted when absent.
   */
  requestId?: string;
  /** The matched route's template config (see {@link HTTPContext.routeTemplate}). */
  template?: RapidRouteTemplate;
};

/**
 * The HTTP `args` view. `params` is known immediately from the route match;
 * `query` and `paging` PARSE LAZILY, each on first read, once — so a handler
 * that touches only `params` (already resolved by the router) pays for neither.
 *
 * The getters live on the PROTOTYPE (defined once), so building this per request
 * is a single cheap allocation — not a per-request object literal with inline
 * accessor properties plus `Object.freeze`, which profiled at ~2.5µs/request on
 * Node just to read an already-resolved param. Immutability is preserved without
 * freezing the wrapper: `params` is frozen, `query`/`paging` return their own
 * frozen collections, and the public members are getters with no setter (the
 * only writable state is the private lazy caches).
 */
class HTTPArgs {
  /** Route params — frozen so the advertised `Readonly` holds at runtime. */
  public readonly params: Readonly<Record<string, string>>;
  private readonly __request: Request;
  private readonly __ctx: {
    readonly app: {
      option(name: 'server'): RapidApplicationServerOptions | undefined;
    };
    _noteRead(channel: number): void;
  };
  private __query: RapidContextQuery | undefined;
  private __paging: RapidContextPaging | undefined;
  private __searchParams: URLSearchParams | undefined;

  constructor(
    params: Readonly<Record<string, string>>,
    request: Request,
    ctx: {
      readonly app: {
        option(name: 'server'): RapidApplicationServerOptions | undefined;
      };
      _noteRead(channel: number): void;
    },
  ) {
    this.params = Object.isFrozen(params) ? params : Object.freeze(params);
    this.__request = request;
    this.__ctx = ctx;
  }

  /** URL search params — parsed once, shared by `query` and `paging`. */
  private __sp(): URLSearchParams {
    return this.__searchParams ??= new URL(this.__request.url).searchParams;
  }

  get query(): RapidContextQuery {
    this.__ctx._noteRead(CTX_READ.QUERY);
    if (this.__query === undefined) {
      const server = this.__ctx.app.option('server')!;
      const parsed = parseQueryFilters(this.__sp(), server.query);
      this.__query = Object.freeze({
        filters: Object.freeze(parsed.filters),
        sorting: Object.freeze(parsed.sorting),
      });
    }
    return this.__query;
  }

  get paging(): RapidContextPaging {
    this.__ctx._noteRead(CTX_READ.PAGING);
    if (this.__paging === undefined) {
      const paging = this.__ctx.app.option('server')!.paging ?? {};
      this.__paging = Object.freeze(parsePaging(
        paging,
        pagingFromHeaders(this.__request.headers, paging),
        pagingFromQuery(this.__sp()),
      ));
    }
    return this.__paging;
  }

  /**
   * `query`/`paging` are prototype getters (not own enumerable props), so
   * `JSON.stringify(ctx.args)` would otherwise drop them. Serializing materializes
   * both — the same effect the original own-getter object literal had.
   */
  toJSON(): RapidContextArgs {
    return { params: this.params, query: this.query, paging: this.paging };
  }
}

/** Whether a reply's `headers` (object or `Headers`) names `name`, case-insensitively. */
const hasHeader = (
  headers: RapidContextResponse['headers'],
  name: string,
): boolean =>
  headers === undefined
    ? false
    : headers instanceof Headers
    ? headers.has(name)
    : Object.keys(headers).some((k) => k.toLowerCase() === name);

/**
 * Everything a reply cookie can get wrong, checked where it is WRITTEN:
 * the serializer's name/value legality (a `TypeError` there becomes the
 * call-site code) plus the path/domain attribute grammar.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID naming the cookie.
 */
const assertReplyCookie = (
  name: string,
  value: string,
  options: CookieOptions,
): void => {
  assertCookieAttributes(name, options);
  try {
    serializeCookie(name, value, options);
  } catch (error) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message: `cookie '${name}': ${
        error instanceof Error ? error.message : String(error)
      }`,
      details: { cookie: name },
      cause: error instanceof Error ? error : undefined,
    });
  }
};

/** Headers that say how long, and for whom, a reply may be cached. */
const CACHE_HEADERS: ReadonlySet<string> = new Set([
  'cache-control',
  'cdn-cache-control',
  'cloudflare-cdn-cache-control',
  'expires',
  'surrogate-control',
]);

/**
 * The HTTP transport context — one per request. Adopts the inbound
 * request's correlation header, parses body/query/cookies/client-address
 * lazily (most requests touch few of them), and interprets the full
 * `status`/`headers` response, emitting a Fetch `Response` at
 * {@link respond}.
 */
export class HTTPContext<S extends RapidContextState = RapidContextState>
  extends Context<S, Response> {
  /** The transport discriminator — always `'HTTP'`. */
  public readonly type = 'HTTP';
  /** The inbound request, unrecorded — what the context itself reads. */
  private readonly __req: Request;
  /** Header and cookie names read while a cached handler runs (see {@link _resetReads}). */
  private __named?: { headers: Set<string>; cookies: Set<string> };
  /** Transport-reported peer address, unresolved — see {@link remoteAddress}. */
  private readonly __rawRemoteAddress: string;
  /**
   * Lazy cache for {@link remoteAddress}/{@link remoteAddrList} — the
   * resolution (regex + a CIDR scan) runs on FIRST access of either,
   * not unconditionally for every request, since most handlers never
   * read the client address at all.
   */
  private __resolvedAddress: ResolvedClientAddress | undefined = undefined;
  /** Route params from the matched pattern (`/users/:id:` → `{ id }`). */
  public readonly params: Readonly<Record<string, string>>;
  /**
   * The matched route's normalized template config, when it declared
   * one — read by the representer and the HTML error path; informative
   * for middleware.
   */
  public readonly routeTemplate?: RapidRouteTemplate;
  /**
   * Whether a registered route matched this request. When `false`,
   * {@link Context.action} is the RAW pathname — attacker-controlled
   * input; middleware feeding action into metrics/log labels should
   * check this first (cardinality + injection).
   */
  public readonly matched: boolean;
  /**
   * Which face of the app this request addresses — resolved by the
   * transport before routing from `server.api` (`hosts` / `prefix`) and
   * `ui.enabled`. On `'api'` every templated route answers JSON (a reply
   * `redirect` is dropped there) and static files, the UI runtime routes
   * and `uiOnly` routes do not exist; on `'ui'` everything behaves as
   * documented for the UI layer. Branch on it only where an UNTEMPLATED
   * dual route must differ (`ctx.surface === 'api' ? { status: 201,
   * content } : { redirect: '/done' }`).
   */
  public readonly surface: RapidContextSurface;
  /**
   * The api prefix this request arrived under and had stripped before
   * routing (`'/api'`), or `''`. Prepend it (via {@link href}) to a
   * path-absolute URL you generate that should stay on this surface.
   */
  public readonly basePath: string;
  /**
   * The pathname the ROUTER saw: trailing slash normalised, the api
   * prefix and a path-mode version segment stripped. Middleware
   * comparing paths must read this, not `new URL(ctx.url).pathname`,
   * or the two views of one request disagree.
   */
  public readonly path: string;
  /**
   * The parse, cached AS A PROMISE on first {@link payload} access — so
   * concurrent first readers share ONE stream read (the body stream is
   * single-shot), and a parse FAILURE replays to every awaiter instead
   * of a second read of a consumed stream.
   */
  private __payloadPromise: Promise<RapidHTTPRequestBody> | undefined =
    undefined;
  /** The raw read, cached as a promise — see {@link rawPayload}. */
  private __rawPromise: Promise<Uint8Array | null> | undefined = undefined;
  /** Lazy args cache — see the base {@link Context.args} contract. */
  private __args: Readonly<RapidContextArgs> | undefined = undefined;
  /** Lazy parsed inbound cookies — see {@link cookies}. */
  private __cookies: Record<string, string> | undefined = undefined;
  /** Reply `cookies` awaiting the async apply — see {@link _applyReplyCookies}. */
  /** Cache headers a reply set, dropped with it. */
  private __replyCacheHeaders?: string[];
  private __replyCookies: RapidContextResponse['cookies'] | undefined =
    undefined;
  /** Pre-normalized uppercase HTTP method. */
  private readonly __method: HTTPMethod;
  /** Temp paths of files written by the body parse — allocated lazily, removed by {@link cleanup}. */
  private __fileUploads?: string[];
  /** Temp paths of uploaded files (lazy backing array for subclasses). */
  protected get _fileUploads(): string[] {
    return this.__fileUploads ??= [];
  }
  /** Fast single-value outbound header map (lowercased keys); promoted to `Headers` on demand. */
  private __rawHeaders?: Record<string, string>;
  /** Full `Headers` backing store, promoted lazily on `appendHeader`, `set-cookie`, or `_headers` access. */
  private __headersObj?: Headers;
  /** Outbound headers accumulated by `setHeader`/`appendHeader`/`deleteHeader`. */
  protected get _headers(): Headers {
    return this.__promoteHeaders();
  }

  /** Promote any fast-path raw headers into a full `Headers` instance. */
  private __promoteHeaders(): Headers {
    if (this.__headersObj === undefined) {
      this.__headersObj = this.__rawHeaders === undefined
        ? new Headers()
        : new Headers(this.__rawHeaders);
      this.__rawHeaders = undefined;
    }
    return this.__headersObj;
  }

  /** Set a single outbound header without the `respond()` freeze check (caller checks). */
  private __putHeader(name: string, value: string): void {
    assertHeader(name, value);
    if (this.__headersObj !== undefined) {
      this.__headersObj.set(name, value);
      return;
    }
    const key = name.toLowerCase();
    if (key === 'set-cookie' || key === '__proto__') {
      this.__promoteHeaders().set(name, value);
      return;
    }
    (this.__rawHeaders ??= {})[key] = value;
  }

  /** Remember that a reply set this header, if it says how to cache it. */
  private __noteCacheHeader(name: string): void {
    const key = name.toLowerCase();
    if (CACHE_HEADERS.has(key)) (this.__replyCacheHeaders ??= []).push(key);
  }

  /** Drop the cache headers a reply set, when that reply is replaced. @internal */
  public _dropReplyCacheHeaders(): void {
    for (const name of this.__replyCacheHeaders ?? []) this.deleteHeader(name);
  }

  /** Delete an outbound header without the `respond()` freeze check (caller checks). */
  private __delHeader(name: string): void {
    if (this.__headersObj !== undefined) {
      this.__headersObj.delete(name);
    } else if (this.__rawHeaders !== undefined) {
      delete this.__rawHeaders[name.toLowerCase()];
    }
  }

  /**
   * The inbound Fetch-standard request. In a cached route, reading its
   * `url` or `headers` counts as reading the query or those headers.
   */
  get request(): Request {
    const named = this.__named;
    if (named === undefined) return this.__req;
    return new Proxy(this.__req, {
      get: (target, key) => {
        if (key === 'headers') return this.headers;
        if (key === 'url') this._reads |= CTX_READ.QUERY;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  /** The inbound request headers. */
  get headers(): Headers {
    this._reads |= CTX_READ.HEADERS;
    const named = this.__named;
    if (named === undefined) return this.__req.headers;
    // `get` / `has` name what they read; anything else reads them all.
    return new Proxy(this.__req.headers, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          named.headers.add(
            key === 'get' || key === 'has'
              ? String(args[0]).toLowerCase()
              : '*',
          );
          return value.apply(target, args);
        };
      },
    });
  }

  /** Also start naming the headers and cookies read. @internal */
  public override _resetReads(): void {
    super._resetReads();
    this.__named = { headers: new Set(), cookies: new Set() };
  }

  /** The header and cookie names read since {@link _resetReads} (`*` = all of them); stops naming. @internal */
  public _takeNamedReads(): { headers: string[]; cookies: string[] } {
    const named = this.__named;
    this.__named = undefined;
    return {
      headers: [...named?.headers ?? []],
      cookies: [...named?.cookies ?? []],
    };
  }

  /** Note a read of one inbound cookie — a session load is one. @internal */
  public _noteCookieRead(name: string): void {
    this._reads |= CTX_READ.COOKIES;
    this.__named?.cookies.add(name);
  }

  /** Note a channel read (used by `HTTPArgs` without a closure). @internal */
  public _noteRead(channel: number): void {
    this._reads |= channel;
  }

  /**
   * One outbound header as set so far, read off the live headers — the
   * framework's own read, where {@link responseHeaders} would copy every
   * header to answer for one. @internal
   */
  public _outboundHeader(name: string): string | null {
    if (this.__headersObj !== undefined) return this.__headersObj.get(name);
    const raw = this.__rawHeaders;
    if (raw === undefined) return null;
    const key = name.toLowerCase();
    return Object.hasOwn(raw, key) ? raw[key]! : null;
  }

  /** The outbound headers set so far, as pairs. @internal */
  public _outboundHeaders(): [string, string][] {
    if (this.__headersObj !== undefined) return [...this.__headersObj];
    return this.__rawHeaders === undefined
      ? []
      : Object.entries(this.__rawHeaders);
  }

  /** Every cookie set so far: the queued ones, and `set-cookie` headers as text. @internal */
  public _outboundCookies(): unknown[] {
    return [
      ...(this.__replyCookies ?? []),
      ...(this.__headersObj?.getSetCookie() ?? []),
    ];
  }

  /**
   * Whether THIS request asked for the fragment representation — the
   * exact decision the UI representer uses (`app.ui()`'s `swapHeader`
   * present and no `swapUnless` name is), so handlers varying side
   * effects by representation never re-derive it against the wrong
   * header names. Meaningful on any route; `false` for plain requests.
   */
  public get isSwap(): boolean {
    // The api surface never swaps — handlers branching side effects on
    // the representation must see the representer's truth.
    return this.surface === 'ui' && isSwap(this);
  }

  /**
   * `path` made surface-relative: a path-absolute target (`/users/1`)
   * gets {@link basePath} prepended so it stays on the api prefix this
   * request came in on; anything else (`https://…`, `//…`, relative)
   * is returned unchanged. Rapid never applies this for you — a
   * redirect or link crosses to the other surface unless you say
   * otherwise (see the "Surfaces" section of the UI guide).
   */
  public href(path: string): string {
    return this.basePath !== '' && path.startsWith('/') &&
        !path.startsWith('//')
      ? this.basePath + path
      : path;
  }

  /**
   * Content negotiation: given the media types this handler can produce, return
   * the client's best match for the `Accept` header (by q-value; the
   * most-specific `Accept` entry decides an offer's quality; ties resolve to
   * the earliest offered = server preference), or `undefined` when the client
   * accepts none. No `Accept` header → the first offered. Offers must be full
   * `type/subtype` media types.
   *
   * @example
   * ```ts ignore
   * const type = ctx.accepts('application/json', 'text/html');
   * return type === 'text/html'
   *   ? { content: render(), headers: { 'content-type': 'text/html' } }
   *   : { content: data };
   * ```
   */
  accepts(...offered: string[]): string | undefined {
    return negotiate(this.headers.get('accept'), offered);
  }

  /** The request method, uppercased and narrowed to the compat {@link HTTPMethod} union. */
  get method(): HTTPMethod {
    return this.__method;
  }

  /** The full request URL. */
  get url(): string {
    this._reads |= CTX_READ.QUERY;
    return this.__req.url;
  }

  /** Wrap the inbound request; default {@link Context.action} to method + pathname when unmatched. */
  constructor(app: Application<S>, init: HTTPContextInit) {
    const { request, remoteAddress } = init;
    const method = init.method ??
      (request.method.trim().toUpperCase() as HTTPMethod);
    const path = init.path ?? new URL(request.url).pathname;
    super(app, {
      action: init.action ?? `${method} ${path}`,
      requestId: init.requestId,
    });
    this.__req = request;
    this.__method = method;
    this.params = init.params ?? EMPTY_HTTP_PARAMS;
    this.routeTemplate = init.template;
    this.matched = init.matched ?? false;
    this.surface = init.surface ?? 'ui';
    this.basePath = init.basePath ?? '';
    this.path = path;
    this.__rawRemoteAddress = remoteAddress;
  }

  /**
   * Shapes the body of an error answered on this request, given its status and
   * the disclosed envelope. Set where a protocol names its own error message:
   * the reply is then never an error page. @internal
   */
  public _errorBody?: (
    status: number,
    payload: Record<string, unknown>,
  ) => Record<string, unknown>;

  /**
   * This request as a composed page's part sees it: the part's own params,
   * path and template, the page's query, headers, cookies and identity. What
   * the part sets on its reply stays off the page's. @internal
   */
  public _part(init: {
    action: string;
    path: string;
    params: Readonly<Record<string, string>>;
    template: RapidRouteTemplate | undefined;
  }): HTTPContext<S> {
    return Object.assign(this._fork(init.action), {
      path: init.path,
      params: Object.freeze(init.params),
      routeTemplate: init.template,
      __args: undefined,
      __named: undefined,
      __rawHeaders: undefined,
      __headersObj: undefined,
      __replyCookies: undefined,
    });
  }

  /**
   * The resolved client address (trustProxy hop count) — see
   * {@link resolveClientAddress} for the security rationale. Resolved
   * on first access of either this or {@link remoteAddrList}, both
   * from ONE cached call — most handlers never read either.
   */
  get remoteAddress(): string {
    this._reads |= CTX_READ.ADDRESS;
    return this.__resolveAddress().address;
  }

  /** The full observed address chain (socket peer + trusted XFF hops). */
  get remoteAddrList(): readonly string[] {
    this._reads |= CTX_READ.ADDRESS;
    return this.__resolveAddress().chain;
  }

  /** Resolve (once) the client address per `server.trustProxy`. */
  private __resolveAddress(): ResolvedClientAddress {
    return this.__resolvedAddress ??= resolveClientAddress(
      this.__rawRemoteAddress,
      this.__req.headers,
      this.app.option('server')!.trustProxy,
    );
  }

  /**
   * HTTP args: route params, the parsed query (filters + sorting), and
   * the paging window (headers first, query params override). `params`
   * is immediate (known from the route match); `query` and `paging`
   * parse LAZILY — each on first read, once — so a handler that touches
   * only `params` pays for neither.
   *
   * @throws {RapidError} RAPID_QUERY_INVALID (400) when the query
   *   exceeds a structural cap — thrown on the FIRST read of `.query`
   *   (deferred with the parse), not on `args`/`params` access.
   */
  public get args(): Readonly<RapidContextArgs> {
    // `params` is immediate (the router already resolved it); reading it
    // must not pay for building the query/paging machinery. {@link HTTPArgs}
    // keeps that machinery lazy AND its getters on the prototype, so this is
    // one cheap allocation per request.
    return this.__args ??= new HTTPArgs(
      this.params,
      this.__req,
      this,
    ) as Readonly<RapidContextArgs>;
  }

  /**
   * The parsed request body — parse-once, byte-capped (see
   * {@link parseBody} for caps and the upload gauntlet). The parse starts on FIRST access
   * and every later access (even concurrent) shares it: results and
   * failures alike replay from the cached promise, never from a second
   * read of the consumed stream.
   *
   * @throws {RapidError} As a REJECTION of the returned promise:
   *   RAPID_PAYLOAD_TOO_LARGE (over a byte cap),
   *   RAPID_VALIDATION_FAILED (malformed JSON), or
   *   RAPID_UNSUPPORTED_MEDIA (upload gauntlet).
   */
  public override get payload(): Promise<RapidHTTPRequestBody> {
    this.__payloadPromise ??= this.__parsePayload();
    return this.__payloadPromise;
  }

  /** The parse behind {@link payload}, over the raw bytes. */
  private async __parsePayload(): Promise<RapidHTTPRequestBody> {
    // The parse always runs over the raw bytes (the parser buffers the
    // body under the cap anyway), so `rawPayload` stays readable AFTER
    // `payload` — a body-bound middleware never depends on its position
    // relative to one that parsed first.
    const raw = await this.rawPayload;
    const { value, files } = await parseBodyBytes(
      raw ?? new Uint8Array(0),
      this.__req.headers.get('content-type'),
      this.__parseOptions(),
    );
    // Track written uploads so cleanup() removes them post-response.
    if (files.length > 0) (this.__fileUploads ??= []).push(...files);
    this.app.meter?.uploads(files.length);
    return value;
  }

  /** Body caps and upload policy from the app options. */
  private __parseOptions() {
    const server = this.app.option('server')!;
    const uploads = this.app.option('uploads')!;
    return {
      maxBodySize: server.maxBodySize!,
      uploads: { ...uploads, path: uploads.path },
    };
  }

  /**
   * The request body BYTES, exactly as received — for digests and
   * decryption (the pact adapter's HMAC `${content-digest}` and JWE
   * payloads). Read once under the same byte cap as {@link payload};
   * `null` when the request has no body. Order-independent: the parse
   * behind {@link payload} runs over these same bytes, so a middleware
   * that needs them may sit before or after one that parsed the body.
   * {@link _replacePayload} does not touch them — a decrypted body's
   * raw bytes stay the ciphertext that was signed.
   *
   * @throws {RapidError} As a rejection: RAPID_PAYLOAD_TOO_LARGE over the
   *   byte cap.
   */
  public get rawPayload(): Promise<Uint8Array | null> {
    this.__rawPromise ??= this.__readRaw();
    return this.__rawPromise;
  }

  /** The single capped read of the request stream behind {@link rawPayload}. */
  private async __readRaw(): Promise<Uint8Array | null> {
    if (this.__req.body === null) return null;
    const bytes = await readCapped(
      this.__req.body,
      bodyCapFor(this.__req, this.__parseOptions()),
    );
    this.app.meter?.requestBytes('HTTP', bytes.byteLength);
    return bytes;
  }

  /**
   * Replace the request payload with `bytes` — what a decrypting
   * middleware does after opening an encrypted body, so handlers and
   * `payload(schema)` see the plaintext through {@link payload}. Parsed
   * with no declared type: JSON when it parses, else the text.
   */
  public _replacePayload(bytes: Uint8Array): void {
    const options = this.__parseOptions();
    this.__payloadPromise = parseBody(
      new Request(this.__req.url, {
        method: this.__req.method === 'GET' || this.__req.method === 'HEAD'
          ? 'POST'
          : this.__req.method,
        body: bytes as unknown as BodyInit,
      }),
      options,
    ).then(({ value, files }) => {
      if (files.length > 0) (this.__fileUploads ??= []).push(...files);
      this.app.meter?.uploads(files.length);
      return value;
    });
  }

  /**
   * Temp paths of uploaded files (a COPY) — populated once
   * {@link payload} resolves; deleted by {@link cleanup} after the
   * response.
   */
  public get files(): readonly string[] {
    return this.__fileUploads === undefined ? [] : [...this.__fileUploads];
  }

  /**
   * Whether {@link cleanup} has anything to do — a body parse still to
   * settle, or upload temp files to delete. When `false` the transport
   * skips awaiting cleanup entirely, so a request that never touched the
   * body (the common case) finalizes without an extra microtask.
   */
  public get hasPendingCleanup(): boolean {
    return this.__payloadPromise !== undefined ||
      (this.__fileUploads !== undefined && this.__fileUploads.length > 0);
  }

  /**
   * Build a response that SERVES a file: read its bytes and set the
   * content-type from the extension (HTML/CSS/JS/images/… via compat's
   * `contentTypeFor`; unknown → `application/octet-stream`). Return it
   * from a handler — `return await ctx.serve('./public/index.html')` — or
   * assign it to {@link response}. `download` sends it as an attachment.
   *
   * The body is STREAMED (compat `readFileStream`) — the file is never
   * buffered; `content-length` comes from a stat. Range requests are the
   * `server.static` config's job, not this method's — and so are the
   * TRAVERSAL/SYMLINK GUARDS: `serve` streams whatever path it is
   * handed, so the path must come from trusted handler code, NEVER from
   * request input (`ctx.serve(ctx.params.file)` is a traversal bug —
   * use `server.static` for request-derived paths). A missing or
   * non-file path is a 404.
   *
   * @throws {RapidError} RAPID_NOT_FOUND when `path` is not an existing
   *   regular file.
   */
  public async serve(
    path: string,
    options: {
      status?: StatusCode;
      /** Override the extension-derived content-type. */
      contentType?: string;
      /** `true` → attachment named after the file; a string → that name. */
      download?: boolean | string;
    } = {},
  ): Promise<RapidContextResponse> {
    // Stat first (size → a correct content-length, and the 404 for a missing
    // or non-file path), then STREAM the body — the file is never buffered.
    let size: number;
    let isFile: boolean;
    try {
      ({ size, isFile } = await stat(path));
    } catch (error) {
      // A missing path is a 404; a real read failure (permissions, I/O)
      // propagates to the 500 disclosure path.
      // `debug`, not `details`: a 4xx keeps `details` in PRODUCTION and the
      // server's directory layout is not the client's business.
      if (error instanceof FileNotFound) {
        throw new RapidError('RAPID_NOT_FOUND', {
          debug: { path },
          cause: error,
        });
      }
      throw error;
    }
    if (!isFile) {
      // A directory / special file is not servable — a 404, not a read error.
      throw new RapidError('RAPID_NOT_FOUND', { debug: { path } });
    }
    const content = await readFileStream(path);
    const headers: Record<string, string> = {
      'content-type': options.contentType ?? contentTypeFor(path),
      'content-length': String(size),
    };
    if (options.download !== undefined && options.download !== false) {
      const raw = typeof options.download === 'string'
        ? options.download
        : path.slice(
          Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
        );
      // A header value must be Latin-1 (`Headers.set` THROWS on a code point
      // > U+00FF — a CJK/emoji filename would 500). Emit an ASCII-safe
      // `filename=` (non-ASCII → '_', quotes/backslashes dropped) AND an RFC
      // 5987 `filename*` carrying the real UTF-8 name for modern clients.
      const ascii = raw.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
      const encoded = encodeURIComponent(raw);
      headers['content-disposition'] =
        `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
    }
    return { content, status: options.status ?? 200, headers };
  }

  /**
   * Build a Server-Sent Events response: each event yielded by `events` is
   * framed per the SSE spec and streamed (`text/event-stream`, no buffering,
   * caching disabled). A client disconnect cancels the stream, which returns
   * the source iterator so an `async function*`'s `finally` runs — the place
   * to unsubscribe. Return it from a handler: `return ctx.sse(ticker())`.
   *
   * @example
   * ```ts ignore
   * app.get('/events', (ctx) =>
   *   ctx.sse((async function* () {
   *     for (let i = 0; i < 3; i++) {
   *       yield { event: 'tick', data: { i } };
   *       await new Promise((r) => setTimeout(r, 1000));
   *     }
   *   })()));
   * ```
   */
  public sse(events: AsyncIterable<SseEvent>): RapidContextResponse {
    return {
      content: sseStream(events),
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      },
    };
  }

  /**
   * Build an HTML response from an inline string (`content-type:
   * text/html`). For a file on disk use {@link serve} instead.
   */
  public html(content: string, status: StatusCode = 200): RapidContextResponse {
    return {
      content,
      status,
      // Same casing @std/media-types uses, so serve()/html() agree.
      headers: { 'content-type': 'text/html; charset=UTF-8' },
    };
  }

  /**
   * Build a redirect response: `302 Found` by default, `301 Moved
   * Permanently` when `permanent` is true. Return it from a handler
   * (`return ctx.redirect('/login')`). Middleware return values are
   * ignored, so a middleware assigns it instead
   * (`ctx.response = ctx.redirect('/login')`). Equivalent to returning
   * `{ content: '', redirect: { url, permanent } }` — the reply key is the
   * form a bound handler can use without `ctx`. The
   * target is NOT made surface-relative — wrap it in {@link href} to
   * keep an api-prefix request on its prefix.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID (at assignment) for a
   *   scheme-relative target (`//host`, `/\host`) — see the response
   *   setter.
   */
  public redirect(url: string, permanent = false): RapidContextResponse {
    // Fully formed (status + location inline) so the object is correct when
    // read directly, AND carries the `redirect` key so the setter derives the
    // same values — idempotent either way.
    return {
      status: permanent ? 301 : 302,
      content: '',
      headers: { location: url },
      redirect: { url, permanent },
    };
  }

  /**
   * Inbound cookies as a name → value map (values percent-decoded),
   * parsed once from the `Cookie` header on first access.
   */
  public get cookies(): Readonly<Record<string, string>> {
    this._reads |= CTX_READ.COOKIES;
    const cookies = this.__cookies ??= parseCookies(
      this.__req.headers.get('cookie'),
    );
    const named = this.__named;
    if (named === undefined) return cookies;
    const note = (key: string | symbol): void =>
      void named.cookies.add(typeof key === 'string' ? key : '*');
    return new Proxy(cookies, {
      get: (target, key) => (note(key), Reflect.get(target, key)),
      has: (target, key) => (note(key), Reflect.has(target, key)),
      ownKeys: (target) => (note(Symbol.iterator), Reflect.ownKeys(target)),
    });
  }

  /**
   * Queue a `Set-Cookie` on the outbound response (appended at finalize
   * in CALL ORDER, so multiple cookies coexist and a later set/delete of
   * the same name wins). Frozen after {@link respond}. BOTH flavors are
   * queued: signing is async (this method is not), and applying signed
   * sets out-of-band would let an earlier signed set land AFTER a later
   * delete/overwrite of the same cookie — a revoked token surviving in
   * the browser. Failures still fail HERE, at the call site: the
   * frozen-context guard, the secret read, and name/value legality.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond} or
   *   on an illegal cookie name, RAPID_CONFIG for a signed cookie
   *   without an app `secret`.
   */
  public setCookie(
    name: string,
    value: string,
    options: CookieOptions = {},
  ): void {
    this._assertNotResponded();
    if (options.signed === true) {
      void this.app.secret; // the getter THROWS when unconfigured
    }
    assertReplyCookie(name, value, options); // name/value/attribute legality, eagerly
    this.__replyCookies = [
      ...(this.__replyCookies ?? []),
      { name, value, options },
    ];
  }

  /**
   * Unqueue the pending `Set-Cookie`s of `name` that carry exactly
   * `value` — a writer withdrawing its own cookie, while another write of
   * the same name stays. @internal
   */
  public _dropReplyCookie(name: string, value: string): void {
    this.__replyCookies = this.__replyCookies?.filter((c) =>
      c.name !== name || c.value !== value
    );
  }

  /**
   * Read a cookie set with `{ signed: true }`: verifies the HMAC against the
   * app `secret` and returns the bare value, or `undefined` when the cookie
   * is missing, unsigned, or forged. Tamper-evident by construction — a
   * client cannot alter the value without invalidating it, and the
   * signature is bound to the cookie NAME, so a value signed under
   * `pref` never verifies as `uid`.
   *
   * @throws {RapidError} RAPID_CONFIG when no app `secret` is configured.
   */
  public signedCookie(name: string): Promise<string | undefined> {
    return verifySignedValue(this.cookies[name], this.app.secret, name);
  }

  /**
   * Apply the reply `cookies` key captured by the response setter, just
   * before the sync {@link respond}. SYNC-THROUGH: returns `undefined` when
   * there is nothing pending (the common case) so the hot path stays
   * promise-free; returns a promise only when a cookie must be signed
   * (async HMAC). Idempotent: drains the pending list.
   *
   * @internal Called by the HTTP transport's finalize.
   */
  public _applyReplyCookies(): void | Promise<void> {
    const pending = this.__replyCookies;
    if (pending === undefined) return;
    this.__replyCookies = undefined;
    // STRICT call order — a later delete/overwrite of a name must append
    // AFTER an earlier signed set of it, or revocation silently loses.
    // Sync-through when nothing needs signing (the common case); one
    // signed entry makes the whole apply sequential-async.
    if (!pending.some((c) => c.options?.signed === true)) {
      for (const c of pending) {
        this.appendHeader(
          'set-cookie',
          serializeCookie(c.name, c.value, c.options ?? {}),
        );
      }
      return;
    }
    return (async () => {
      for (const c of pending) {
        const options = c.options ?? {};
        const value = options.signed === true
          ? await signValue(c.value, this.app.secret, c.name)
          : c.value;
        this.appendHeader(
          'set-cookie',
          serializeCookie(c.name, value, options),
        );
      }
    })();
  }

  /**
   * Expire a cookie on the client — a `Set-Cookie` with an epoch expiry.
   * Pass the SAME `path`/`domain`/`secure` the cookie was set with, or the
   * browser won't match it. A `__Host-` / `__Secure-` name is always
   * cleared with `Secure`: browsers ignore that cookie, the clear
   * included, without it.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond}.
   */
  public deleteCookie(
    name: string,
    options: Pick<CookieOptions, 'path' | 'domain' | 'secure'> = {},
  ): void {
    this.setCookie(name, '', {
      ...options,
      ...(/^__(host|secure)-/i.test(name) ? { secure: true } : {}),
      expires: new Date(0),
      maxAge: 0,
    });
  }

  /**
   * HTTP interprets the full payload: `content` via the base, `status`
   * (preserved across body-only overrides — a transform middleware
   * re-setting `content` without a status does NOT reset a 404/500 to
   * 200), `headers` merged per-key so an override never wipes middleware
   * contributions. `set-cookie` is appended (never collapsed).
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID when `redirect` is written
   *   as a path but a browser would resolve it to ANOTHER origin
   *   (`//evil.example`, `/\evil.example`, `/\t/evil.example`), so a
   *   target built from request input (`'/' + userPath`) cannot become an
   *   open redirect. Cross-origin on purpose → write the full `https://…`
   *   URL.
   */
  public override set response(response: RapidContextResponse | null) {
    if (response?.redirect !== undefined) {
      const r = response.redirect;
      assertRedirectTarget(typeof r === 'string' ? r : r.url);
    }
    const previous = this._content;
    super.response = response;
    if (response === null) {
      this._status = 200; // cleared → back to the default
      return;
    }
    if (response.status !== undefined) this._status = response.status;
    // The reply `redirect` key wins over `status`: 302 (or 301 when
    // permanent) + a `location` header. Interpreted ONLY here — SOCKET
    // never see it, so it can't become a 3xx there.
    if (response.redirect !== undefined) {
      const r = response.redirect;
      const url = typeof r === 'string' ? r : r.url;
      this._status = typeof r !== 'string' && r.permanent === true ? 301 : 302;
      this.__putHeader('location', url);
    }
    if (response.headers !== undefined) {
      if (response.headers instanceof Headers) {
        const hdrs = this.__promoteHeaders();
        for (const [name, value] of response.headers.entries()) {
          this.__noteCacheHeader(name);
          if (name.toLowerCase() === 'set-cookie') hdrs.append(name, value);
          else hdrs.set(name, value);
        }
      } else {
        for (const name in response.headers) {
          if (!Object.hasOwn(response.headers, name)) continue;
          const value = response.headers[name]!;
          this.__noteCacheHeader(name);
          if (name.toLowerCase() === 'set-cookie') {
            assertHeader(name, value);
            this.__promoteHeaders().append(name, value);
          } else {
            this.__putHeader(name, value);
          }
        }
      }
    }
    // The reply `paging` key becomes the three configured headers. Page
    // and size fall back to the RESOLVED request window — already
    // defaulted and clamped — so a handler restates only what it alone
    // knows, and forgetting the passthrough cannot silently drop them.
    // `total` is never inferred: absent means "not counted", which is a
    // different fact from zero.
    if (response.paging !== undefined) {
      const cfg = this.app.option('server')?.paging ?? {};
      const window = this.args.paging;
      this.__putHeader(
        cfg.pageHeader ?? 'x-page-number',
        String(response.paging.page ?? window.page),
      );
      this.__putHeader(
        cfg.sizeHeader ?? 'x-page-size',
        String(response.paging.size ?? window.size),
      );
      if (response.paging.total !== undefined) {
        this.__putHeader(
          cfg.totalHeader ?? 'x-total-rows',
          String(response.paging.total),
        );
      }
    }
    // A DIFFERENT body than the one a `content-length` was stated for
    // (ctx.serve, static, a handler's own header) must not keep that
    // length: the disclosure envelope replacing a 4 KB file would
    // otherwise go out framed as 4 KB and desync a keep-alive client.
    // A reply that restates the length (compress) keeps its own.
    if (
      previous !== null && response.content !== previous &&
      !hasHeader(response.headers, 'content-length')
    ) {
      this.__delHeader('content-length');
    }
    // The reply `cookies` key is captured, not applied: a signed cookie needs
    // an async HMAC, and this setter is sync. The transport's finalize awaits
    // `_applyReplyCookies()` before respond(). Later assignments add to it.
    if (response.cookies !== undefined && response.cookies.length > 0) {
      for (const c of response.cookies) {
        assertReplyCookie(c.name, c.value, c.options ?? {});
      }
      this.__replyCookies = [
        ...(this.__replyCookies ?? []),
        ...response.cookies,
      ];
    }
  }

  /**
   * The interpreted response, extras composed back in. `headers` is a
   * COPY — the same guard {@link responseHeaders} applies, so reading
   * the response cannot become a back door to mutating the live
   * outbound headers after {@link respond}. The copy is made when
   * `headers` is first read: most readers want `content` or a null
   * check, and a copy per read was the larger part of a middleware
   * stack's cost.
   */
  public override get response(): Readonly<RapidContextResponse> | null {
    const base = super.response;
    if (base === null) return null;
    let copy: Headers | undefined;
    const snapshot = (): Headers =>
      new Headers(this.__headersObj ?? this.__rawHeaders);
    return {
      content: base.content,
      status: this._status,
      get headers(): Headers {
        return copy ??= snapshot();
      },
      // Middleware reading the reply back (etag folds the window into
      // its hash) must see paging too, or the fold is dead code.
      ...(this._paging === undefined ? {} : { paging: this._paging }),
    };
  }

  /**
   * Set an outbound header (replace). Frozen after {@link respond}.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond}.
   */
  public setHeader(name: string, value: string): void {
    this._assertNotResponded();
    this.__putHeader(name, value);
  }

  /**
   * Remove an outbound header. Frozen after {@link respond}. The lever for a
   * header that was correct when set but no longer applies — e.g. `compress`
   * dropping a handler's `content-length` once the body is a stream whose
   * encoded size is unknowable. A no-op when the header is absent.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond}.
   */
  public deleteHeader(name: string): void {
    this._assertNotResponded();
    this.__delHeader(name);
  }

  /**
   * Append an outbound header (multi-value — `set-cookie`). Frozen after
   * {@link respond}.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond}.
   */
  public appendHeader(name: string, value: string): void {
    this._assertNotResponded();
    assertHeader(name, value);
    this.__promoteHeaders().append(name, value);
  }

  /**
   * Read access to the accumulated outbound headers — a COPY, so
   * mutating it cannot bypass the {@link setHeader}/{@link respond}
   * freeze on the live headers.
   */
  public get responseHeaders(): Headers {
    return new Headers(this.__headersObj ?? this.__rawHeaders);
  }

  /**
   * Delete every temp file the body parse wrote. Runs after the
   * response is materialised, so it never delays the client.
   */
  public override async cleanup(): Promise<void> {
    // A parse still IN FLIGHT (a handler that read `ctx.payload` without
    // awaiting it, or a client that aborted mid-upload) has not pushed
    // its files yet — deleting now would find nothing and leave them on
    // disk forever. Wait for it to settle first; its failure is not
    // ours to report here.
    if (this.__payloadPromise !== undefined) {
      await this.__payloadPromise.catch(() => {});
    }
    if (this.__fileUploads === undefined || this.__fileUploads.length === 0) {
      return;
    }
    // DRAINED before deleting: finalize reaches cleanup from the success
    // AND the error path, and a double call must find nothing left to do
    // rather than warn per already-deleted file.
    const files = this.__fileUploads.splice(0);
    for (const file of files) {
      // One undeletable file (already gone, permissions) must not
      // strand every file after it in the list.
      try {
        await deleteFile(file);
      } catch (error) {
        this._log.warn('upload cleanup failed', {
          file,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Materialise the Fetch `Response` — the HTTP half of {@link respond}. */
  protected _respond(): Response {
    // A HEAD request sends GET's status + headers (incl. a correct
    // content-length) with NO body — see serializeResponse's `head` arg.
    return serializeResponse(
      this._content,
      this._status,
      this.__headersObj ?? (this.__rawHeaders ??= {}),
      this.__method === 'HEAD',
    );
  }
}
