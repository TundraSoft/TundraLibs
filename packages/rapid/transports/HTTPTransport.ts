import type { HTTPMethod, StatusCode } from '@tundralibs/compat/http';
// TYPE-ONLY: the listening server and the rpc server are loaded when a
// listener is actually opened (listen()), never when this module is —
// a fetch()-only deployment (Workers) must not bundle a port listener.
import type {
  ServerMetrics,
  WebServer,
  WebSocketHandler,
} from '@tundralibs/compat/webserver';
import { ulid } from '@tundralibs/id';
import type { ChannelOptions, Server as RpcServer } from '@tundralibs/rpc';
import { RadRouter } from '@tundralibs/radrouter';
import { extract, SpanKind } from '@tundralibs/tracer';
import { HTTPContext, SOCKETContext } from '../context/mod.ts';
import type { SOCKETConnection } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { flashNotice, represent, verifyNoticeFlash } from '../ui/represent.ts';
import {
  checkReturned,
  chosenParts,
  compose,
  type ComposePlan,
  type ComposeRun,
  detachJSON,
  isSocketOriginAllowed,
  isSwap,
  isThenable,
  mark,
  partsFragment,
  requestHostname,
  resolveSurface,
  resolveVersion,
  runCompose,
  runHandler,
  selectParts,
  serveStaticFile,
  socketOutcome,
  STATIC_SERVED,
  stripApiPrefix,
} from '../utils/mod.ts';
import { isStreamBody, toReadableStream } from '../utils/streams.ts';
import { assertHeader } from '../utils/assertHeader.ts';
import {
  bodyOf,
  isResponseKind,
  replyIsKind,
  responseContractError,
  responseFor,
} from '../utils/routeResponse.ts';
import type {
  RapidApplicationFetchInfo,
  RapidApplicationServerOptions,
  RapidApplicationSocketData,
  RapidChannelOptions,
  RapidComposeSlot,
  RapidContextResponse,
  RapidContextState,
  RapidMiddleware,
  RapidRouteEntry,
} from '../types/mod.ts';
import { Transport } from './Transport.ts';

/** Precomputed route entry stored directly in radrouter — zero per-request map lookups. */
type PreparedRoute<S extends RapidContextState> = {
  readonly entry: RapidRouteEntry<S>;
  readonly action: string;
  readonly chain: ComposedHTTPChain<S> | undefined;
  readonly plan: ComposePlan | undefined;
  readonly hasParams: boolean;
  readonly fast: boolean;
};

/** Shared empty params map for static/unmatched routes (already frozen). */
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({});

/**
 * Extract the URL pathname without constructing `new URL()` on clean
 * ASCII paths. Falls back to `new URL(url).pathname` whenever the path
 * contains dot-segments (`/.`), percent-escapes (`%`, since WHATWG URL
 * normalizes `%2e`), backslashes (`\`), control/whitespace/non-ASCII
 * chars, or an unusual structure — preserving 100% WHATWG URL semantics
 * (including Deno's un-normalized `request.url`).
 */
export function fastPathname(url: string): string {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd === -1) return new URL(url).pathname;
  const authStart = schemeEnd + 3;
  const len = url.length;
  let pathStart = -1;
  for (let i = authStart; i < len; i++) {
    const c = url.charCodeAt(i);
    if (c === 0x2f /* / */) {
      pathStart = i;
      break;
    }
    if (c === 0x3f /* ? */ || c === 0x23 /* # */) {
      return '/';
    }
    if (c === 0x5c /* \ */) return new URL(url).pathname;
  }
  if (pathStart === -1) return '/';
  let end = len;
  for (let i = pathStart; i < len; i++) {
    const c = url.charCodeAt(i);
    if (c === 0x3f /* ? */ || c === 0x23 /* # */) {
      end = i;
      break;
    }
    if (
      c < 0x21 || c >= 0x7f || c === 0x5c /* \ */ || c === 0x25 /* % */ ||
      (c === 0x2e /* . */ && url.charCodeAt(i - 1) === 0x2f /* / */)
    ) {
      return new URL(url).pathname;
    }
  }
  return url.slice(pathStart, end);
}

/** A pre-composed onion runner for an {@link HTTPContext}. */
type ComposedHTTPChain<S extends RapidContextState> = (
  ctx: HTTPContext<S>,
  next: () => void | Promise<void>,
) => void | Promise<void>;

/** A pre-composed onion runner for a {@link SOCKETContext}. */
type ComposedSocketChain<S extends RapidContextState> = (
  ctx: SOCKETContext<S>,
  next: () => void | Promise<void>,
) => void | Promise<void>;

/** A socket command's reply, in the parts rpc makes its frame of. */
type FrameReply = {
  status: StatusCode;
  data: unknown;
  meta?: Record<string, unknown>;
  /** Set when the command failed: `data` then rides the error. */
  failed?: { code: string; message: string };
};

/** Per-connection websocket data — see {@link RapidApplicationSocketData}. */
type SocketData = RapidApplicationSocketData;

/**
 * The HTTP transport: owns the compat WebServer and the radrouter,
 * builds an HTTPContext per request, and runs it through the shared
 * cycle. The router's generic M IS the {@link RapidRouteEntry} — one entry
 * per route, so a match hands back pattern + chain + handler at once.
 */
export class HTTPTransport<S extends RapidContextState = RapidContextState>
  extends Transport<S> {
  protected override _spanKind = SpanKind.SERVER;
  private __server?: WebServer<SocketData>;
  private readonly __router = new RadRouter<PreparedRoute<S>>({
    // The trailing-slash policy lives in the ROUTER (registration + lookup);
    // rapid only pre-strips the request path so path-mode versioning sees
    // the canonical form. Passing it through is what makes `false` real.
    ignoreTrailingSlash: this._app.option('server')?.ignoreTrailingSlash,
  });
  /** Composed onion for an unmatched request (global middleware only); `undefined` when empty. */
  private __composedNoMatch?: ComposedHTTPChain<S>;
  private __rpc?: RpcServer<SocketData>;
  /** The handler {@link mountSocket} built for a server the app does not own. */
  private __socketHandler?: WebSocketHandler<SocketData>;
  private __prepared = false;

  // Config values cached once at `prepare()` so `handle()` skips repeated option reads.
  private __ignoreTrailingSlash = true;
  private __trustProxy: RapidApplicationServerOptions['trustProxy'];
  private __methodNotAllowed = false;
  /** Whether any route has a `gate`, so a miss looks for one. */
  private __gated = false;
  private __versioning: {
    mode?: 'header' | 'accept' | 'path';
    identifier?: string;
    default?: string;
  } = {};
  private __needsVersion = false;
  private __requestIdHeader = 'x-request-id';
  private __requestIdEcho?: readonly string[];
  private __responseTimeHeader: string | false = false;

  /** Pre-bound finalize callback reused on every HTTP request (zero per-request closure). */
  private readonly __finalizeBound = (
    ctx: HTTPContext<S>,
    started: number,
    thrown?: RapidError,
  ): Response | Promise<Response> => this.__finalize(ctx, started, thrown);

  public get address(): string | null {
    return this.__server?.address ?? null;
  }

  public get port(): number | null {
    return this.__server?.port ?? null;
  }

  /**
   * Per-request server metrics (request/status/latency + websocket
   * counters), or `undefined` before the listener is up. Populated only
   * when `server.metrics` is enabled — otherwise the compat server hands
   * back a zeroed structure.
   */
  public get metrics(): ServerMetrics | undefined {
    return this.__server?.metrics;
  }

  /**
   * Register routes on the router and start the listener.
   *
   * @throws {RapidError} RAPID_CONFIG when a route collides or is
   *   malformed (radrouter's duplicate/conflict detection, wrapped).
   */
  /**
   * Routes → router, every onion composed ONCE. Idempotent, and the
   * only prerequisite of {@link handle} — a listener is optional.
   */
  public prepare(): void {
    if (this.__prepared) return;
    const serverOptions = this._app.option('server')!;
    const headerNames = this._app.option('headers')!;
    this.__ignoreTrailingSlash = serverOptions.ignoreTrailingSlash !== false;
    this.__trustProxy = serverOptions.trustProxy;
    this.__methodNotAllowed = serverOptions.methodNotAllowed === true;
    this.__versioning = serverOptions.versioning ?? {};
    this.__requestIdHeader = headerNames.requestId!;
    this.__requestIdEcho = headerNames.requestIdEcho !== undefined &&
        headerNames.requestIdEcho.length > 0
      ? headerNames.requestIdEcho
      : undefined;
    this.__responseTimeHeader = headerNames.responseTime ?? false;

    const isDev = this._app.mode === 'DEVELOPMENT';
    let hasVersionedRoute = false;
    const preparedByEntry = new Map<RapidRouteEntry<S>, PreparedRoute<S>>();

    // Routes registered on the app → the router. Collisions are
    // radrouter's loud errors, wrapped into our taxonomy. Each route's
    // onion (app middleware + its own) and metadata are precomputed ONCE
    // here and stored directly in the router slot.
    for (const entry of this._app.routes) {
      if (entry.version !== undefined) hasVersionedRoute = true;
      try {
        const action = `${entry.method} ${entry.path}`;
        if (entry.gate !== undefined) this.__gated = true;
        const rawChain = [
          ...(entry.gate === undefined
            ? []
            : [entry.gate as unknown as RapidMiddleware]),
          ...this._app._chainFor(
            entry.middlewares as unknown as readonly RapidMiddleware[],
            entry.access,
            action,
          ),
        ];
        const chain = rawChain.length === 0
          ? undefined
          : compose<S, HTTPContext<S>>(
            rawChain as unknown as readonly ComposedHTTPChain<S>[],
          );
        const plan = entry.compose !== undefined
          ? this._app._composePlan(entry)
          : undefined;
        const prepared: PreparedRoute<S> = {
          entry,
          action,
          chain,
          plan,
          hasParams: entry.path.includes(':') || entry.path.includes('*'),
          fast: !isDev && entry.template === undefined && plan === undefined &&
            entry.cache === undefined,
        };
        this.__router.addRoute(
          entry.method,
          entry.path,
          [prepared],
          entry.version,
        );
        preparedByEntry.set(entry, prepared);
      } catch (cause) {
        throw new RapidError('RAPID_CONFIG', {
          message: `Route registration failed: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
          details: {
            reason: cause instanceof Error ? cause.message : String(cause),
            method: entry.method,
            path: entry.path,
          },
          cause: cause instanceof Error ? cause : undefined,
        });
      }
    }
    this.__needsVersion = this.__versioning.mode === 'path' ||
      this.__versioning.default !== undefined || hasVersionedRoute;

    // Auto-HEAD (default on): after every route is registered, give each
    // GET route a HEAD sibling it lacks. The synthesized entry reuses the
    // GET's handler + composed onion; the response is sent bodiless (see
    // HTTPContext._respond / serializeResponse's `head`). An explicit HEAD
    // route is left untouched — it registered above and wins here.
    if (serverOptions.autoHead !== false) {
      const has = new Set(
        this._app.routes.map((e) =>
          `${e.method}\0${e.path}\0${e.version ?? ''}`
        ),
      );
      for (const entry of this._app.routes) {
        if (entry.method !== 'GET') continue;
        if (has.has(`HEAD\0${entry.path}\0${entry.version ?? ''}`)) {
          continue;
        }
        const head: RapidRouteEntry<S> = { ...entry, method: 'HEAD' };
        const src = preparedByEntry.get(entry)!;
        const headPrepared: PreparedRoute<S> = {
          entry: head,
          action: `HEAD ${head.path}`,
          chain: src.chain,
          // Auto-HEAD never runs a compose plan (serves handler alone).
          plan: undefined,
          hasParams: src.hasParams,
          fast: !isDev && head.template === undefined &&
            head.cache === undefined,
        };
        this.__router.addRoute('HEAD', head.path, [headPrepared], head.version);
      }
    }
    const rawNoMatch = this._app._chainFor([], undefined, '');
    this.__composedNoMatch = rawNoMatch.length === 0
      ? undefined
      : compose<S, HTTPContext<S>>(
        rawNoMatch as unknown as readonly ComposedHTTPChain<S>[],
      );
    this.__prepared = true;
  }

  /** Open the listener (TCP or UNIX) and serve through {@link handle}. */
  public async listen(): Promise<void> {
    if (this.__socketHandler !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          "start() would mount a second websocket: app.websocket() already handed this app's socket to another server — serve through that server's app.fetch(), or drop app.websocket()",
      });
    }
    this.prepare();
    const server = this._app.option('server')!;
    // Websocket commands mount the rpc server INTO this listener (one
    // server, one port, one TLS config) — only when commands exist.
    // Deferred value imports — see the type-only imports at the top.
    const [{ WebServer }, { Server: RpcServer }] = await Promise.all([
      import('@tundralibs/compat/webserver'),
      import('@tundralibs/rpc'),
    ]);
    const websocket =
      this._app.socketCommands.length > 0 || this._app.channels.size > 0
        ? this.__buildSocket(server.socketPath ?? '/ws', RpcServer)
        : undefined;

    this.__server = server.unixSocketPath !== undefined
      ? new WebServer(this._app.option('name'), {
        mode: 'UNIX',
        unixSocketPath: server.unixSocketPath,
        metrics: this._app.meter !== undefined,
        handler: (request, info) => this.handle(request, info.remoteAddress),
        websocket,
      })
      : new WebServer(this._app.option('name'), {
        mode: 'TCP',
        port: server.port,
        hostname: server.hostname,
        tls: server.tls,
        metrics: this._app.meter !== undefined,
        handler: (request, info) => this.handle(request, info.remoteAddress),
        websocket,
      });
    await this.__server.start();
  }

  public start(): Promise<void> {
    return this.listen();
  }

  /**
   * Build the rpc server for a `WebServer` the app does not own — see
   * `Application.websocket()`. Built once; a second call returns the
   * same handler.
   */
  public async mountSocket(): Promise<WebSocketHandler<SocketData>> {
    if (this.__socketHandler === undefined) {
      const { Server: RpcServer } = await import('@tundralibs/rpc');
      this.__socketHandler ??= this.__buildSocket(
        this._app.option('server')?.socketPath ?? '/ws',
        RpcServer,
      );
    }
    return this.__socketHandler;
  }

  /**
   * Build the mounted rpc server: path-gated upgrade minting a
   * per-connection id, every registered command dispatched through the
   * shared invocation cycle (ambient scope, SERVER span named by the
   * command, error disclosure by mode).
   */
  private __buildSocket(
    socketPath: string,
    RpcServer: (typeof import('@tundralibs/rpc'))['Server'],
  ): WebSocketHandler<SocketData> {
    const socketOrigins = new Set(
      this._app.option('server')?.socketOrigins ?? [],
    );
    const rpc = new RpcServer<SocketData>({
      // Absent: rpc's in-process MemoryPubSubAdapter, as before.
      pubsub: this._app.pubsubAdapter,
      upgrade: (request) => {
        const url = new URL(request.url);
        // The api prefix is routing, so `/api/ws` upgrades like `/ws`.
        const pathname =
          stripApiPrefix(url.pathname, this._app.apiSurface?.prefix) ??
            url.pathname;
        if (pathname !== socketPath) return false;
        if (!isSocketOriginAllowed(request, socketOrigins)) {
          this._app.meter?.upgrade('refused');
          return false;
        }
        this._app.meter?.upgrade('accepted');
        // Connection-scope capture: everything ctx.connection carries
        // exists only HERE, at upgrade time.
        return {
          data: {
            connectionId: ulid(),
            query: Object.freeze(Object.fromEntries(url.searchParams)),
            headers: request.headers,
          },
        };
      },
    });
    for (const entry of this._app.socketCommands) {
      // Composed ONCE per command — the universal onion runs per
      // FRAME, then the COMMAND'S own chain (same composition order
      // as HTTP's route chains; base-typed, cast bridges S) — but the
      // list itself never changes between frames on the same command.
      const chain = compose<S, SOCKETContext<S>>(
        this._app._chainFor(
          entry.middlewares as unknown as readonly RapidMiddleware[],
          entry.access,
          entry.command,
        ) as unknown as readonly ComposedSocketChain<S>[],
      );
      rpc.command(entry.command, undefined, async (c) => {
        const data = c.ws.data;
        const ctx = new SOCKETContext<S>(this._app, {
          connection: {
            id: data?.connectionId ?? 'unknown',
            query: data?.query ?? {},
            headers: data?.headers ?? new Headers(),
          },
          command: c.cmd,
          payload: c.payload,
          frameId: c.id,
        });
        const reply = await this._invoke<SOCKETContext<S>, FrameReply>(
          ctx,
          chain,
          async () => {
            // Enforce the object-payload contract for EVERY command —
            // args validation throws inside the cycle (logged, error
            // envelope), even for handlers that never read args.
            void ctx.args;
            const returned = checkReturned(await entry.handler(ctx), ctx);
            if (returned !== undefined && ctx.response === null) {
              ctx.response = returned;
            }
          },
          undefined,
          undefined,
          () => this.__finalizeFrame(ctx),
        );
        if (reply.failed !== undefined) {
          throw Object.assign(new Error(reply.failed.message), {
            code: reply.failed.code,
            ...(reply.data === undefined ? {} : { data: reply.data }),
          });
        }
        if (reply.meta !== undefined) c.meta = reply.meta;
        return reply.data;
      });
    }
    // Pub/sub channels declared via app.channel() — adapt each rapid
    // ChannelOptions to rpc's (mapping the connection's SocketData to a
    // SOCKETConnection). Clients subscribe over this same /ws socket.
    for (const [name, opts] of this._app.channels) {
      rpc.channel(name, this.__adaptChannel(name, opts));
    }
    this.__rpc = rpc;
    return rpc.handlers();
  }

  /**
   * The reply a command's frame carries. rpc encodes it after the
   * `app.onFinish` hooks ran, so with a hook it shares no object with `ctx`.
   */
  private __finalizeFrame(ctx: SOCKETContext<S>): FrameReply {
    if (!ctx.responded) {
      // rpc drops a frame it cannot encode and the client waits out its
      // timeout; checked here so the access line reports the 500.
      try {
        JSON.stringify(ctx.response?.content);
      } catch (error) {
        const code = 'RAPID_RESPONSE_INVALID';
        const message = 'socket reply cannot be serialised';
        ctx._failure = new RapidError(code, {
          message,
          cause: error instanceof Error ? error : undefined,
        });
        this._app.meter?.error(code, ctx.type);
        this._app.log.error(message, {
          requestId: ctx.requestId,
          command: ctx.command,
          code,
          error: error instanceof Error ? error.message : String(error),
        });
        ctx.response = {
          status: 500,
          content: {
            code,
            message: 'Internal server error',
            requestId: ctx.requestId,
          },
        };
      }
    }
    let outcome: {
      status: StatusCode;
      content: unknown;
      paging?: RapidContextResponse['paging'];
    };
    // The request window for the frame's paging meta — resolved INSIDE
    // the guarded block, because ctx.args validates the frame payload
    // on first read and a short-circuiting middleware may have left
    // that unvalidated; a throw here must become the same envelope.
    let window: { page: number; size: number } | undefined;
    try {
      outcome = ctx.respond();
      if (outcome.paging !== undefined) window = ctx.args.paging;
    } catch (error) {
      // Parity with HTTP __finalize: an early
      // respond() (a middleware breaking the contract) becomes a
      // uniform disclosure envelope, never a raw throw into rpc.
      const err = RapidError.from(error);
      ctx._failure = err;
      this._app.log.error('socket finalization failed', {
        requestId: ctx.requestId,
        command: ctx.command,
        code: err.code,
      });
      outcome = {
        status: err.status,
        content: { code: err.code, message: 'Internal server error' },
      };
    }
    const { status, content, paging } = outcome;
    const own = (data: unknown): unknown =>
      this._app._finishHooks.length === 0 ? data : detachJSON(data);
    if (status >= 400) {
      // Ride rpc's error envelope. A FRAMEWORK failure carries its
      // own code/message; a HANDLER-authored one (a 422 with field
      // errors) gets a status-derived code and keeps its content as
      // `data`, so sockets and HTTP report the same thing.
      const { data, ...failed } = socketOutcome(status, content);
      return { status, data: own(data), failed };
    }
    if (paging === undefined || window === undefined) {
      return { status, data: own(content) };
    }
    // The reply's window rides the frame's `meta`, beside `data` —
    // the socket's answer to the HTTP paging headers, which a frame
    // has no equivalent of. Page and size fall back to the resolved
    // request window exactly as the HTTP side does, so a
    // multi-transport handler reports the same thing either way.
    return {
      status,
      data: own(content),
      meta: {
        paging: {
          page: paging.page ?? window.page,
          size: paging.size ?? window.size,
          ...(paging.total === undefined ? {} : { total: paging.total }),
        },
      },
    };
  }

  /**
   * Map a rapid {@link RapidChannelOptions} onto rpc's channel hooks. With
   * a meter, every hook is installed so subscriptions and refusals count;
   * without one only the app's own hooks are wired.
   */
  private __adaptChannel(
    name: string,
    opts: RapidChannelOptions,
  ): ChannelOptions<SocketData> {
    const conn = (data: SocketData | undefined): SOCKETConnection => ({
      id: data?.connectionId ?? 'unknown',
      query: data?.query ?? {},
      headers: data?.headers ?? new Headers(),
    });
    const meter = this._app.meter;
    return {
      ...(opts.authorize || meter
        ? {
          authorize: async (c) => {
            const ok = opts.authorize
              ? await opts.authorize(conn(c.ws.data))
              : true;
            if (!ok) meter?.subscription(name, 'refused');
            return ok;
          },
        }
        : {}),
      ...(opts.onSubscribe || meter
        ? {
          onSubscribe: async (c) => {
            meter?.subscription(name, 'subscribed');
            await opts.onSubscribe?.(conn(c.ws.data));
          },
        }
        : {}),
      ...(opts.onUnsubscribe || meter
        ? {
          onUnsubscribe: async (c) => {
            meter?.subscription(name, 'unsubscribed');
            await opts.onUnsubscribe?.(conn(c.ws.data));
          },
        }
        : {}),
    };
  }

  /** Whether a websocket/rpc listener is mounted (channels + commands need it). */
  public get hasSocketListener(): boolean {
    return this.__rpc !== undefined;
  }

  /** Declare a channel on the live rpc server (post-start app.channel()). */
  public declareChannel(name: string, opts: RapidChannelOptions): void {
    this.__rpc?.channel(name, this.__adaptChannel(name, opts));
  }

  /** Server-initiated publish; no-op until the socket listener is up. */
  public publish(channel: string, data: unknown): Promise<void> {
    if (this.__rpc === undefined) return Promise.resolve();
    this._app.meter?.published(channel);
    return this.__rpc.publish(channel, data);
  }

  public async stop(drainMs = 0): Promise<void> {
    const server = this.__server;
    this.__server = undefined;
    this.__rpc = undefined;
    if (server === undefined) return;
    // `drainMs > 0` (a configured graceful window): drain in-flight requests
    // for up to `drainMs`; Bun and Node then force-close the rest, Deno has
    // no force-close and lets them run on. `drainMs === 0`: no window.
    if (drainMs > 0) await server.stop(true, drainMs);
    else await server.stop(false);
  }

  /**
   * The fetch handler: one `Request` in, one `Response` out, no socket
   * involved. {@link listen} feeds it from the WebServer;
   * `Application.fetch()` feeds it directly (Workers, `Deno.serve`,
   * `Bun.serve`, in-process tests). Requires {@link prepare}.
   */
  public handle(
    request: Request,
    remoteAddress: string | null,
    waitUntil?: RapidApplicationFetchInfo['waitUntil'],
  ): Response | Promise<Response> {
    if (!this.__prepared) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'HTTPTransport.handle() called before prepare()',
      });
    }
    const started = performance.now();
    const rawMethod = request.method;
    const method = (rawMethod === 'GET' || rawMethod === 'POST' ||
        rawMethod === 'PUT' || rawMethod === 'DELETE' ||
        rawMethod === 'PATCH' || rawMethod === 'HEAD' ||
        rawMethod === 'OPTIONS'
      ? rawMethod
      : rawMethod.trim().toUpperCase()) as HTTPMethod;

    // Fast ASCII pathname extraction with automatic WHATWG `new URL` fallback
    // for dot-segments, percent-escapes, backslashes, or non-ASCII chars.
    const api = this._app.apiSurface;
    const uiEnabled = this._app.uiEnabled;
    const needsSurface = api !== undefined || !uiEnabled;
    let urlObj: URL | undefined;
    let rawPathname = needsSurface
      ? (urlObj = new URL(request.url)).pathname
      : fastPathname(request.url);

    // Trailing slash (ignored by default): strip it so `/users/` routes as
    // `/users`; the root `/` is left alone. Applied BEFORE version
    // resolution so a `path`-mode version segment and static prefixes see
    // the canonical form. (The router is slash-insensitive regardless.)
    if (
      this.__ignoreTrailingSlash &&
      rawPathname.length > 1 &&
      rawPathname.charCodeAt(rawPathname.length - 1) === 0x2f /* / */
    ) {
      rawPathname = rawPathname.slice(0, -1);
    }

    // The SURFACE (server.api hosts/prefix, ui.enabled) — decided before
    // version resolution so the api prefix comes off first:
    // `/api/v1/users` → api → `/v1/users` → v1 → `/users`. The common
    // no-api / ui-on app skips the resolver entirely.
    const resolved = needsSurface
      ? resolveSurface(
        requestHostname(
          urlObj!,
          request.headers,
          this.__trustProxy,
          api?.trustForwardedHost === true,
        ),
        rawPathname,
        api,
        uiEnabled,
      )
      : undefined;
    const surface = resolved?.surface ?? 'ui';
    if (resolved !== undefined) rawPathname = resolved.pathname;

    // Version + the pathname to route on, per the configured mode
    // (header/accept/path). Skipped when the app has no versioned routes,
    // no default version, and is not in path mode.
    let version: string | undefined;
    let pathname: string;
    if (this.__needsVersion) {
      const rv = resolveVersion(
        request.headers,
        rawPathname,
        this.__versioning,
      );
      version = rv.version;
      pathname = rv.pathname;
    } else {
      pathname = rawPathname;
    }

    const match = this.__router.find(method, pathname, version);
    // Each surface hides what the other owns: UI infrastructure and
    // `uiOnly` routes from the api surface, `apiOnly` routes from the ui
    // surface — so an onlyApi()-scoped middleware cannot be bypassed via
    // the un-prefixed URL. Cleared BEFORE the chain is chosen, so no route
    // middleware runs (no 401 revealing a 404) and the 404 is
    // byte-identical to a missing URL.
    const matchedRoute = match !== undefined ? match.middlewares[0] : undefined;
    const route = matchedRoute !== undefined &&
        (surface === 'ui'
          ? !this.__hiddenOnUi(matchedRoute.entry)
          : !this.__hiddenOnApi(matchedRoute.entry))
      ? matchedRoute
      : undefined;

    const requestIdHeader = this.__requestIdHeader;
    const ctx = new HTTPContext<S>(this._app, {
      request,
      remoteAddress: remoteAddress ?? '',
      method,
      surface,
      basePath: resolved?.basePath ?? '',
      path: pathname,
      params: route !== undefined && route.hasParams
        ? match!.params
        : EMPTY_PARAMS,
      // Matched route PATTERN as identity (low cardinality); the raw
      // pathname only when nothing matched.
      action: route !== undefined ? route.action : `${method} ${pathname}`,
      matched: route !== undefined,
      template: route?.entry.template,
      // The transport knows WHERE to look; the app owns the POLICY.
      requestId: this._app.newRequestId(request.headers.get(requestIdHeader)),
    });
    ctx._waitUntil = waitUntil;

    // Correlation echo at cycle START — every response carries it,
    // including 404s and errors (framework-owned, no middleware needed).
    ctx.setHeader(requestIdHeader, ctx.requestId);
    const echo = this.__requestIdEcho;
    if (echo !== undefined) {
      for (let i = 0; i < echo.length; i++) {
        ctx.setHeader(echo[i]!, ctx.requestId);
      }
    }

    const chain = route !== undefined ? route.chain : this.__composedNoMatch;
    const tracing = this._app.tracer !== undefined;
    return this._invoke(
      ctx,
      chain,
      route !== undefined
        ? () => this.__dispatchMatched(ctx, route)
        : () =>
          this.__dispatchUnmatched(ctx, pathname, version, surface, method),
      tracing ? extract(request.headers) : undefined,
      tracing
        ? {
          'http.request.method': method,
          'http.route': route !== undefined ? route.entry.path : '<unmatched>',
        }
        : undefined,
      this.__finalizeBound,
      started,
    );
  }

  /** Run a matched route handler and apply its return value (fast path in PRODUCTION). */
  private __dispatchMatched(
    ctx: HTTPContext<S>,
    route: PreparedRoute<S>,
  ): void | Promise<void> {
    const entry = route.entry;
    if (route.fast) {
      const returned = entry.handler(ctx);
      if (isThenable(returned)) {
        return returned.then((reply) =>
          this.__applyFast(ctx, checkReturned(reply, ctx))
        );
      }
      this.__applyFast(ctx, checkReturned(returned, ctx));
      return;
    }
    // A notice flash the request carries is verified (an async HMAC)
    // before the handler, so the sync representer can show it; the
    // second pass finds it verified and goes on.
    if (entry.template !== undefined) {
      const verifying = verifyNoticeFlash(ctx);
      if (verifying !== undefined) {
        return verifying.then(() => this.__dispatchMatched(ctx, route));
      }
    }

    const plan = route.plan;
    if (plan !== undefined) {
      // Composed pages are personal by construction (parts are judged
      // for THIS caller) and never shared-cacheable.
      ctx.setHeader('cache-control', 'private, no-store');
      const select = selectParts(plan, new URL(ctx.url).searchParams);
      // `?parts=`: the follow-up fetch — the named parts alone, no
      // page handler.
      if (select !== undefined) {
        return this.__composeOnly(ctx, entry, plan, select);
      }
    }
    // A cached route runs its handler through the store — AFTER the
    // chain (so after `access`), BEFORE representation (data is what
    // is kept; each request still renders its own face).
    const returned = runHandler(ctx, this._app, entry);
    const apply = (reply: RapidContextResponse | void) =>
      plan !== undefined
        ? this.__applyComposed(ctx, entry, plan, checkReturned(reply, ctx))
        : this.__applyReply(ctx, entry, checkReturned(reply, ctx));
    return isThenable(returned) ? returned.then(apply) : apply(returned);
  }

  /** Fast-path reply commit for PRODUCTION routes with no template/compose/cache. */
  private __applyFast(
    ctx: HTTPContext<S>,
    returned: RapidContextResponse | void,
  ): void {
    if (returned === undefined || ctx.response !== null) {
      if (
        returned != null && isStreamBody(returned.content) &&
        ctx.response?.content !== returned.content
      ) {
        toReadableStream(returned.content).cancel().catch(() => {});
      }
      return;
    }
    ctx.response = returned;
    flashNotice(returned, ctx);
  }

  /** Run composition parts for a reply and apply the combined result. */
  private __applyComposed(
    ctx: HTTPContext<S>,
    entry: RapidRouteEntry<S>,
    plan: ComposePlan,
    reply: RapidContextResponse | void,
  ): void | Promise<void> {
    const chosen = reply === undefined || reply === null
      ? undefined
      : chosenParts(plan, reply.compose, ctx.action);
    // Chose none: the reply is not a composition this time — no
    // parts run and no `content.parts` is attached, so the page's
    // route can answer its plain resource (an API read).
    if (chosen?.size === 0) return this.__applyReply(ctx, entry, reply);
    return this.__composable(reply, ctx)
      ? this.__compose(ctx, entry, plan, undefined, chosen).then((parts) =>
        this.__applyReply(ctx, entry, reply, parts)
      )
      : this.__applyReply(ctx, entry, reply);
  }

  /** Commit a handler reply onto `ctx` (with optional parts and template representation). */
  private __commitReply(
    ctx: HTTPContext<S>,
    entry: RapidRouteEntry<S>,
    returned: RapidContextResponse | null,
    parts?: Record<string, RapidComposeSlot>,
  ): void {
    // The parts join the reply AFTER the response-contract check
    // (which judges the handler's own data) and BEFORE representation
    // (the template reads `content.parts`).
    const reply = returned !== null && parts !== undefined
      ? {
        ...returned,
        content: {
          ...(returned.content as Record<string, unknown>),
          parts,
        },
      }
      : returned;
    // The representer copies the reply's headers into a `Headers`, which
    // throws a bare TypeError for what `assertHeader` names.
    if (
      entry.template !== undefined && reply?.headers !== undefined &&
      !(reply.headers instanceof Headers)
    ) {
      for (const [name, value] of Object.entries(reply.headers)) {
        assertHeader(name, value);
      }
    }
    // A templated route is represented on EITHER surface — the api
    // surface's row of the decision table is JSON, always.
    ctx.response = reply !== null && entry.template !== undefined
      ? represent(reply, entry.template, ctx)
      : reply;
    // A notice beside a redirect, templated route or not, rides the
    // flash cookie — read off the reply as returned, since a swap's
    // representation trades the redirect for a header.
    if (reply !== null) flashNotice(reply, ctx);
  }

  /** Full reply-application path (DEV contract checks, templates, composed parts). */
  private __applyReply(
    ctx: HTTPContext<S>,
    entry: RapidRouteEntry<S>,
    returned: RapidContextResponse | void,
    parts?: Record<string, RapidComposeSlot>,
  ): void | Promise<void> {
    if (returned === undefined || ctx.response !== null) {
      // A reply nobody will send — `timeout()` already answered, or the
      // response was set another way. A stream it carries is released,
      // or a `ctx.serve()` file handle stays open.
      if (
        returned != null && isStreamBody(returned.content) &&
        ctx.response?.content !== returned.content
      ) {
        toReadableStream(returned.content).cancel().catch(() => {});
      }
      return;
    }
    if (this._app.mode === 'DEVELOPMENT') {
      if (
        entry.openapi?.paging === true &&
        returned !== null && returned.paging === undefined &&
        returned.redirect === undefined
      ) {
        this._app.log.warn(
          'route is documented as paged but its reply set no `paging` — the documented headers will not be sent',
          { action: ctx.action, requestId: ctx.requestId },
        );
      }
      const declared = bodyOf(
        responseFor(entry.openapi?.response, ctx.surface),
      );
      const success = returned === null || returned.status === undefined ||
        (returned.status >= 200 && returned.status < 400);
      // A named reply kind: the success reply must be of that kind.
      if (
        isResponseKind(declared) && success && !replyIsKind(declared, returned)
      ) {
        throw responseContractError(
          ctx.action,
          new Error(`the route declares response: '${declared}'`),
        );
      }
      const schema = isResponseKind(declared) ? undefined : declared;
      if (
        schema?.parse !== undefined && returned !== null &&
        returned.redirect === undefined &&
        (returned.status === undefined ||
          (returned.status >= 200 && returned.status < 300)) &&
        !(returned.content instanceof Uint8Array) &&
        !isStreamBody(returned.content)
      ) {
        let parsed: unknown;
        try {
          parsed = schema.parse(returned.content);
        } catch (cause) {
          throw responseContractError(ctx.action, cause);
        }
        if (
          parsed !== null && typeof parsed === 'object' &&
          typeof (parsed as { then?: unknown }).then === 'function'
        ) {
          return (parsed as Promise<unknown>).then(
            () => this.__commitReply(ctx, entry, returned, parts),
            (cause) => {
              throw responseContractError(ctx.action, cause);
            },
          );
        }
      }
    }
    this.__commitReply(ctx, entry, returned, parts);
  }

  /** Unmatched-route dispatch: static mounts, 405 / generic OPTIONS, or 404. */
  private async __dispatchUnmatched(
    ctx: HTTPContext<S>,
    pathname: string,
    version: string | undefined,
    surface: 'ui' | 'api',
    method: HTTPMethod,
  ): Promise<void> {
    // A catch-all middleware still wins (preserve the old `??=`).
    if (ctx.response !== null) return;
    // Config-driven static (`server.static`) serves HERE — on route
    // miss, before the 404 — so routes always win a collision, every
    // outer middleware has already run, and routed requests never
    // pay a stat(). Entries try in declaration order. UI surface
    // only: assets are the UI's, an API host has none.
    const mounts = this._app.staticMounts;
    if (
      mounts.length > 0 && surface === 'ui' &&
      (method === 'GET' || method === 'HEAD')
    ) {
      const meter = this._app.meter;
      for (const mount of mounts) {
        if (await serveStaticFile(ctx, mount)) {
          mark(ctx, STATIC_SERVED, mount.prefix);
          meter?.static(
            ctx.status === 304
              ? 'not_modified'
              : ctx.status === 206
              ? 'range'
              : ctx.status === 416
              ? 'unsatisfiable'
              : 'hit',
          );
          return;
        }
      }
      meter?.static('miss');
    }
    // 405 / generic OPTIONS: the PATH exists under other methods. Gated
    // by server.methodNotAllowed (off → a wrong method is a plain 404,
    // hiding the path's existence). One radrouter walk, miss-path only.
    // On the api surface the routes hidden there don't count — or the
    // Allow header would reveal the page the 404 just denied. A path with
    // a `gate` is a 405 either way, once the gate has let the request in.
    if (this.__methodNotAllowed || this.__gated) {
      const served = this.__router.allowedMethods(pathname, version)
        .flatMap((m) => {
          const e = this.__router.find(m, pathname, version)
            ?.middlewares[0]?.entry;
          return e !== undefined &&
              (surface === 'api'
                ? !this.__hiddenOnApi(e)
                : !this.__hiddenOnUi(e))
            ? [{ method: m, gate: e.gate }]
            : [];
        });
      const gate = served.find((e) => e.gate !== undefined)?.gate;
      if (gate !== undefined) {
        await gate(
          ctx as unknown as HTTPContext<RapidContextState>,
          () => Promise.resolve(),
        );
      }
      const methods = served.map((e) => e.method);
      if (
        methods.length > 0 && (this.__methodNotAllowed || gate !== undefined)
      ) {
        // We answer OPTIONS ourselves, so advertise it in Allow too.
        const allow = methods.includes('OPTIONS')
          ? methods
          : [...methods, 'OPTIONS'];
        ctx.setHeader('allow', allow.join(', ')); // survives disclosure
        if (method === 'OPTIONS') {
          // 204 is a null-body status — serializeResponse drops the ''
          // body; the accumulated Allow + requestId headers remain.
          ctx.response = { status: 204, content: '' };
          return;
        }
        throw new RapidError('RAPID_METHOD_NOT_ALLOWED', {
          message: 'Method not allowed',
          details: { allow },
        });
      }
    }
    // Nothing matched at all → 404 through the disclosure path (→
    // RapidError.from → app.onError), so the hook can theme it and the
    // body matches every other framework error. Byte-identical default.
    throw new RapidError('RAPID_NOT_FOUND', { message: 'Not found' });
  }

  /**
   * Whether a composed page's handler reply takes parts: a success with
   * object content. A redirect or an error reply goes out as is; a
   * success whose content is not an object cannot carry `parts` and is a
   * server bug.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID on a 2xx with
   *   non-object content.
   */
  private __composable(
    reply: RapidContextResponse | void,
    ctx: HTTPContext<S>,
  ): reply is RapidContextResponse {
    if (reply === undefined || reply === null || ctx.response !== null) {
      return false;
    }
    if (
      reply.redirect !== undefined ||
      (reply.status !== undefined &&
        (reply.status < 200 || reply.status >= 300))
    ) {
      return false;
    }
    const content = reply.content;
    if (
      typeof content !== 'object' || content === null ||
      Array.isArray(content) || content instanceof Uint8Array ||
      isStreamBody(content)
    ) {
      throw new RapidError('RAPID_RESPONSE_INVALID', {
        message:
          `${ctx.action}: a composed page must reply with an object content — the parts are attached to it`,
      });
    }
    return true;
  }

  /** Run a composed page's parts for this request (see `runCompose`). */
  private __compose(
    ctx: HTTPContext<S>,
    entry: RapidRouteEntry<S>,
    plan: ComposePlan,
    select: ReadonlySet<string> | undefined,
    chosen?: ReadonlySet<string>,
  ): Promise<Record<string, RapidComposeSlot>> {
    const ui = this._app.uiOptions;
    // The same decision the representer takes for the page: markup when
    // the page is HTML (a swap, or `prefer: 'html'`), data otherwise. A
    // `?parts=` fetch on the ui surface is always markup — that is what
    // the placeholder asked for.
    const asHtml = ctx.surface !== 'api' && entry.template !== undefined &&
      (select !== undefined || isSwap(ctx, ui) ||
        (entry.template.prefer ?? ui?.prefer ?? 'json') === 'html');
    return runCompose(ctx as unknown as HTTPContext<RapidContextState>, plan, {
      limits: this._app.composeLimits,
      mode: this._app.mode,
      app: this._app as unknown as ComposeRun['app'],
      asHtml,
      ...(select !== undefined ? { select } : {}),
      ...(chosen !== undefined ? { chosen } : {}),
    });
  }

  /** Answer `GET <page>?parts=a,b`: the selected parts, fragments on the ui surface, JSON on the api surface. */
  private async __composeOnly(
    ctx: HTTPContext<S>,
    entry: RapidRouteEntry<S>,
    plan: ComposePlan,
    select: ReadonlySet<string>,
  ): Promise<void> {
    const slots = await this.__compose(ctx, entry, plan, select);
    if (ctx.surface === 'api' || entry.template === undefined) {
      ctx.response = { status: 200, content: { parts: slots } };
      return;
    }
    const ui = this._app.uiOptions;
    ctx.response = {
      status: 200,
      content: partsFragment(slots),
      headers: {
        'content-type': 'text/html; charset=UTF-8',
        vary: [ui?.swapHeader ?? 'rapid-swap', 'Cookie'].join(', '),
      },
    };
  }

  /** Api-only routes do not exist on the ui surface. */
  private __hiddenOnUi(entry: RapidRouteEntry<S>): boolean {
    return entry.apiOnly === true;
  }

  /**
   * The mirror: UI infrastructure (the runtime scripts, the docs page)
   * and `uiOnly` routes do not exist on the api surface. A PAGE is not
   * hidden — the api surface serves it as JSON (see `represent`).
   */
  private __hiddenOnApi(entry: RapidRouteEntry<S>): boolean {
    return entry.uiOnly === true;
  }

  private __finalize(
    ctx: HTTPContext<S>,
    started: number,
    thrown?: RapidError,
  ): Response | Promise<Response> {
    // Reply `cookies` apply right before respond(). SYNC-THROUGH: a plain
    // request (no reply cookies, or only unsigned ones) gets `undefined`
    // back and finalizes fully synchronously; only a SIGNED reply cookie
    // (async HMAC) yields a promise, and only then do we go async.
    //
    // _applyReplyCookies() can THROW (an illegal reply-cookie name reaches
    // serializeCookie) or REJECT (signed variant). finalize runs OUTSIDE the
    // onion's disclose() try, so an unguarded throw here would escape as a raw
    // 500 / unhandled rejection, bypassing the disclosure envelope every other
    // response path gets — catch it and surface it through the same model.
    let signing: void | Promise<void>;
    try {
      signing = ctx._applyReplyCookies();
    } catch (error) {
      return this.__replyFailed(ctx, error, started, thrown);
    }
    if (signing !== undefined) {
      return signing.then(
        () => this.__materialize(ctx, started, thrown),
        (error) => this.__replyFailed(ctx, error, started, thrown),
      );
    }
    return this.__materialize(ctx, started, thrown);
  }

  /** `<ms>ms` since the request arrived — what `headers.responseTime` carries. */
  private __elapsed(started: number): string {
    return `${Math.round(performance.now() - started)}ms`;
  }

  /**
   * A reply that could not be finalized (a reply cookie, or a respond() /
   * serialization throw) takes the error path a thrown error takes. When
   * that path already ran, the hook is not asked again: its reply could not
   * be sent, so the default envelope goes out.
   */
  private __replyFailed(
    ctx: HTTPContext<S>,
    error: unknown,
    started: number,
    thrown: RapidError | undefined,
  ): Response | Promise<Response> {
    // A middleware froze the context early: nothing can replace the reply.
    if (ctx.responded) return this.__errorResponse(ctx, error, started);
    const err = error instanceof RapidError
      ? error
      : new RapidError('RAPID_RESPONSE_INVALID', {
        message: `${ctx.action}: the reply could not be sent`,
        debug: {
          message: error instanceof Error ? error.message : String(error),
        },
        cause: error instanceof Error ? error : undefined,
      });
    if (thrown === undefined) {
      const disclosed = this._disclose(ctx, err);
      return disclosed instanceof Promise
        ? disclosed.then((sent) => this.__finalize(ctx, started, sent))
        : this.__finalize(ctx, started, disclosed);
    }
    this._app.log.error('response finalization failed', {
      requestId: ctx.requestId,
      code: err.code,
      stack: err.stack,
    });
    this._applyEnvelope(ctx, thrown);
    let response: Response;
    try {
      response = this.__send(ctx, started);
    } catch (again) {
      return this.__errorResponse(ctx, again, started);
    }
    if (ctx.hasPendingCleanup) ctx.cleanup().catch(() => {});
    return response;
  }

  /** Stamp the response time, last before the headers leave, and respond. */
  private __send(ctx: HTTPContext<S>, started: number): Response {
    if (this.__responseTimeHeader !== false && !ctx.responded) {
      ctx.setHeader(this.__responseTimeHeader, this.__elapsed(started));
    }
    return ctx.respond();
  }

  /**
   * Build the disclosure `Response` for a failure nothing else can answer,
   * in the same model the onion uses. Seeds from `ctx.responseHeaders` so headers already accumulated
   * (a queued `Set-Cookie`, CORS/security headers) survive — the success path
   * keeps them, so the error path must too.
   */
  private __errorResponse(
    ctx: HTTPContext<S>,
    error: unknown,
    started: number,
  ): Response {
    const err = RapidError.from(error);
    ctx._failure = err;
    this._app.log.error('response finalization failed', {
      requestId: ctx.requestId,
      code: err.code,
      stack: err.stack,
    });
    const payload = err.payload(this._app.mode);
    // The error path cleans up like __materialize does — a multipart
    // parse may have written temp files before the finalize-time
    // failure, and skipping the sweep here leaks them per request
    // (cleanup drains its file list, so reaching both paths is safe).
    if (ctx.hasPendingCleanup) ctx.cleanup().catch(() => {});
    const headers = ctx.responseHeaders;
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    headers.delete('content-encoding');
    headers.set(this.__requestIdHeader, ctx.requestId);
    if (this.__responseTimeHeader !== false) {
      headers.set(this.__responseTimeHeader, this.__elapsed(started));
    }
    return new Response(
      JSON.stringify(
        typeof payload === 'object' && payload !== null
          ? { ...payload, requestId: ctx.requestId }
          : { message: payload, requestId: ctx.requestId },
      ),
      { status: err.status, headers },
    );
  }

  /** The respond() + cleanup half of finalize, sync-through (see above). */
  private __materialize(
    ctx: HTTPContext<S>,
    started: number,
    thrown: RapidError | undefined,
  ): Response | Promise<Response> {
    const early = ctx.responded;
    let response: Response;
    try {
      response = this.__send(ctx, started);
    } catch (error) {
      // Must NOT escape into the WebServer as a raw handler rejection.
      if (early) {
        response = this.__errorResponse(ctx, error, started);
      } else {
        ctx._reopen();
        return this.__replyFailed(ctx, error, started, thrown);
      }
    }
    // Cleanup (settle a still-in-flight body parse, unlink upload temp files)
    // runs AFTER the response — and must NOT delay it, as the client gains
    // nothing from waiting on `unlink()`s. Nothing to clean → return
    // synchronously; otherwise do not wait for it (`cleanup()` logs its own
    // per-file failures) so the
    // response flushes immediately. Upload temp files live only on
    // Deno/Bun/Node, where a background task settles fine, and `app.stop()`
    // removes the owned upload dir regardless.
    if (ctx.hasPendingCleanup) ctx.cleanup().catch(() => {});
    return response;
  }
}
