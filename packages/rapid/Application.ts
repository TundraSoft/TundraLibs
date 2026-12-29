import { ambient } from '@tundralibs/ambient';
import {
  ensureDir,
  makeTempDirSync,
  readFileSync,
  remove,
  removeSync,
  statSync,
} from '@tundralibs/compat/file';
import { Slogger, SyslogSeverities } from '@tundralibs/slogger';
import {
  exit,
  isBrowser,
  isWorkers,
  onSignal,
  unrefTimer,
} from '@tundralibs/compat/runtime';
import {
  type IdGenerator,
  randomIdGenerator,
  type SpanExporter,
  Tracer,
  type TracerOptions,
} from '@tundralibs/tracer';
import {
  Config,
  type ConfigType,
  type EventOptionKeys,
  loadConfig,
  Options,
} from '@tundralibs/utils';
import type { HTTPMethod } from '@tundralibs/compat/http';
import type {
  ServerMetrics,
  WebSocketHandler,
} from '@tundralibs/compat/webserver';
import type { PubSubAdapter } from '@tundralibs/rpc';
import { ulid } from '@tundralibs/id';
import {
  Doctor,
  type DoctorContainer,
  setContainerProvider,
} from '@tundralibs/doctor';
import { RapidError } from './errors/mod.ts';
import { middlewareUsesStateKey } from './middlewares/stateKeyGuard.ts';
import { HTTPTransport } from './transports/HTTPTransport.ts';
import {
  accessGuard,
  type ApiSurface,
  assertAccess,
  assertBindable,
  assertBoundParams,
  assertMiddlewareList,
  assertRouteCache,
  authPrelude,
  buildExporter,
  buildInvoker,
  buildState,
  COMPOSE_DEFAULTS,
  type ComposeLimits,
  type ComposePlan,
  createRequestIdSequence,
  currentContainer,
  describeCache,
  djb2,
  errorMapping,
  ifNoneMatch,
  invalidateRoute,
  isTemplate,
  joinPaths,
  mergeOptions,
  Meter,
  normalizeApiSurface,
  normalizeRouteTemplate,
  normalizeStaticConfig,
  pathSlug,
  planCompose,
  splitChain,
  type StaticMount,
} from './utils/mod.ts';
import type { StateDefaults } from './utils/stateDefaults.ts';
import { unknownConfigKeys } from './utils/configKeys.ts';
import {
  assertRouteResponse,
  routesWithoutResponse,
} from './utils/routeResponse.ts';
import {
  isAbsolute as _pathIsAbsolute,
  join as joinPath,
  SEPARATOR as PATH_SEPARATOR,
} from '@tundralibs/compat/path';
import type {
  RapidAccessLogOptions,
  RapidAccessReportRow,
  RapidApplicationEvents,
  RapidApplicationFactoryOptions,
  RapidApplicationFetchInfo,
  RapidApplicationOptions,
  RapidApplicationSocketData,
  RapidAuthBinding,
  RapidBinder,
  RapidBoundHandler,
  RapidBoundRouteOptions,
  RapidBoundSocketOptions,
  RapidCacheStore,
  RapidChannelOptions,
  RapidClusterSnapshot,
  RapidContextState,
  RapidErrorHandler,
  RapidErrorMapper,
  RapidFinishHook,
  RapidHTTPHandler,
  RapidHTTPMiddleware,
  RapidMiddleware,
  RapidRouteEntry,
  RapidRouteGroup,
  RapidRouteGroupOptions,
  RapidRouteOptions,
  RapidSocketEntry,
  RapidSOCKETHandler,
  RapidSOCKETMiddleware,
  RapidSocketOptions,
  RapidUiConfigOptions,
  RapidUiOptions,
  RapidUiTemplateOptions,
} from './types/mod.ts';

/** What an unknown application option is reported as, in either mode. */
const unknownKeysMessage = (keys: readonly string[]): string =>
  `unknown application option${keys.length === 1 ? '' : 's'}: ${
    keys.join(', ')
  } — check the spelling; a setting of your own belongs in its own config file, read through app.config`;

/**
 * Adopted correlation ids are ATTACKER-CONTROLLED: cap the length and
 * restrict the charset (log-injection guard). Anything failing this is
 * discarded and a fresh id is minted instead. The SAME guard is applied to
 * the output of a user-supplied {@link Application.requestIdGenerator},
 * since a minted id is echoed as a response header and written to logs.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * The default request-id generator: ONE shared sequence per process or
 * isolate, so the counter is monotonic across the whole app. No crypto per id
 * and ~10x cheaper than a ULID (a correlation id never needed a CSPRNG);
 * the format `server_id·startup_time·counter` even identifies the minting
 * instance. Built on the first id, not at import: see
 * {@link createRequestIdSequence}.
 */
let defaultSequence: (() => string) | undefined;
const DEFAULT_REQUEST_ID_GENERATOR = (): string =>
  (defaultSequence ??= createRequestIdSequence())();

/** The process-wide generator — see {@link Application.requestIdGenerator}. */
let requestIdGenerator: () => string = DEFAULT_REQUEST_ID_GENERATOR;
/** Whether an id of {@link requestIdGenerator} has passed {@link mintChecked}. */
let requestIdChecked = true;

/**
 * One id from `fn`, held to {@link SAFE_REQUEST_ID}.
 *
 * @throws {RapidError} RAPID_CONFIG when `fn` throws or its id is not safe.
 */
const mintChecked = (fn: () => string): string => {
  let sample: unknown;
  try {
    sample = fn();
  } catch (cause) {
    throw new RapidError('RAPID_CONFIG', {
      message: 'requestIdGenerator threw when called',
      details: { key: 'requestIdGenerator' },
      cause: cause instanceof Error ? cause : undefined,
    });
  }
  if (typeof sample !== 'string' || !SAFE_REQUEST_ID.test(sample)) {
    throw new RapidError('RAPID_CONFIG', {
      message:
        'requestIdGenerator must return a non-empty string of at most 64 chars from [A-Za-z0-9._-]',
      details: {
        key: 'requestIdGenerator',
        sample: typeof sample === 'string' ? sample : typeof sample,
      },
    });
  }
  return sample;
};

/** The next id; on Workers the first is checked here, not in the setter. */
const mintRequestId = (): string => {
  if (requestIdChecked) return requestIdGenerator();
  const id = mintChecked(requestIdGenerator);
  requestIdChecked = true;
  return id;
};

/**
 * The brand {@link Application.initialize} hands the private constructor.
 * A direct `new Application(...)` (a JS consumer reaching past the private
 * modifier) lacks it and is rejected — so `initialize` is the single,
 * runtime-enforced way in.
 */
const INIT_BRAND: unique symbol = Symbol('rapid.application.init');

/** The signals `shutdownSignals` accepts — compat's `Signal`. */
const SIGNALS: readonly string[] = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];

/**
 * The closed key sets `__configureUi` validates the DATA half against —
 * a YAML `ui:` bag reaches it uncheckable by TS, and an unknown key
 * silently no-oping (or a code-half name booting clean then 500ing at
 * render) breaks the "config fails as loudly as code" contract.
 */
const UI_DATA_KEYS = new Set([
  'enabled',
  'runtimePath',
  'live',
  'history',
  'prefer',
  'csrfCookie',
  'swapHeader',
  'swapUnless',
  'redirectHeader',
  'noticeHeader',
  'noticeCookie',
  'compose',
]);
/** RFC 9110 token — the legal shape of a header name. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/**
 * A tracer smoke-tests its id generator as it is built, and Workers refuses
 * random values at global scope: that one call gets fixed ids. An app's own
 * generator keeps the test, on Workers with the first span: ids a collector
 * would drop are refused, as the tracer refuses them.
 */
/** A W3C trace or span id: lowercase hex of `length`, not all zero. */
const isTraceHex = (id: unknown, length: number): boolean =>
  typeof id === 'string' && id.length === length &&
  /^[0-9a-f]+$/.test(id) && !/^0+$/.test(id);
const buildTracer = (options: TracerOptions): Tracer => {
  const own = options.idGenerator;
  const callable = typeof own?.traceId === 'function' &&
    typeof own.spanId === 'function';
  // A malformed one is refused by its shape, without a call.
  if (own !== undefined && !(isWorkers && callable)) return new Tracer(options);
  let built = false;
  let tested = own === undefined;
  const source = (): IdGenerator => {
    if (!tested && own !== undefined) {
      if (!isTraceHex(own.traceId(), 32) || !isTraceHex(own.spanId(), 16)) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            'tracer.idGenerator must return 32 and 16 lowercase hex characters, not all zero',
          details: { key: 'tracer.idGenerator' },
        });
      }
      tested = true;
    }
    return own ?? randomIdGenerator;
  };
  const tracer = new Tracer({
    ...options,
    idGenerator: {
      traceId: () => built ? source().traceId() : '1'.repeat(32),
      spanId: () => built ? source().spanId() : '1'.repeat(16),
    },
  });
  built = true;
  return tracer;
};

/** Whether ambient can open a request scope on this runtime. */
const hasAsyncContext = (): boolean => {
  try {
    ambient.run({}, () => {});
    return true;
  } catch {
    return false;
  }
};

/** The metric families `server.metrics` may switch (see RapidApplicationMetricsOptions). */
const METRIC_FAMILIES = new Set([
  'requests',
  'errors',
  'sockets',
  'middleware',
  'bodies',
  'ui',
  'cache',
]);

/** `logger.access`, resolved once: the skip sets built, `slow` in ms. */
export type ResolvedAccessLog = {
  enabled: boolean;
  skipExact: ReadonlySet<string>;
  skipPrefixes: readonly string[];
  slowMs: number | undefined;
  client: boolean;
};

/**
 * @throws {RapidError} RAPID_CONFIG when a `skip` entry is not an absolute
 *   path, or `slow` is not a positive number of seconds.
 */
function resolveAccessLog(
  options: RapidAccessLogOptions | undefined,
): ResolvedAccessLog {
  const skipExact = new Set<string>();
  const skipPrefixes: string[] = [];
  for (const entry of options?.skip ?? []) {
    if (typeof entry !== 'string' || !entry.startsWith('/')) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `logger.access.skip entries must be absolute paths, exact or '<prefix>/*' (got '${entry}')`,
        details: { key: 'logger.access.skip', value: entry },
      });
    }
    if (entry.endsWith('/*')) skipPrefixes.push(entry.slice(0, -1));
    else skipExact.add(entry);
  }
  const slow = options?.slow;
  if (slow !== undefined && (!Number.isFinite(slow) || slow <= 0)) {
    throw new RapidError('RAPID_CONFIG', {
      message: 'logger.access.slow must be a positive number of seconds',
      details: { key: 'logger.access.slow', value: slow },
    });
  }
  return {
    enabled: options?.enabled !== false,
    skipExact,
    skipPrefixes,
    slowMs: slow === undefined ? undefined : slow * 1000,
    client: options?.client === true,
  };
}
const UI_CODE_KEYS = new Set([
  'core',
  'layout',
  'view',
  'errorTemplate',
  'errorTemplates',
  'assets',
]);

/**
 * The rAPId application class. The constructor is PRIVATE — build every app
 * through the async {@link Application.initialize} factory, which takes either
 * plain options (programmatic) or a config directory (config-driven, sourcing
 * options from the `Application` set). This makes construction uniform and
 * un-skippable, so an app never silently misses its config.
 */
export class Application<S extends RapidContextState = RapidContextState>
  extends Options<RapidApplicationOptions, RapidApplicationEvents> {
  /**
   * The state template — captured once. Under SHARE this IS the
   * instance every context receives; under CLONE/PROTOTYPE it is the
   * template copies/prototypes are made from.
   */
  protected readonly _state: S;

  /**
   * The application's configuration (utils `ConfigType`) — a read-only
   * accessor, safe to expose to request scope
   * (`ctx.app.config.get('database.host')`). From a config directory:
   * env-interpolated, set names LOWERCASED at load. From programmatic
   * `initialize`: its `config` record as given. ALWAYS present: empty
   * when neither supplied one. NOT the options reader — see
   * {@link option}.
   */
  public readonly config: ConfigType;

  /**
   * The application logger — ALWAYS present. Contexts expose it as
   * `this._log`; the framework logs its own lifecycle through it. The
   * `contextProvider` is framework-owned: the ambient invocation bag
   * plus live trace identity when tracing is enabled.
   */
  public readonly log: Slogger;
  /** The resolved `logger.access` policy the transports consult per invocation. */
  public readonly _accessLog: ResolvedAccessLog;

  /**
   * The tracer, when `tracer` options are configured. Exposed readonly
   * primarily for the transports (server spans, propagation).
   */
  protected readonly _tracer?: Tracer;

  /** The tracer's exporter, flushed after each {@link fetch}. */
  private readonly __exporter?: SpanExporter;
  /** The missing-`waitUntil` warning is logged once. */
  private __warnedNoWaitUntil = false;

  /** App-level UNIVERSAL middleware, in registration order. */
  private readonly __middleware: RapidMiddleware[] = [];
  /** Middleware that runs BEFORE the auth binding's `authenticate` (see {@link preAuth}). */
  private readonly __preAuth: RapidMiddleware[] = [];
  /** The auth binding (see {@link auth}); `undefined` until bound. */
  private __auth?: RapidAuthBinding;
  /** The DEVELOPMENT access summary is logged once per boot. */
  private __accessSummarised = false;
  /** The cache store (see {@link cache}); `undefined` until bound. */
  private __cache?: RapidCacheStore;
  /** The names {@link invalidateCache} already warned about. */
  private readonly __unknownCached = new Set<string>();
  /** The pub/sub adapter (see {@link pubsub}); `undefined` until bound. */
  private __pubsub?: PubSubAdapter;
  /** Set by {@link websocket}: the socket is served by a server the app does not own. */
  private __externalSocket = false;
  /** Each composed route's resolved parts — planned at boot, read per request by the transport. */
  private readonly __composePlans = new WeakMap<
    RapidRouteEntry<S>,
    ComposePlan
  >();
  /** Registered routes (express-style paths), in registration order. */
  private readonly __routes: RapidRouteEntry<S>[] = [];
  /** Actions served inside a route; see {@link _declareAction}. */
  private readonly __innerActions: RapidAccessReportRow[] = [];
  private readonly __socketCommands: Map<string, RapidSocketEntry<S>> =
    new Map();

  private __instanceId?: string;
  private __cluster?: RapidClusterSnapshot;
  private readonly __channels = new Map<string, RapidChannelOptions>();
  private __http?: HTTPTransport<S>;
  /**
   * This app's DI container — a child of the global `Doctor` that reads
   * its registrations but holds its own instances, so two apps in one
   * process never share an instance. Pinned on each request's
   * ambient bag (see {@link Application.container}) so a handler's
   * `inject()` resolves here.
   */
  private readonly __container: DoctorContainer = Doctor.createContainer();
  /** The optional per-request error hook (see {@link onError}). */
  private __onError?: RapidErrorHandler<S>;
  /** The app's one error mapper (see {@link mapError}). */
  private __mapError?: RapidErrorMapper<S>;
  private readonly __stopHooks: (() => void | Promise<void>)[] = [];
  /** The {@link onFinish} hooks, in order — run by the transports. */
  public readonly _finishHooks: RapidFinishHook<S>[] = [];
  /** What {@link onFinish} hooks left running — {@link stop} waits for it. */
  private readonly __finishWork: Set<Promise<void>> = new Set();
  /** `server.static` normalized to ordered mounts (empty = none). */
  private __staticMounts: readonly StaticMount[] = [];
  /** `server.api`, normalised at construction; `undefined` = no api surface. */
  private __apiSurface?: ApiSurface;
  /** Options the app does not have, still to be warned about in PRODUCTION. */
  private __unknownKeys: string[] = [];
  /** `server.requireResponse` passed, or PRODUCTION already warned. */
  private __responsesChecked = false;
  /** The in-progress `start()`, unless a later `stop()` is waiting for it. */
  private __starting?: Promise<this>;
  /** The in-progress `stop()`, so a concurrent second call joins it. */
  private __stopping?: Promise<this>;
  /**
   * `view.asset()`'s lazy version cache: URL path → content hash (djb2),
   * plus the mtime it was computed at (DEVELOPMENT re-checks it so a
   * changed file re-hashes; PRODUCTION caches forever).
   */
  private readonly __assetVersions = new Map<
    string,
    { version: string; mtimeMs: number }
  >();

  /** The app.ui() configuration (see {@link ui}); frozen once set. */
  private __ui?: Readonly<
    & RapidUiConfigOptions
    & Omit<RapidUiTemplateOptions, 'errorTemplate'>
    & { enabled: boolean; runtimePath: string }
  >;
  private readonly __meter?: Meter;
  /**
   * The upload temp dir THIS instance created (`uploads.path` left
   * unset) — `undefined` when the caller supplied their own path, which
   * this instance does not own and must not remove.
   */
  private readonly __ownedUploadPath?: string;
  /**
   * Lifecycle truth — never inferred from transport presence (the first
   * `fetch()` builds one without starting the app).
   */
  private __started = false;
  /** Set by `stop()`; `fetch()` refuses to rebuild a transport on a torn-down app. */
  private __stopped = false;
  /** Detaches for the bound `shutdownSignals`. */
  private readonly __signalDetach: (() => void)[] = [];
  /** Whether the {@link onStop} hooks have run: such an app cannot serve again. */
  private __stopHooksRan = false;

  /** The resolved `mode` — steers error disclosure and log defaults. */
  get mode(): 'DEVELOPMENT' | 'PRODUCTION' {
    return this.option('mode') ?? 'PRODUCTION';
  }

  /**
   * The request-id generator every app in this process mints correlation
   * ids with (static: the id is a process-wide concern, shared by every
   * `Application`). Defaults to a shared `sequenceID()` — no crypto per id,
   * monotonic, ~10x cheaper than a ULID. Swap it for sortable ULIDs, nanoIDs,
   * or your own scheme:
   *
   * ```ts ignore
   * import { ulid } from '@tundralibs/id';
   * Application.requestIdGenerator = ulid;
   * ```
   *
   * The setter BLIND-CALLS the generator once and validates the result, so
   * a misconfigured generator fails at assignment, not on the first
   * request: the output must be a string, non-empty, and pass the same
   * charset/length guard applied to inbound ids (the id is echoed as a
   * header and logged). Read by {@link newRequestId}.
   *
   * On Cloudflare Workers the setter does not call it: Workers refuses
   * random values at global scope, where it is usually set. The first id it
   * mints for a request is checked instead, and `fetch()` throws the same
   * error until one passes.
   *
   * @throws {RapidError} RAPID_CONFIG when `fn` is not a function or, except
   *   on Workers, throws when called or returns something other than a safe
   *   non-empty string.
   */
  public static get requestIdGenerator(): () => string {
    return requestIdGenerator;
  }

  public static set requestIdGenerator(fn: () => string) {
    if (typeof fn !== 'function') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'requestIdGenerator must be a function returning a string',
        details: { key: 'requestIdGenerator' },
      });
    }
    if (!isWorkers) mintChecked(fn);
    requestIdChecked = !isWorkers;
    requestIdGenerator = fn;
  }

  /**
   * The ONE way to make an `Application` — the constructor is private, so
   * every app is built correctly here (and cannot silently skip config).
   * Two shapes:
   *
   * - **Config-driven** — a directory path (or {@link RapidApplicationFactoryOptions}
   *   with a `path`): loads the config directory (env-interpolated), sources
   *   {@link RapidApplicationOptions} from the `Application` set, and carries the
   *   FULL config so every other set stays readable via `app.config`.
   * - **Programmatic** — plain {@link RapidApplicationOptions}: used verbatim, no
   *   files read. The entry for tests, scripts and Cloudflare Workers.
   *   `app.config` holds the `config` record passed alongside the options
   *   (`{ database: { host } }` → `app.config.get('database.host')`; set
   *   names used as given, no `${VAR}` interpolation), else is empty.
   *
   * Always async (config loading is), so `await` it in both shapes.
   *
   * @param source - A config-directory path, factory options (`{ path, env,
   *   applicationSet }`), or plain application options plus an optional
   *   `config` record.
   * @param defaultState - The state template (runtime DATA; `S` infers from it).
   * @throws {@link RapidError} RAPID_CONFIG on a bad config file, an inline
   *   `config` that is not an object or sits beside a config directory, or a
   *   cross-key validation failure (surfaced by the constructor).
   *
   * @example
   * ```ts ignore
   * const prod = await Application.initialize('./configs'); // reads Application.yaml + siblings
   * const test = await Application.initialize({ name: 'test', mode: 'DEVELOPMENT' });
   * const edge = await Application.initialize({
   *   name: 'edge',
   *   config: { database: { host: 'db.example.com' } }, // → app.config
   * });
   * ```
   */
  public static async initialize<
    S extends RapidContextState = RapidContextState,
  >(
    source:
      | string
      | RapidApplicationFactoryOptions
      | (
        & EventOptionKeys<RapidApplicationOptions, RapidApplicationEvents>
        & {
          /**
           * The config sets `app.config` reads, keyed by set name — what a
           * config directory would load from its files.
           */
          config?: Record<string, Record<string, unknown>>;
        }
      ),
    defaultState?: S,
  ): Promise<Application<S>> {
    // Config-driven: a path string, or factory options carrying a `path`.
    if (typeof source === 'string' || 'path' in source) {
      const factoryOptions: RapidApplicationFactoryOptions =
        typeof source === 'string' ? { path: source, env: true } : source;
      if (factoryOptions.config !== undefined) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            'config is for programmatic initialize; a config directory loads its sets from its files',
          details: { key: 'config' },
        });
      }
      const { applicationSet = 'Application', ui: uiCode, ...loadOptions } =
        factoryOptions;
      // A `${VAR}` nobody set is a configuration bug in every mode: it
      // fails the boot naming the file and the variable, instead of
      // reaching a connection string as literal text. The factory option
      // `placeholders` overrides.
      const loaded = await loadConfig({
        placeholders: 'error',
        ...loadOptions,
      });
      // loadConfig lowercases set names (Application.yaml → 'application').
      const setName = applicationSet.toLowerCase();
      const fromFile = loaded.has(setName)
        ? loaded.get<Partial<RapidApplicationOptions>>(setName)
        : {};
      // The UI splits by NATURE here: the YAML `ui:` key is the DATA
      // half, the factory's `ui` the CODE half (typed disjoint — nothing
      // can be configured twice). Neither enters the Options store; the
      // resolved `__ui` is their single home.
      const { ui: uiData, ...appOptions } = fromFile as Partial<
        RapidApplicationOptions
      >;
      // The constructor validates — a bad Application file fails as loudly as
      // bad code-supplied options.
      const app = new Application<S>(
        INIT_BRAND,
        appOptions as EventOptionKeys<
          RapidApplicationOptions,
          RapidApplicationEvents
        >,
        defaultState,
        loaded,
        typeof loadOptions.path === 'string' ? loadOptions.path : undefined,
      );
      if (uiData !== undefined || uiCode !== undefined) {
        app.__configureUi(
          (uiData ?? {}) as RapidUiConfigOptions,
          uiCode ?? {},
        );
      }
      return app;
    }
    // Programmatic: plain options, no files read. One `ui` bag carries
    // both halves here (there is only one source, so the two-place hazard
    // the split exists for cannot arise); `ui` and `config` come out
    // before the Options store sees anything.
    const { ui, config, ...rest } = source as
      & EventOptionKeys<RapidApplicationOptions, RapidApplicationEvents>
      & {
        ui?: RapidUiConfigOptions & RapidUiTemplateOptions;
        config?: Record<string, Record<string, unknown>>;
      };
    if (
      config !== undefined &&
      (config === null || typeof config !== 'object' || Array.isArray(config))
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'config must be an object of config sets keyed by set name',
        details: { key: 'config' },
      });
    }
    const app = new Application<S>(
      INIT_BRAND,
      rest as EventOptionKeys<RapidApplicationOptions, RapidApplicationEvents>,
      defaultState,
      config !== undefined ? Config(config) : undefined,
    );
    if (ui !== undefined) {
      const {
        core,
        layout,
        view,
        errorTemplate,
        errorTemplates,
        assets,
        ...data
      } = ui;
      app.__configureUi(data, {
        ...(core !== undefined ? { core } : {}),
        ...(layout !== undefined ? { layout } : {}),
        ...(view !== undefined ? { view } : {}),
        ...(errorTemplate !== undefined ? { errorTemplate } : {}),
        ...(errorTemplates !== undefined ? { errorTemplates } : {}),
        ...(assets !== undefined ? { assets } : {}),
      });
    }
    return app;
  }

  /**
   * PRIVATE — construct via {@link Application.initialize} (see its
   * doc). The `brand` gate makes that funnel enforceable at runtime too,
   * not just at compile time: a JS consumer reaching past the private
   * modifier still lacks the brand and is rejected.
   *
   * @param brand - The internal init brand; only `initialize` holds it.
   * @param options - Application options (serializable — the factory
   *   sources these from the `Application` config set; group defaults
   *   are filled here, so partial groups are fine).
   * @param defaultState - The state template — runtime DATA, not
   *   config (may hold functions/instances), hence a separate argument.
   *   `S` infers from it.
   * @param config - The configuration; `initialize` passes the full
   *   `loadConfig` result, or the programmatic `config` record wrapped in
   *   `Config`. Defaults to an empty config.
   * @throws {RapidError} RAPID_CONFIG when constructed without the brand
   *   (i.e. not via `initialize`), or when cross-key validation fails
   *   (bad name/port/socket combination, invalid paging/query caps).
   */
  private constructor(
    brand: symbol,
    options: EventOptionKeys<RapidApplicationOptions, RapidApplicationEvents>,
    defaultState?: S,
    config?: ConfigType,
    configDir?: string,
  ) {
    super();
    if (brand !== INIT_BRAND) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'Application must be created via Application.initialize(), not `new Application()`',
      });
    }
    // Teach doctor's inject() to resolve against the app container that
    // the in-flight request pinned on its ambient bag. One provider
    // serves every app (it reads per-request state). Every app installs
    // it, so one created after other code replaced the provider works.
    setContainerProvider(currentContainer);
    // Created eagerly (regardless of whether the app ever registers an
    // upload route) only when the caller didn't supply their own path —
    // tracked so stop() can remove it, and so a constructor failure
    // below doesn't strand it (see the catch block). SKIPPED on a
    // filesystem-less runtime (Workers, browser): there is nowhere to
    // put it, and a file upload that arrives is rejected at parse time
    // with RAPID_UPLOADS_UNAVAILABLE rather than crashing construction.
    const ownedUploadPath =
      options.uploads?.path === undefined && !isWorkers && !isBrowser
        ? makeTempDirSync({ prefix: 'rapid-' })
        : undefined;
    let unknownKeys: string[] = [];
    try {
      // Group defaults merge UNDER the user's partial groups BEFORE
      // _setOptions — its top-level merge would otherwise let a partial
      // user group clobber the defaulted keys. Callers never need to
      // send complete groups.
      this._setOptions({
        ...options,
        headers: {
          requestId: 'x-request-id',
          requestIdEcho: [],
          responseTime: 'x-response-time',
          ...options.headers,
        },
        server: {
          enabled: true,
          trustProxy: false, // secure by default — no proxy-header trust
          socketPath: '/ws',
          maxBodySize: 1_048_576, // 1 MB — 0 disables
          metrics: false, // opt-in — the request path pays nothing off
          ...options.server,
          // Nested sub-groups merge EXPLICITLY — the one-level group
          // spread above would let a partial user `paging`/`query`
          // clobber the defaulted keys.
          paging: {
            pageHeader: 'x-page-number',
            sizeHeader: 'x-page-size',
            totalHeader: 'x-total-rows',
            defaultSize: 10,
            maxSize: 1000,
            maxPage: 1000,
            ...options.server?.paging,
          },
          query: {
            maxFilters: 50,
            maxSorts: 5,
            maxValueLength: 2048,
            maxArrayItems: 100,
            ...options.server?.query,
          },
          versioning: {
            mode: 'header',
            ...options.server?.versioning,
          },
        },
        uploads: {
          maxSize: 10_485_760, // 10 MB
          maxFiles: 20,
          allowedExtensions: [], // FAIL-SAFE: no uploads until declared
          // The promised temp-dir default — uploads.path is ALWAYS set
          // at runtime.
          ...(ownedUploadPath !== undefined ? { path: ownedUploadPath } : {}),
          ...options.uploads,
        },
      }, {
        mode: 'PRODUCTION',
        stateMode: 'CLONE',
        shutdownTimeout: 25, // seconds — under Cloud Run's 30s SIGTERM window
        shutdownSignals: [],
      });
      this.__validate();
      // A key the options do not have is a typo that would be ignored.
      // DEVELOPMENT refuses it; PRODUCTION serves and warns at boot.
      unknownKeys = unknownConfigKeys(options);
      if (unknownKeys.length > 0 && this.mode === 'DEVELOPMENT') {
        throw new RapidError('RAPID_CONFIG', {
          message: unknownKeysMessage(unknownKeys),
          details: { keys: unknownKeys },
        });
      }
      // server.static → ordered mounts, boot-loud. Relative roots anchor
      // to the config directory (a deployment's YAML means the same
      // thing from any working directory), else the CWD.
      const staticConfig = this.option('server')?.static;
      if (staticConfig !== undefined) {
        this.__staticMounts = normalizeStaticConfig(staticConfig, configDir);
      }
      this.__apiSurface = normalizeApiSurface(this.option('server')?.api);
    } catch (error) {
      if (ownedUploadPath !== undefined) {
        try {
          removeSync(ownedUploadPath);
        } catch {
          // Best-effort — the original construction error is what
          // matters; a stray temp dir beats masking it.
        }
      }
      throw error;
    }
    this.__ownedUploadPath = ownedUploadPath;
    // Metrics are opt-in — a Meter exists only when server.metrics is on,
    // so the invoke cycle pays nothing otherwise.
    const metrics = this.option('server')?.metrics;
    if (metrics === true || (typeof metrics === 'object' && metrics !== null)) {
      this.__meter = new Meter(metrics === true ? {} : metrics);
    }
    this._state = defaultState ?? ({} as S);
    this.config = config ?? Config({});

    // Tracing is opt-in: absent config = no tracer, zero overhead.
    const tracer = this.option('tracer');
    if (tracer !== undefined) {
      const { exporter, ...rest } = tracer;
      this.__exporter = buildExporter(exporter);
      // The tracer refuses an `exporter` key that holds nothing.
      this._tracer = buildTracer({
        serviceName: this.option('name'),
        ...rest,
        ...(this.__exporter !== undefined && { exporter: this.__exporter }),
      });
    }

    // Logging is ALWAYS on. rAPId owns appName and contextProvider —
    // correlation is the framework's job, not the app's. The console
    // handler is the constructor-set default; callers may send partial
    // logger options (or none).
    const { access, ...logger } = this.option('logger') ?? {};
    this._accessLog = resolveAccessLog(access);
    const level = logger?.level ??
      (this.mode === 'DEVELOPMENT'
        ? SyslogSeverities.DEBUG
        : SyslogSeverities.INFO);
    this.log = new Slogger({
      ...logger,
      appName: this.option('name'),
      level,
      handlers: logger?.handlers ?? [{
        name: 'console',
        type: 'ConsoleHandler',
        level,
        // DEVELOPMENT prints the structured context too (a 500's real
        // message, the access fields) — slogger's named `logfmt` format,
        // so the default is exactly what a config file could say
        // (`logger.handlers[].formatter: logfmt | json | standard`).
        ...(this.mode === 'DEVELOPMENT' ? { formatter: 'logfmt' } : {}),
      }],
      contextProvider: this.__logContext,
    });
    this.__unknownKeys = unknownKeys;
  }

  /** The tracer instance, when tracing is configured. */
  public get tracer(): Tracer | undefined {
    return this._tracer;
  }

  /**
   * The correlation-id POLICY, in one place: a validated inbound value
   * is adopted (trusted-edge reuse); anything unsafe or absent mints a
   * fresh id via {@link requestIdGenerator}. Transports source the inbound
   * candidate (they know their transport); contexts only carry the result.
   */
  public newRequestId(inbound?: string | null): string {
    const candidate = inbound?.trim();
    return candidate !== undefined && SAFE_REQUEST_ID.test(candidate)
      ? candidate
      : mintRequestId();
  }

  /**
   * Register app-level UNIVERSAL middleware — the outer onion, in
   * order, on EVERY transport's invocation cycle (HTTP requests and
   * socket frames alike). Narrow per-transport behaviour
   * inside the middleware via `ctx.type` (see {@link RapidMiddleware}).
   */
  public use(...middleware: RapidMiddleware[]): this {
    this.__assertRegistrable('app.use()');
    this.__middleware.push(...middleware);
    return this;
  }

  /**
   * Register UNIVERSAL middleware that runs BEFORE the auth binding's
   * `authenticate` — the pre-auth phase: address-keyed rate limits and
   * body caps, which protect the credential-verification step itself
   * (the thing an attacker amplifies) and so cannot run after it.
   * Identity-keyed limits belong in {@link use}, which runs after. Same
   * contract as `use()` otherwise; order within the phase is registration
   * order.
   */
  public preAuth(...middleware: RapidMiddleware[]): this {
    this.__assertRegistrable('app.preAuth()');
    this.__preAuth.push(...middleware);
    return this;
  }

  /**
   * Bind the application's authentication and authorization — ONCE, from
   * whatever platform the app uses (`pactAuth(pact).binding`, two
   * functions over a JWT, a test stub). From then on every invocation
   * runs `authenticate` first (after {@link preAuth}) and its answer is
   * `ctx.auth`; every action that declares an `access` string is judged by
   * `authorize` on every path to it — a request, a socket frame, a
   * composed part. rapid interprets neither the identity nor
   * the string. See {@link RapidAuthBinding}.
   *
   * Boot fails (`RAPID_AUTH_UNBOUND`) when any action declares `access`
   * and nothing is bound. An action WITHOUT `access` is public; the
   * `rapid access` audit lists them.
   *
   * @throws {RapidError} RAPID_CONFIG when called twice, after the app
   *   started, or with a binding missing `authenticate`/`authorize`.
   */
  public auth(binding: RapidAuthBinding): this {
    this.__assertRegistrable('app.auth()');
    if (this.__auth !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.auth() binds once — one authentication for the app',
      });
    }
    if (
      binding === null || typeof binding !== 'object' ||
      typeof binding.authenticate !== 'function' ||
      typeof binding.authorize !== 'function'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'app.auth() takes { authenticate, authorize } functions (plus optional finish and onDenied)',
      });
    }
    this.__auth = binding;
    return this;
  }

  /** The bound {@link RapidAuthBinding}, or `undefined` before {@link auth}. */
  public get authBinding(): RapidAuthBinding | undefined {
    return this.__auth;
  }

  /**
   * Bind the cache store every route declaring `cache` writes to and
   * reads from — ONCE, before start. rapid builds the keys
   * (`rapid:<action>:<surface>:<params>:<key values>`) and calls `read`,
   * `write(key, value, seconds)` and `invalidate`; the store is any
   * backend with those three (`@tundralibs/cacher`, or `memoryStore()`
   * for one process). Boot fails (`RAPID_CACHE_UNBOUND`) when a route
   * declares `cache` and nothing is bound.
   *
   * @throws {RapidError} RAPID_CONFIG when called twice, after the app
   *   started, or with a store missing `read`/`write`/`invalidate`.
   */
  public cache(store: RapidCacheStore): this {
    this.__assertRegistrable('app.cache()');
    if (this.__cache !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.cache() binds once — one cache store for the app',
      });
    }
    if (
      store === null || typeof store !== 'object' ||
      typeof store.read !== 'function' || typeof store.write !== 'function' ||
      typeof store.invalidate !== 'function'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.cache() takes { read, write, invalidate } functions',
      });
    }
    this.__cache = store;
    return this;
  }

  /** The bound {@link RapidCacheStore}, or `undefined` before {@link cache}. */
  public get cacheStore(): RapidCacheStore | undefined {
    return this.__cache;
  }

  /**
   * Bind the pub/sub adapter channel broadcasts go through — ONCE, before
   * start. Without one, rpc's in-process `MemoryPubSubAdapter` reaches
   * only this process's subscribers; an adapter over a shared broker
   * (Redis, Valkey, ...) reaches every replica's. With an adapter bound,
   * {@link publish} also works on a replica that mounts no socket, such
   * as a worker process. rapid never closes it: close it after
   * {@link stop}, as you created it.
   *
   * @example
   * ```ts ignore
   * import { BrokerPubSubAdapter } from '@tundralibs/rpc';
   * // `redis`: any client with publish and subscribe, such as the Redis
   * // engine of `@tundralibs/drivers`.
   * app.pubsub(new BrokerPubSubAdapter(redis));
   * ```
   * @throws {RapidError} RAPID_CONFIG when called twice, after the app
   *   started, or with an object missing `subscribe`/`publish`/`close`.
   * @since 0.17.0
   */
  public pubsub(adapter: PubSubAdapter): this {
    this.__assertRegistrable('app.pubsub()');
    if (this.__pubsub !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.pubsub() binds once — one pub/sub adapter for the app',
      });
    }
    if (
      adapter === null || typeof adapter !== 'object' ||
      typeof adapter.subscribe !== 'function' ||
      typeof adapter.publish !== 'function' ||
      typeof adapter.close !== 'function'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'app.pubsub() takes a PubSubAdapter: { subscribe, publish, close } functions',
      });
    }
    this.__pubsub = adapter;
    return this;
  }

  /** The bound pub/sub adapter, or `undefined` before {@link pubsub}. */
  public get pubsubAdapter(): PubSubAdapter | undefined {
    return this.__pubsub;
  }

  /**
   * Drop every cached reply of one route (`'GET /orgs/:code:'`), whatever
   * version, params and key values it was stored under. What a write handler calls after it
   * changed what a cached read answers. A run of the handler that started
   * before the call, in this process, is not stored.
   *
   * `action` is the route as registered, `:params:` and all. A name no
   * route with `cache` has is a mistake: refused in DEVELOPMENT, one
   * warning per name in PRODUCTION.
   *
   * @throws {RapidError} RAPID_CACHE_UNBOUND when no store is bound;
   *   RAPID_CONFIG in DEVELOPMENT when no cached route is called `action`.
   */
  public async invalidateCache(action: string): Promise<void> {
    if (this.__cache === undefined) {
      throw new RapidError('RAPID_CACHE_UNBOUND', {
        message:
          'invalidateCache() needs a cache store — call app.cache(store)',
        details: { action },
      });
    }
    if (
      !this.__routes.some((r) =>
        r.cache !== undefined && `${r.method} ${r.path}` === action
      )
    ) {
      const message =
        `invalidateCache('${action}'): no route with cache has that name — use the method and the path as registered, e.g. 'GET /orgs/:code:'`;
      if (this.mode === 'DEVELOPMENT') {
        throw new RapidError('RAPID_CONFIG', { message, details: { action } });
      }
      if (!this.__unknownCached.has(action)) {
        this.__unknownCached.add(action);
        this.log.warn(message, { action });
      }
    }
    await invalidateRoute(this.__cache, action);
  }

  /**
   * The full middleware list for one registration, in the order every
   * transport composes it: the pre-auth phase, the auth binding's
   * `authenticate` step, the app's `use()` middleware, the error mapping
   * (when {@link mapError} is registered), the entry's access guard (when it
   * declares `access`), then the entry's own middleware.
   * Base-typed: a transport casts to its context type.
   *
   * @internal The transports' one source of chain order.
   */
  public _chainFor(
    own: readonly RapidMiddleware[],
    access: string | undefined,
    action: string,
  ): readonly RapidMiddleware[] {
    // Composed at prepare, after every registration closed, so the binding
    // is final here: without one there is no authenticate step at all (the
    // bare sync handler keeps its promise-free hot path). The same goes for
    // the mapper. An unmatched request (no `action`) has nothing inside it.
    return [
      ...this.__preAuth,
      ...(this.__auth === undefined ? [] : [authPrelude(this)]),
      ...this.__middleware,
      ...(this.__mapError === undefined || action === ''
        ? []
        : [errorMapping(this)]),
      ...(access === undefined ? [] : [accessGuard(this, access, action)]),
      ...own,
    ];
  }

  /**
   * Record an action served inside a route, for {@link accessReport} and the
   * boot check of its `access`.
   *
   * @internal What `mcp()` calls for a tool or a prompt.
   */
  public _declareAction(what: string, row: RapidAccessReportRow): void {
    this.__assertRegistrable(what);
    this.__innerActions.push(row);
  }

  /**
   * Every action the app serves and the `access` it declares — routes,
   * socket commands, and the tools and prompts of an `mcp()` address.
   * What the `rapid access` audit prints; an absent `access` is a public
   * action.
   */
  public accessReport(): RapidAccessReportRow[] {
    const rows: RapidAccessReportRow[] = [];
    for (const r of this.__routes) {
      rows.push({
        kind: 'HTTP',
        action: `${r.method} ${r.path}`,
        ...(r.access !== undefined ? { access: r.access } : {}),
        ...(r.cache !== undefined ? { cache: describeCache(r.cache) } : {}),
      });
    }
    for (const c of this.__socketCommands.values()) {
      rows.push({
        kind: 'SOCKET',
        action: c.command,
        ...(c.access !== undefined ? { access: c.access } : {}),
      });
    }
    rows.push(...this.__innerActions);
    return rows;
  }

  /**
   * The one fail-closed rule: an `access` string with nobody bound to
   * judge it. Checked at `start()` and the first `fetch()`.
   *
   * @throws {RapidError} RAPID_AUTH_UNBOUND naming the first offender.
   */
  private __assertAuthBound(): void {
    if (this.__auth !== undefined) return;
    const declared = this.accessReport().find((r) => r.access !== undefined);
    if (declared === undefined) return;
    throw new RapidError('RAPID_AUTH_UNBOUND', {
      message:
        `${declared.action} declares access '${declared.access}' but no auth binding is registered — call app.auth({ authenticate, authorize }) before start()/fetch()`,
      details: { action: declared.action, access: declared.access },
    });
  }

  /** DEVELOPMENT only, once: how many actions there are and how many are public. */
  private __logAccessSummary(): void {
    if (this.__accessSummarised || this.mode !== 'DEVELOPMENT') return;
    this.__accessSummarised = true;
    const rows = this.accessReport();
    const undeclared = rows.filter((r) => r.access === undefined).length;
    this.log.info(
      `access: ${rows.length} actions, ${undeclared} public (no access declared)${
        this.__auth === undefined ? ', no auth binding' : ''
      }`,
      {
        actions: rows.length,
        public: undeclared,
        bound: this.__auth !== undefined,
      },
    );
  }

  /**
   * Loud gate for every registration surface — a late registration would
   * "succeed" yet never serve, the silent half-applied state
   * {@link __configureUi} already forbids. Two deadlines, per surface:
   * routes/middleware SNAPSHOT into the router at prepare (start() or
   * the first fetch()), so `snapshotted` surfaces close then; the
   * socket registry is read LIVE at start() (fetch()-then-register-
   * then-start() is legitimate and worked pre-guard), so it closes
   * only at start().
   */
  private __assertRegistrable(what: string, snapshotted = true): void {
    if (snapshotted && (this.__started || this.__http !== undefined)) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `${what} after start() / the first fetch() would never serve — register before the app starts`,
      });
    }
    if (!snapshotted && this.__started) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `${what} after start() would never run — register before start()`,
      });
    }
  }

  /** The app-level universal middleware, in order (read-only view). */
  public get middlewares(): readonly RapidMiddleware[] {
    return this.__middleware;
  }

  /**
   * This process's stable id — a ULID minted on first read and kept. Read
   * it inside a request or after `start()`: Cloudflare Workers refuses
   * random values at global scope. Every node reports it (cluster registration, the console banner);
   * distinct from the per-request id ({@link newRequestId}).
   */
  public get instanceId(): string {
    return this.__instanceId ??= ulid();
  }

  /**
   * The application signing key (the `secret` option) — the HMAC key behind
   * signed cookies, `session()` ids, and `csrf()` tokens. Validated at boot
   * (≥ 32 chars). Throws when absent: a signing feature that is USED without
   * a configured secret is a misconfiguration, surfaced where it bites.
   *
   * @throws {RapidError} RAPID_CONFIG when no `secret` is configured.
   */
  public get secret(): string {
    const secret = this.option('secret');
    if (secret === undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'a signed cookie / session / CSRF token needs the application `secret` option (≥ 32 chars, e.g. `secret: ${APP_SECRET}` in Application.yaml)',
        details: { key: 'secret' },
      });
    }
    return secret;
  }

  /**
   * This app's DI container — a child of the global `Doctor` that reads
   * its registrations but keeps its own instances. It is pinned on each request's ambient context, so a handler
   * calling `inject()` — even after an `await` — resolves against THIS
   * app (not the process-wide `Doctor`). `stock()` an override here to
   * scope a fake or a per-app implementation to this app alone.
   */
  public get container(): DoctorContainer {
    return this.__container;
  }

  /**
   * The current cluster snapshot, or `undefined` on a solo node. Filled
   * by the cluster module (post-1.0) via {@link setCluster}; the dev
   * console reads `cluster ?? metrics`, so any node in a cluster shows the
   * fleet and a solo node shows itself — with no other change.
   */
  public get cluster(): RapidClusterSnapshot | undefined {
    return this.__cluster;
  }

  /** Feed (or clear) the cluster snapshot — the cluster module's seam. */
  public setCluster(snapshot: RapidClusterSnapshot | undefined): void {
    this.__cluster = snapshot;
  }

  /** Declared pub/sub channels (read by the transport at listen). */
  public get channels(): ReadonlyMap<string, RapidChannelOptions> {
    return this.__channels;
  }

  /**
   * Declare a WebSocket pub/sub channel clients may subscribe to. Server
   * code then pushes to subscribers with {@link publish} / `ctx.publish`.
   * `options.authorize` gates who may subscribe (open when omitted).
   * Declaring one makes the app mount its socket listener even with no
   * `socket()` commands.
   *
   * @throws {RapidError} RAPID_CONFIG when the channel name is empty or
   *   already declared.
   */
  public channel(name: string, options: RapidChannelOptions = {}): this {
    if (name.trim() === '') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'channel name must be a non-empty string',
      });
    }
    if (this.__channels.has(name)) {
      throw new RapidError('RAPID_CONFIG', {
        message: `channel '${name}' is already declared`,
        details: { name },
      });
    }
    // Declared AFTER start() with no listener mounted: the app started with
    // zero channels and zero socket commands, so no websocket upgrade endpoint
    // exists and this channel would be silently unreachable. Fail loud rather
    // than register a channel nobody can subscribe to.
    if (
      this.__started && this.__http !== undefined &&
      !this.__http.hasSocketListener
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `channel('${name}') was declared after start(), but this app ` +
          `started with no channels or socket commands, so no websocket ` +
          `listener was mounted — clients could never subscribe. Declare a ` +
          `channel (or an app.socket() command) BEFORE start().`,
        details: { name },
      });
    }
    this.__channels.set(name, options);
    // Declared after start()? Register it on the live rpc server too.
    this.__http?.declareChannel(name, options);
    return this;
  }

  /**
   * Server-initiated push to every subscriber of `channel` (across
   * processes when a cross-process adapter is bound with {@link pubsub}).
   * With no socket mounted here, it goes straight to the bound adapter,
   * so a replica without a socket still reaches the replicas with one; with
   * neither, it is a no-op. Fire-and-forget either way: nobody subscribed
   * is not an error.
   */
  public publish(channel: string, data: unknown): Promise<void> {
    if (this.__http?.hasSocketListener) {
      return this.__http.publish(channel, data);
    }
    if (this.__pubsub === undefined) return Promise.resolve();
    this.meter?.published(channel);
    return this.__pubsub.publish(channel, data);
  }

  /** The registered routes (read-only view). */
  public get routes(): readonly RapidRouteEntry<S>[] {
    return this.__routes;
  }

  /** Registered websocket commands (read by the HTTP transport). */
  public get socketCommands(): readonly RapidSocketEntry<S>[] {
    return [...this.__socketCommands.values()];
  }

  /**
   * Register a websocket COMMAND (rpc protocol; served on
   * `server.socketPath`, sharing the HTTP listener): optional
   * command-scoped middleware, handler LAST — same grammar as
   * {@link route}. One invocation per inbound frame, through the same
   * cycle as HTTP (universal chain first, then this chain).
   *
   * @throws {RapidError} RAPID_CONFIG on a duplicate or empty command,
   *   or when no handler was given.
   */
  public socket(
    command: string,
    ...chain: [...RapidSOCKETMiddleware[], RapidSOCKETHandler<S>]
  ): this;
  /** With a leading options object — `{ access }` — before the chain. */
  public socket(
    command: string,
    options: RapidSocketOptions,
    ...chain: [...RapidSOCKETMiddleware[], RapidSOCKETHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public socket<A extends readonly unknown[]>(
    command: string,
    options: RapidBoundSocketOptions<A>,
    ...chain: [...RapidSOCKETMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  public socket(command: string, ...args: unknown[]): this {
    this.__assertRegistrable('socket()', false);
    if (this.__externalSocket) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'socket() after app.websocket() would never serve — the handler was built with the commands registered then',
      });
    }
    if (command.trim() === '') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'socket command must be a non-empty string',
      });
    }
    const label = `socket '${command}'`;
    if (this.__socketCommands.has(command)) {
      throw new RapidError('RAPID_CONFIG', {
        message: `socket command '${command}' is already registered`,
        details: { command },
      });
    }
    const { options: { access, bind } = {}, middlewares, handler } = splitChain<
      RapidSocketOptions & { bind?: readonly RapidBinder[] }
    >(label, args);
    if (access !== undefined) assertAccess(label, access);
    if (bind !== undefined) this.__assertBindList(label, bind);
    this.__socketCommands.set(command, {
      command,
      middlewares: middlewares as RapidSOCKETMiddleware[],
      handler: bind === undefined
        ? handler as RapidSOCKETHandler<S>
        : buildInvoker<S>(handler, bind, label),
      ...(access !== undefined ? { access } : {}),
    });
    return this;
  }

  /** `bind` is a list, whatever an untyped caller passed. */
  private __assertBindList(label: string, bind: unknown): void {
    if (Array.isArray(bind)) return;
    throw new RapidError('RAPID_CONFIG', {
      message: `${label}: bind must be an array of binders`,
    });
  }

  /**
   * Register a route: radrouter-native path (`/users/:id:` — params
   * are COLON-WRAPPED). Optional route-scoped middleware, handler
   * LAST. Path GRAMMAR is radrouter's to enforce — a malformed
   * segment (express-style `:id`, stray colons) fails at start() with
   * radrouter's own precise error, wrapped as RAPID_CONFIG; collisions
   * surface there too.
   *
   * A LIST of paths registers the same route at each; an
   * `openapi.operationId` then gets the path as its suffix, since the
   * document needs unique ids.
   *
   * With `bind` in the options the handler receives the bound values as its
   * arguments and must return its reply:
   * `app.get('/x/:id:', { bind: [param('id')] }, (id) => ({ content: { id } }))`.
   *
   * @throws {RapidError} RAPID_CONFIG when a path does not start with
   *   `/` or is listed twice, no handler was given, a middleware is not a
   *   function, or a `param()` in `bind` names no parameter of any path.
   */
  public route(
    method: HTTPMethod,
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Implementation — see the overloads above. */
  public route(
    method: HTTPMethod,
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public route<A extends readonly unknown[]>(
    method: HTTPMethod,
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  public route(
    method: HTTPMethod,
    path: string | readonly string[],
    ...args: unknown[]
  ): this {
    this.__assertRegistrable('route()');
    const label = `${method} ${typeof path === 'string' ? path : path[0]}`;
    const paths = joinPaths(label, '', path);
    const { options, middlewares, handler } = splitChain<
      RapidRouteOptions & { bind?: readonly RapidBinder[] }
    >(label, args);
    const opts = options ?? {};
    const version = opts.version;
    // Fail-fast: a wrong template import dies at registration, never at
    // first request.
    const template = opts.template !== undefined
      ? normalizeRouteTemplate(
        opts.template,
        opts.layout,
        label,
      )
      : undefined;
    // A first-arg OBJECT that carries none of the option keys is a
    // mistake, not options — most likely a bare template where
    // `{ template }` was meant. Loud, not a silently untemplated route.
    if (
      Object.keys(opts).length > 0 &&
      opts.version === undefined && opts.openapi === undefined &&
      opts.template === undefined && opts.layout === undefined &&
      opts.apiOnly === undefined && opts.uiOnly === undefined &&
      opts.access === undefined && opts.compose === undefined &&
      opts.cache === undefined && opts.response === undefined &&
      opts.bind === undefined
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'unrecognized route options object — a template goes under { template: ... }',
        details: { method, path, keys: Object.keys(opts) },
      });
    }
    // An api-only route on an app with no api surface could never be
    // reached — every request resolves to the ui surface — so it is a
    // configuration error, not a silently dead route.
    if (opts.apiOnly === true && this.apiSurface === undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          "route option 'apiOnly' needs an api surface — configure server.api (hosts or prefix), or drop the option",
        details: { method, path },
      });
    }
    // No ui-surface precondition for `uiOnly` (unlike `apiOnly`): a
    // `ui.enabled: false` replica runs the SAME app code, and its pages
    // must register and simply not exist, not fail the boot.
    if (opts.uiOnly === true && opts.apiOnly === true) {
      throw new RapidError('RAPID_CONFIG', {
        message: "route options 'apiOnly' and 'uiOnly' exclude each other",
        details: { method, path },
      });
    }
    if (opts.layout !== undefined && opts.template === undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: "route option 'layout' does nothing without 'template'",
        details: { method, path },
      });
    }
    if (opts.access !== undefined) {
      assertAccess(label, opts.access);
    }
    // `response` beside the chain is the plain route's spelling of
    // `openapi.response`, and wins over it. `binds` comes from `bind` alone.
    const openapi = opts.openapi === undefined &&
        opts.response === undefined && opts.bind === undefined
      ? undefined
      : {
        ...opts.openapi,
        ...(opts.response === undefined ? {} : { response: opts.response }),
        binds: opts.bind,
      };
    if (opts.bind !== undefined) {
      this.__assertBindList(label, opts.bind);
      assertBindable(opts.bind, label);
      assertBoundParams(opts.bind, paths, label);
    }
    if (openapi?.response !== undefined) {
      assertRouteResponse(label, openapi.response);
    }
    if (opts.compose !== undefined) {
      // Shape only, here — the parts are found at boot (`__planCompose`),
      // when every route is in.
      const compose = opts.compose as unknown;
      const malformed = compose === null || typeof compose !== 'object' ||
        Array.isArray(compose) ||
        Object.values(compose as Record<string, unknown>).some((part) =>
          typeof part !== 'string' &&
          (part === null || typeof part !== 'object' ||
            typeof (part as { route?: unknown }).route !== 'string')
        );
      if (malformed || method !== 'GET') {
        throw new RapidError('RAPID_CONFIG', {
          message: method !== 'GET'
            ? `${label}: compose is for GET routes — a page is a read`
            : `${label}: compose maps slot names to route paths or { route } objects`,
          details: { method, path },
        });
      }
    }
    if (opts.cache !== undefined) {
      // The route's own binders are known here (openapi.binds):
      // the key must cover every channel they read, or the first cached
      // caller's query/paging/identity would answer everyone after.
      assertRouteCache(
        label,
        method,
        opts.cache,
        openapi?.binds ?? [],
      );
    }
    const entry = {
      method,
      middlewares: middlewares as RapidHTTPMiddleware[],
      handler: opts.bind === undefined
        ? handler as RapidHTTPHandler<S>
        : buildInvoker<S>(handler, opts.bind, label),
      ...(version !== undefined ? { version } : {}),
      ...(template !== undefined ? { template } : {}),
      ...(opts.apiOnly === true ? { apiOnly: true } : {}),
      ...(opts.uiOnly === true ? { uiOnly: true } : {}),
      ...(opts.access !== undefined ? { access: opts.access } : {}),
      ...(opts.compose !== undefined ? { compose: opts.compose } : {}),
      ...(opts.cache !== undefined ? { cache: opts.cache } : {}),
    };
    const operationId = paths.length > 1 ? openapi?.operationId : undefined;
    for (const own of paths) {
      this.__routes.push({
        ...entry,
        path: own,
        ...(openapi === undefined ? {} : {
          openapi: operationId === undefined ? openapi : {
            ...openapi,
            operationId: `${operationId}_${pathSlug(own)}`,
          },
        }),
      });
    }
    return this;
  }

  /** Register a `GET` route — `route('GET', path, ...chain)`. */
  public get(
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Register a `GET` route with {@link RapidRouteOptions} (version, template, OpenAPI). */
  public get(
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public get<A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  /** Implementation — see the overloads above. */
  public get(path: string | readonly string[], ...args: unknown[]): this {
    return this.__verb('GET', path, args);
  }
  /** Register a `POST` route — `route('POST', path, ...chain)`. */
  public post(
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Register a `POST` route with {@link RapidRouteOptions} (version, template, OpenAPI). */
  public post(
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public post<A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  /** Implementation — see the overloads above. */
  public post(path: string | readonly string[], ...args: unknown[]): this {
    return this.__verb('POST', path, args);
  }
  /** Register a `PUT` route — `route('PUT', path, ...chain)`. */
  public put(
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Register a `PUT` route with {@link RapidRouteOptions} (version, template, OpenAPI). */
  public put(
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public put<A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  /** Implementation — see the overloads above. */
  public put(path: string | readonly string[], ...args: unknown[]): this {
    return this.__verb('PUT', path, args);
  }
  /** Register a `PATCH` route — `route('PATCH', path, ...chain)`. */
  public patch(
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Register a `PATCH` route with {@link RapidRouteOptions} (version, template, OpenAPI). */
  public patch(
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public patch<A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  /** Implementation — see the overloads above. */
  public patch(path: string | readonly string[], ...args: unknown[]): this {
    return this.__verb('PATCH', path, args);
  }
  /** Register a `DELETE` route — `route('DELETE', path, ...chain)`. */
  public delete(
    path: string | readonly string[],
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** Register a `DELETE` route with {@link RapidRouteOptions} (version, template, OpenAPI). */
  public delete(
    path: string | readonly string[],
    options: RapidRouteOptions,
    ...chain: [...RapidHTTPMiddleware[], RapidHTTPHandler<S>]
  ): this;
  /** With `bind`: the handler takes the bound values instead of the context. */
  public delete<A extends readonly unknown[]>(
    path: string | readonly string[],
    options: RapidBoundRouteOptions<A>,
    ...chain: [...RapidHTTPMiddleware[], RapidBoundHandler<NoInfer<A>>]
  ): this;
  /** Implementation — see the overloads above. */
  public delete(path: string | readonly string[], ...args: unknown[]): this {
    return this.__verb('DELETE', path, args);
  }

  /**
   * Routes that share a prefix, options and middleware:
   *
   * ```ts ignore
   * const admin = app.group('/admin', { access: 'admin' }, audit());
   * admin.get('/users', listUsers).post('/users', addUser);
   * ```
   *
   * A route's own option wins over the group's; `openapi.tags` add up, and
   * `layout` reaches only the routes with a template. A LIST of prefixes
   * registers every route under each; the path `/` is the prefix itself. The
   * group's middleware runs before a route's own.
   *
   * @throws {RapidError} RAPID_CONFIG when a prefix is neither empty nor
   *   starts with `/`, the list is empty, or a middleware is not a function.
   */
  public group(
    prefix: string | readonly string[],
    ...middleware: RapidHTTPMiddleware[]
  ): RapidRouteGroup<S>;
  /** With the options every route of the group takes. */
  public group(
    prefix: string | readonly string[],
    options: RapidRouteGroupOptions,
    ...middleware: RapidHTTPMiddleware[]
  ): RapidRouteGroup<S>;
  /** Implementation — see the overloads above. */
  public group(
    prefix: string | readonly string[],
    ...args: unknown[]
  ): RapidRouteGroup<S> {
    const label = `group '${prefix}'`;
    joinPaths(label, prefix, '/');
    const shared = typeof args[0] === 'object' && args[0] !== null
      ? args.shift() as RapidRouteGroupOptions
      : {};
    assertMiddlewareList(label, args);
    const verb =
      (method: HTTPMethod) =>
      (path: string | readonly string[], ...own: unknown[]) => {
        const where = `${method} ${path}`;
        const { options, middlewares, handler } = splitChain<
          RapidRouteOptions
        >(where, own);
        this.__verb(method, joinPaths(where, prefix, path), [
          mergeOptions(shared, options),
          ...args,
          ...middlewares,
          handler,
        ]);
        return group;
      };
    const group: RapidRouteGroup<S> = {
      get: verb('GET'),
      post: verb('POST'),
      put: verb('PUT'),
      patch: verb('PATCH'),
      delete: verb('DELETE'),
    };
    return group;
  }

  /** Shared verb-helper body — `route()` shape-detects the options object. */
  private __verb(
    method: HTTPMethod,
    path: string | readonly string[],
    args: unknown[],
  ): this {
    return this.route(
      method,
      path,
      ...args as [...RapidHTTPMiddleware[], RapidHTTPHandler<S>],
    );
  }

  /**
   * Keep what an {@link onFinish} hook left running from being cut off:
   * {@link stop} waits for it, and so does the host whose `waitUntil` came
   * with the request. `work` must not reject. @internal
   */
  public _keepFinishWork(
    work: Promise<void>,
    waitUntil: RapidApplicationFetchInfo['waitUntil'],
  ): void {
    // Work a Worker cancels never settles, and would stay in the set.
    if (!isWorkers) {
      const kept = work.then(() => {
        this.__finishWork.delete(kept);
      });
      this.__finishWork.add(kept);
    }
    if (waitUntil !== undefined) waitUntil(work);
    else this.__warnNoWaitUntil('app.onFinish work');
  }

  /** Wait up to `ms` for the {@link onFinish} work still running. */
  private async __settleFinishWork(ms: number): Promise<void> {
    const work = this.__finishWork;
    if (work.size === 0) return;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const window = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        expired = true;
        resolve();
      }, Math.max(0, ms));
    });
    // Again while a request that is still open adds to it.
    while (work.size > 0 && !expired) {
      await Promise.race([Promise.all(work), window]);
    }
    clearTimeout(timer);
    if (work.size === 0) return;
    this.log.warn(
      'stop() went on without app.onFinish work that was still running after shutdownTimeout',
      { pending: work.size },
    );
    work.clear(); // a later stop() does not wait for it again
  }

  /** Run the {@link onStop} hooks, last registered first; once. */
  private async __runStopHooks(): Promise<void> {
    const hooks = this.__stopHooks.splice(0).reverse();
    if (hooks.length === 0) return;
    this.__stopHooksRan = true;
    const failures: unknown[] = [];
    for (const hook of hooks) {
      try {
        await hook();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) throw failures[0];
  }

  /** `true` between a successful start() and stop(). */
  public get running(): boolean {
    return this.__started;
  }

  /** `true` while {@link stop} is draining — what the `ready()` endpoint reports as 503. */
  public get stopping(): boolean {
    return this.__stopping !== undefined;
  }

  /** HTTP listener address; `null` when not listening. */
  public get address(): string | null {
    return this.__http?.address ?? null;
  }

  /** ACTUAL bound TCP port (port 0 friendly); `null` when not listening. */
  public get port(): number | null {
    return this.__http?.port ?? null;
  }

  /**
   * Live server metrics (request/status/latency + websocket counters) —
   * `undefined` when the HTTP listener is not up. Populated only when
   * `server.metrics` is enabled; otherwise a zeroed structure. A copy on
   * every read, safe to serialize (e.g. a `/metrics` route, the dev
   * dashboard).
   */
  public get metrics(): ServerMetrics | undefined {
    return this.__http?.metrics;
  }

  /**
   * The metro-man metrics recorder — per-transport counters, a latency
   * histogram, and in-flight — or `undefined` when `server.metrics` is
   * off. The `metrics()` endpoint serves `meter.collect(...)`.
   */
  public get meter(): Meter | undefined {
    return this.__meter;
  }

  /**
   * Live WebSocket connection metrics (upgrades, open/peak connections,
   * messages, errors, connection duration) — the socket slice of the
   * server counters. `undefined` when the HTTP listener is not up;
   * populated only when `server.metrics` is enabled.
   */
  public get socketMetrics(): ServerMetrics['websocket'] | undefined {
    return this.__http?.metrics?.websocket;
  }

  /**
   * Turn the app's own errors into rapid's, ONCE for every route, socket
   * command, composed part and `mcp()` action. `mapper` gets what was thrown
   * and returns the error to go on with, or nothing to keep it. Middleware
   * registered with {@link use} and the {@link onError} hook see the result.
   * See {@link RapidErrorMapper}.
   *
   * @throws {RapidError} RAPID_CONFIG when called twice, after the app
   *   started, or with something that is not a function.
   */
  public mapError(mapper: RapidErrorMapper<S>): this {
    this.__assertRegistrable('app.mapError()');
    if (this.__mapError !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.mapError() registers once — one mapper for the app',
      });
    }
    if (typeof mapper !== 'function') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'app.mapError() takes a function (error, ctx) => error',
      });
    }
    this.__mapError = mapper;
    return this;
  }

  /** The registered {@link mapError} function, or `undefined`. */
  public get errorMapper(): RapidErrorMapper<S> | undefined {
    return this.__mapError;
  }

  /**
   * Register the per-request error hook: on any disclosed error (every
   * transport), it runs during disclosure and MAY return a
   * {@link RapidContextResponse} to override the default envelope — remap the
   * status, add fields, theme the body, redirect — or return nothing to keep it. It
   * may be async, and never needs to throw (a throw is logged and the default
   * envelope is used). One hook per app; the last call wins. See
   * {@link RapidErrorHandler}.
   */
  public onError(handler: RapidErrorHandler<S>): this {
    this.__onError = handler;
    return this;
  }

  /**
   * Run `hook` at the end of every HTTP request and socket command, with the
   * status that was sent, the time it took and the error, if any: where to
   * record latency and error rates. A middleware cannot: it unwinds before a
   * thrown error or an unmatched URL becomes a reply, and still sees a 200.
   *
   * The hook sees the reply as read-only: the compiler refuses an edit, and
   * setting one throws. It is not a copy, see {@link RapidFinishReply}.
   *
   * Hooks start in the order they were registered. The reply does not wait
   * for a returned promise; {@link stop} does, and so does the host whose
   * `waitUntil` {@link fetch} got. A throw or a rejection is logged. See
   * {@link RapidFinishHook}.
   *
   * @example
   * ```ts ignore
   * app.onFinish(({ ctx, status, durationMs }) => {
   *   stats.record(ctx.action, status, durationMs);
   * });
   * ```
   * @throws {RapidError} RAPID_CONFIG after the app started.
   */
  public onFinish(hook: RapidFinishHook<S>): this {
    this.__assertRegistrable('app.onFinish()');
    this._finishHooks.push(hook);
    return this;
  }

  /**
   * Run `hook` when the app stops: after every transport has drained and the
   * {@link onFinish} work has ended, last registered first, awaited by
   * {@link stop}. A hook that throws does not
   * stop the others; `stop()` rejects with the first error. An app
   * that ran hooks cannot be started again.
   */
  public onStop(hook: () => void | Promise<void>): this {
    this.__stopHooks.push(hook);
    return this;
  }

  /** The registered {@link onError} hook, or `undefined` — read by the transport. */
  public get errorHook(): RapidErrorHandler<S> | undefined {
    return this.__onError;
  }

  /**
   * Configure the UI layer — DEPRECATED sugar over the initialize-time
   * configuration: pass the serializable DATA half as the `ui:` options
   * (or YAML) key and the CODE half (`core`, `layout`, `view`, error
   * templates, `assets`) programmatically at
   * `Application.initialize({ path, ui })`. This one-bag form maps onto
   * the same machinery and keeps its exact old behavior (a legacy
   * `layout` is the app-default page layout; with no `core`, its
   * output serves as the page).
   *
   * @deprecated Configure the UI at `Application.initialize` instead.
   * @throws {RapidError} RAPID_CONFIG on a second configuration or any
   *   invalid option (see the initialize-time validation).
   */
  public ui(options: RapidUiOptions = {}): this {
    const {
      core,
      layout,
      view,
      errorTemplate,
      errorTemplates,
      assets,
      ...data
    } = options;
    this.__configureUi(data, {
      ...(core !== undefined ? { core } : {}),
      ...(layout !== undefined ? { layout } : {}),
      ...(view !== undefined ? { view } : {}),
      ...(errorTemplate !== undefined ? { errorTemplate } : {}),
      ...(errorTemplates !== undefined ? { errorTemplates } : {}),
      ...(assets !== undefined ? { assets } : {}),
    });
    return this;
  }

  /**
   * The UI configuration funnel — both halves validated and frozen into
   * `__ui`, the runtime/live routes registered (when `enabled`). Called
   * by `initialize` (the sanctioned path) and the deprecated `app.ui()`.
   *
   * @throws {RapidError} RAPID_CONFIG on a second configuration, a call
   *   after start, an unknown (or code-half) key in the data half, a
   *   non-boolean gate, a non-template `core`/`layout`/error entry, both
   *   `errorTemplate` and `errorTemplates`, a registry key outside the
   *   closed grammar, an invalid `prefer`/`runtimePath`/header name, or
   *   a bad `assets` map.
   */
  private __configureUi(
    data: RapidUiConfigOptions,
    code: RapidUiTemplateOptions,
  ): void {
    if (this.__ui !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'the UI is already configured — one initialize ui / app.ui() per app',
      });
    }
    if (this.__started || this.__http !== undefined) {
      // The router snapshots routes at prepare(): configured now, the
      // runtime route would 404 while uiOptions took effect — the
      // half-applied state the JSDoc forbids. Fail loud, like channel().
      throw new RapidError('RAPID_CONFIG', {
        message: 'the UI must be configured before start() / the first fetch()',
      });
    }
    for (const key of Object.keys(data)) {
      if (UI_CODE_KEYS.has(key)) {
        // Config names code, never imports it: a YAML `ui: { core: ... }`
        // would ride into __ui as a string and 500 every render.
        throw new RapidError('RAPID_CONFIG', {
          message:
            `ui: '${key}' is code (a template/function) — it cannot come from config data; pass it in Application.initialize's ui option`,
          details: { key },
        });
      }
      if (!UI_DATA_KEYS.has(key)) {
        throw new RapidError('RAPID_CONFIG', {
          message: `ui: unknown option '${key}' (valid: ${
            [...UI_DATA_KEYS].join(', ')
          })`,
          details: { key },
        });
      }
    }
    // The boolean gates must BE booleans — YAML's `live: "true"` would
    // otherwise leave the feature silently off.
    for (
      const [name, value] of [
        ['enabled', data.enabled],
        ['live', data.live],
        ['history', data.history],
      ] as const
    ) {
      if (value !== undefined && typeof value !== 'boolean') {
        throw new RapidError('RAPID_CONFIG', {
          message: `ui: ${name} must be a boolean`,
          details: { key: name, value },
        });
      }
    }
    for (
      const [name, value] of [
        ['core', code.core],
        ['layout', code.layout],
        ['errorTemplate', code.errorTemplate],
      ] as const
    ) {
      if (value !== undefined && !isTemplate(value)) {
        throw new RapidError('RAPID_CONFIG', {
          message: `ui: ${name} is not a RapidTemplate`,
        });
      }
    }
    if (code.errorTemplate !== undefined && code.errorTemplates !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'ui: errorTemplate and errorTemplates are mutually exclusive — errorTemplate is sugar for { default }',
      });
    }
    if (code.errorTemplates !== undefined) {
      // The CLOSED grammar: an exact status (400-599), '4xx'/'5xx', or
      // 'default'. Nothing else is ever a key.
      for (const [key, value] of Object.entries(code.errorTemplates)) {
        const exact = Number(key);
        const valid = key === '4xx' || key === '5xx' || key === 'default' ||
          (Number.isInteger(exact) && exact >= 400 && exact <= 599);
        if (!valid) {
          throw new RapidError('RAPID_CONFIG', {
            message:
              `ui: errorTemplates key '${key}' is outside the closed grammar (400-599, '4xx', '5xx', 'default')`,
          });
        }
        if (!isTemplate(value)) {
          throw new RapidError('RAPID_CONFIG', {
            message: `ui: errorTemplates['${key}'] is not a RapidTemplate`,
          });
        }
      }
    }
    if (
      data.prefer !== undefined && data.prefer !== 'json' &&
      data.prefer !== 'html'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: `ui: prefer must be 'json' or 'html'`,
      });
    }
    if (data.compose !== undefined) {
      const caps = data.compose as Record<string, unknown> | null;
      const bad = caps === null || typeof caps !== 'object' ||
        Object.keys(caps).some((k) => !(k in COMPOSE_DEFAULTS)) ||
        (['maxParts', 'concurrency'] as const).some((k) =>
          caps[k] !== undefined &&
          (!Number.isInteger(caps[k]) || (caps[k] as number) < 1)
        ) ||
        (caps.timeout !== undefined &&
          (typeof caps.timeout !== 'number' || !(caps.timeout > 0)));
      if (bad) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            'ui: compose takes { maxParts, concurrency } as positive integers and timeout as seconds > 0',
          details: { compose: data.compose },
        });
      }
    }
    if (code.assets !== undefined) {
      for (const [key, value] of Object.entries(code.assets)) {
        if (!key.startsWith('/') || typeof value !== 'string') {
          throw new RapidError('RAPID_CONFIG', {
            message:
              "ui: assets keys must start with '/' and map to version strings",
            details: { key },
          });
        }
      }
    }
    const runtimePath = data.runtimePath ?? '/__rapid/ui.js';
    if (!runtimePath.startsWith('/')) {
      throw new RapidError('RAPID_CONFIG', {
        message: `ui: runtimePath must start with '/'`,
      });
    }
    if (data.live === true && runtimePath === '/__rapid/live.js') {
      // Caught HERE, attributed — not as a duplicate-route error two
      // registrations later.
      throw new RapidError('RAPID_CONFIG', {
        message:
          `ui: runtimePath collides with the live bridge's /__rapid/live.js`,
      });
    }
    if (data.history === true && runtimePath === '/__rapid/history.js') {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `ui: runtimePath collides with the history module's /__rapid/history.js`,
      });
    }
    for (
      const [key, value] of [
        ['swapHeader', data.swapHeader],
        ['redirectHeader', data.redirectHeader],
        ['noticeHeader', data.noticeHeader],
        ['csrfCookie', data.csrfCookie],
        ['noticeCookie', data.noticeCookie],
        ...(data.swapUnless ?? []).map((
          name,
        ): [string, string] => ['swapUnless', name]),
      ] as [string, string | undefined][]
    ) {
      if (value !== undefined && !HEADER_NAME.test(value)) {
        throw new RapidError('RAPID_CONFIG', {
          message: `ui: ${key} must be a valid header name (got '${value}')`,
        });
      }
    }
    const enabled = data.enabled !== false;
    // `errorTemplate` folds into the registry as its `default` — one
    // internal shape, one resolution path.
    const errorTemplates = code.errorTemplate !== undefined
      ? Object.freeze({ default: code.errorTemplate })
      : code.errorTemplates !== undefined
      ? Object.freeze({ ...code.errorTemplates })
      : undefined;
    const { errorTemplate: _fold, ...codeRest } = code;
    this.__ui = Object.freeze({
      ...data,
      ...codeRest,
      // Deep-frozen copy: the caller's array must not steer swap/Vary
      // behavior after registration.
      ...(data.swapUnless !== undefined
        ? { swapUnless: Object.freeze([...data.swapUnless]) }
        : {}),
      ...(errorTemplates !== undefined ? { errorTemplates } : {}),
      enabled,
      runtimePath,
    });
    if (!enabled) return; // no UI: no runtime, no live, no history
    this._scriptRoute(
      runtimePath,
      () => import('./ui/ui.ts').then((m) => [m.UI_RUNTIME, m.UI_RUNTIME_ETAG]),
    );
    if (data.live === true) {
      this._scriptRoute(
        '/__rapid/live.js',
        () => import('./ui/live.ts').then((m) => [m.UI_LIVE, m.UI_LIVE_ETAG]),
      );
    }
    if (data.history === true) {
      this._scriptRoute(
        '/__rapid/history.js',
        () =>
          import('./ui/history.ts').then((
            m,
          ) => [m.UI_HISTORY, m.UI_HISTORY_ETAG]),
      );
    }
  }

  /**
   * Serve one string-constant script with a strong content ETag and
   * always-revalidate caching (no-cache: the path never changes, so
   * `immutable` would pin a stale script across package upgrades — a
   * changed ETag is never consulted on an immutable entry; an unchanged
   * script still costs only a 304). Liberal If-None-Match — `*`, comma
   * lists, W/ prefixes — and the 304 re-carries its validators per
   * RFC 9110. The script module loads on the FIRST request (then stays
   * cached), so an app that never serves it never pays for it — and the
   * route is `uiOnly`: absent from the api surface. Internal (the `_`
   * prefix): the UI runtimes and `docs()` register their scripts here;
   * an app's own scripts belong under `server.static`.
   */
  public _scriptRoute(
    path: string,
    load: () => Promise<readonly [source: string, etag: string]>,
  ): void {
    let script: Promise<readonly [string, string]> | undefined;
    this.get(path, { uiOnly: true }, async (ctx) => {
      const [source, etag] = await (script ??= load());
      const inm = ctx.headers.get('if-none-match');
      const matches = inm !== null && ifNoneMatch(inm, etag);
      const headers = {
        etag,
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
      };
      if (matches) return { status: 304, content: '', headers };
      return {
        content: source,
        headers: {
          ...headers,
          'content-type': 'text/javascript; charset=UTF-8',
        },
      };
    });
  }

  /**
   * Whether this app ever emits HTML — `false` only when the UI was
   * configured with `enabled: false`, which makes EVERY request the
   * `'api'` surface: every templated route serves JSON whatever its
   * `prefer`, the UI runtime routes and `uiOnly` routes are 404, static
   * files are not served. Distinct from "UI never configured": route-
   * level templates work without any app-level UI configuration.
   */
  public get uiEnabled(): boolean {
    return this.__ui?.enabled !== false;
  }

  /**
   * The app-wide `ui.prefer` as CONFIGURED (`'json'` when never set) —
   * unlike {@link uiOptions}, still readable on a `ui.enabled: false`
   * app, so the transport can tell a page from an API-first route there.
   */
  public get uiPrefer(): 'json' | 'html' {
    return this.__ui?.prefer ?? 'json';
  }

  /** The normalised `server.api` surface, `undefined` when not configured. */
  public get apiSurface(): ApiSurface | undefined {
    return this.__apiSurface;
  }

  /** The normalized `server.static` mounts, in declaration order. */
  public get staticMounts(): readonly StaticMount[] {
    return this.__staticMounts;
  }

  /**
   * The content-hash version for a static asset URL path, or
   * `undefined` when no fingerprint-enabled `server.static` mount
   * covers it (or the file is unreadable — Workers included, where
   * `view.asset()` then passes the path through unchanged). LAZY: the
   * file is read and hashed on first reference and cached —
   * DEVELOPMENT re-checks the mtime per call so an edited file gets a
   * fresh hash on the next render; PRODUCTION caches forever. Sync by
   * necessity (templates render synchronously) — so the FIRST render
   * referencing an asset pays its read+hash inline, once per path.
   */
  public assetVersion(urlPath: string): string | undefined {
    for (const mount of this.__staticMounts) {
      if (!mount.fingerprint) continue;
      if (
        mount.prefix !== '' && urlPath !== mount.prefix &&
        !urlPath.startsWith(mount.prefix + '/')
      ) continue;
      const rel = urlPath.slice(mount.prefix.length);
      if (rel === '' || rel.endsWith('/')) continue;
      // Lexical guard only — this HASHES (never serves) and a template
      // author writes these paths, but `..` must still not escape.
      const filePath = joinPath(mount.root, rel);
      if (
        filePath !== mount.root &&
        !filePath.startsWith(mount.root + PATH_SEPARATOR)
      ) continue;
      const dev = this.mode === 'DEVELOPMENT';
      const cached = this.__assetVersions.get(urlPath);
      if (cached !== undefined && !dev) return cached.version;
      try {
        // Stat BEFORE the read: an edit landing between the two then
        // caches under the OLD mtime (re-hashed next call) — the reverse
        // order would cache a stale hash under the NEW mtime, sticky
        // until the next edit.
        const mtimeMs = statSync(filePath).mtime?.getTime() ?? 0;
        if (cached !== undefined && mtimeMs === cached.mtimeMs) {
          return cached.version;
        }
        const version = djb2(readFileSync(filePath));
        this.__assetVersions.set(urlPath, { version, mtimeMs });
        return version;
      } catch {
        continue; // unreadable here — an overlapping later mount may host it
      }
    }
    return undefined;
  }

  /**
   * The resolved UI configuration, or `undefined` when the UI is not
   * configured OR this app set `ui.enabled: false` — the single switch
   * the representer reads (the transport additionally gates it per
   * request on `ctx.surface`).
   */
  public get uiOptions():
    | Readonly<
      & RapidUiConfigOptions
      & Omit<RapidUiTemplateOptions, 'errorTemplate'>
      & { runtimePath: string }
    >
    | undefined {
    return this.__ui?.enabled === false ? undefined : this.__ui;
  }

  /**
   * Boot-time invariants shared by {@link start} and {@link fetch}.
   * @throws {RapidError} RAPID_CONFIG on an unsafe option combination.
   */
  /**
   * The caps composed pages run under: `ui.compose` over the defaults
   * (`maxParts` 5, `concurrency` 4, `timeout` 2s). Readable on a
   * `ui.enabled: false` replica too — its pages still compose, as JSON.
   */
  public get composeLimits(): ComposeLimits {
    return { ...COMPOSE_DEFAULTS, ...this.__ui?.compose };
  }

  /**
   * A composed route's plan, or `undefined` for a route that declares no
   * `compose` (and for the auto-HEAD sibling of one, which never composes).
   *
   * @internal Read by HTTPTransport per request.
   */
  public _composePlan(entry: RapidRouteEntry<S>): ComposePlan | undefined {
    return this.__composePlans.get(entry);
  }

  /**
   * Find every composed page's parts among the routes —
   * once, at boot, so an unknown route, a mutating one or an
   * unsatisfiable param is a boot failure, never a request-time surprise.
   */
  private __planCompose(): void {
    const limits = this.composeLimits;
    for (const route of this.__routes) {
      if (route.compose === undefined || this.__composePlans.has(route)) {
        continue;
      }
      this.__composePlans.set(
        route,
        planCompose(
          route,
          this.__routes,
          limits,
          this.option('server')?.versioning?.default,
        ),
      );
    }
  }

  /**
   * The cache's fail-closed rule: a route declaring `cache` with no store
   * to hold it never boots (`RAPID_CACHE_UNBOUND` naming the first).
   */
  private __assertCacheBound(): void {
    if (this.__cache !== undefined) return;
    const declared = this.__routes.find((r) => r.cache !== undefined);
    if (declared === undefined) return;
    throw new RapidError('RAPID_CACHE_UNBOUND', {
      message:
        `${declared.method} ${declared.path} declares cache but no cache store is bound — call app.cache(store) before start()/fetch()`,
      details: { action: `${declared.method} ${declared.path}` },
    });
  }

  /**
   * `server.requireResponse`: every route that answers data declares what
   * it answers with. DEVELOPMENT refuses to boot and names them all;
   * PRODUCTION warns once and serves.
   */
  private __assertResponsesDeclared(): void {
    if (this.option('server')?.requireResponse === false) return;
    if (this.__responsesChecked) return;
    const missing = routesWithoutResponse(
      this.__routes as unknown as readonly RapidRouteEntry[],
      {
        uiPrefer: this.uiPrefer,
        api: this.__apiSurface !== undefined || !this.uiEnabled,
      },
    );
    this.__responsesChecked = missing.length === 0 ||
      this.mode !== 'DEVELOPMENT';
    if (missing.length === 0) return;
    const message = `${missing.length} route${
      missing.length === 1 ? ' declares' : 's declare'
    } no response: ${
      missing.join(', ')
    } — give each a schema or a reply kind ('none', 'text', 'bytes', 'stream', 'redirect'), or set server.requireResponse: false`;
    if (this.mode === 'DEVELOPMENT') {
      throw new RapidError('RAPID_CONFIG', {
        message,
        details: { routes: missing },
      });
    }
    this.log.warn(message);
  }

  private __assertBootConfig(): void {
    // PRODUCTION's half of the unknown-option check: said once.
    if (this.__unknownKeys.length > 0) {
      this.log.warn(unknownKeysMessage(this.__unknownKeys));
      this.__unknownKeys = [];
    }
    this.__assertAuthBound();
    this.__assertCacheBound();
    this.__assertResponsesDeclared();
    this.__planCompose();
    this.__logAccessSummary();
    if (this.option('stateMode') === 'SHARE') {
      const candidates: RapidMiddleware[] = [
        ...this.__middleware,
        ...this.__routes.flatMap((r) =>
          r.middlewares as unknown as RapidMiddleware[]
        ),
        ...[...this.__socketCommands.values()].flatMap((c) =>
          c.middlewares as unknown as RapidMiddleware[]
        ),
      ];
      const offender = candidates.find(middlewareUsesStateKey);
      if (offender !== undefined) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            "stateMode: 'SHARE' is incompatible with a stateKey-writing middleware (one marked with markStateKeyUser) — every invocation would read and write the SAME state object, corrupting per-invocation values under concurrency",
          details: { stateMode: 'SHARE' },
        });
      }
    }
  }

  /**
   * Boot the ENABLED transports: HTTP unless `server.enabled` is
   * false. Emits `start`. Concurrent calls share one boot: all of them
   * resolve once the app is up, or all reject. An app without
   * {@link onStop} hooks can be started again after `stop()`; a call during
   * the stop waits for it to finish, then boots.
   *
   * A boot failure emits `error`, closes what the boot opened and rejects.
   * The app is then not started, and `start()` may be called again. The
   * {@link onStop} hooks have not run: call `stop()` to give the app up.
   *
   * @throws {UnsupportedRuntimeError} On Cloudflare Workers and in the
   *   browser, where no server can listen. {@link fetch} still serves on
   *   Workers.
   * @throws {RapidError} RAPID_CONFIG when called after `stop()` on an app
   *   whose `onStop` hooks ran: what they closed cannot be revived.
   */
  public start(): Promise<this> {
    if (this.__starting !== undefined) return this.__starting;
    const starting = this.__start(this.__stopping).finally(() => {
      if (this.__starting === starting) this.__starting = undefined;
    });
    return this.__starting = starting;
  }

  /** The single-flight body of {@link start}; `teardown` is the stop() in flight. */
  private async __start(teardown?: Promise<this>): Promise<this> {
    // Once the hooks run the call is refused below, so an onStop hook that
    // awaits start() must not wait for the stop that awaits the hook.
    if (teardown !== undefined && !this.__stopHooksRan) {
      await teardown.catch(() => {});
    }
    if (this.__started) return this;
    // The hooks closed what the routes use, and the routes are still
    // registered: serving again would answer each of them with a 500.
    if (this.__stopHooksRan) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'start() after stop(): the onStop hooks of this application have run — create a new Application to serve again',
      });
    }
    this.__started = true; // set FIRST: registration closes with the boot
    const prepared = this.__http; // by an earlier fetch() or websocket()
    try {
      // A restart: stop() removed the upload dir the constructor made.
      if (this.__stopped && this.__ownedUploadPath !== undefined) {
        await ensureDir(this.__ownedUploadPath);
      }
      this.__stopped = false;
      // `stateMode: 'SHARE'` hands every invocation the SAME state
      // object; a middleware writing a per-invocation value there
      // (one marked with `markStateKeyUser`) corrupts under
      // concurrency (last write wins, across unrelated invocations).
      // Unlike the removed R2-H3 heuristic, this is a deterministic
      // check — no false negatives to lie about — so it fails the
      // boot outright rather than warning. Scans every place a
      // middleware can be registered, not just app.use(): a
      // route-scoped or socket-command-scoped chain is an equally
      // normal, documented way to reach this hazard.
      this.__assertBootConfig();
      if (this.option('server')!.enabled !== false) {
        // NOTE: a boot-time "socket commands are unguarded" warning
        // lived here and was REMOVED (adversarial review R2-H3). It
        // asked only whether SOME middleware reaches SOCKET, which any
        // unscoped middleware (a logger) answers yes to — so it went
        // silent for the exact `use(someLogger(), onlyHTTP(auth))`
        // hole it existed to catch, while firing for `guardHTTP(auth)`,
        // which fails CLOSED and is safe. Its message therefore pushed
        // developers from `guard*` to `only*` — from safe to unsafe.
        // Coverage checking needs to know which middleware is
        // security-relevant; that belongs to the auth-context design
        // round, not to a heuristic over transport scope.
        // `??=`: a transport prepared by fetch() is reused, not rebuilt —
        // its routes are already in the router.
        this.__http ??= new HTTPTransport(this);
        await this.__http.start();
      }
      this.__bindShutdownSignals();
      this._emit('start');
      this.log.info('started', { address: this.address });
      return this;
    } catch (error) {
      const err = RapidError.from(error);
      this._emit('error', err);
      for (const detach of this.__signalDetach.splice(0)) detach();
      // An external socket is another server's: this boot opened nothing.
      if (!this.__externalSocket) {
        await this.__http?.stop(this.option('shutdownTimeout')! * 1000)
          .catch(() => {});
      }
      this.__http = prepared;
      this.__started = false;
      // By name, not `instanceof`: the app may hold another copy of compat.
      if (error instanceof Error && error.name === 'UnsupportedRuntimeError') {
        throw error;
      }
      throw err;
    }
  }

  /**
   * Serve ONE request without a listener — the fetch-handler form that
   * Cloudflare Workers, `Deno.serve`, `Bun.serve` and in-process tests
   * speak. Same routes, middleware, context and disclosure as
   * {@link start}; only the socket's owner differs. HTTP only: socket
   * commands need a listener (RAPID_CONFIG on the first call), and
   * `address`/`port`/`metrics` stay `null`/`undefined`. Routes are read
   * on the first call — register them before, as with `start()`. A later
   * `start()` reuses the prepared routes.
   *
   * @example
   * ```ts ignore
   * export default {
   *   fetch: (request: Request, _env: unknown, ctx: { waitUntil(promise: Promise<unknown>): void }) =>
   *     app.fetch(request, { waitUntil: ctx.waitUntil.bind(ctx) }),
   * };
   * ```
   * @throws {RapidError} RAPID_CONFIG when socket commands are registered
   *   or a boot invariant fails (same checks as `start()`), and on Workers
   *   when the {@link requestIdGenerator} throws or mints an unsafe id.
   */
  public fetch(
    request: Request,
    info?: RapidApplicationFetchInfo,
  ): Response | Promise<Response> {
    // A request after stop() must not quietly build a NEW transport and
    // serve from an app whose uploads dir is gone and whose stop hooks
    // have run. start() clears the flag, so a restart works.
    if (this.__stopped && !this.__started) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'fetch() after stop(): the application has been torn down — create a new one, or call start() again before serving',
      });
    }
    const http = this.__http ?? this.__prepareFetch();
    const response = http.handle(
      request,
      info?.remoteAddress ?? null,
      info?.waitUntil,
    );
    if (this.__exporter !== undefined) {
      this.__flushSpans(response, info?.waitUntil);
    }
    return response;
  }

  /**
   * Hand `waitUntil` a flush of the spans this request leaves queued: a
   * Worker's timers do not fire once the response is out.
   */
  private __flushSpans(
    response: Response | Promise<Response>,
    waitUntil: RapidApplicationFetchInfo['waitUntil'],
  ): void {
    if (waitUntil === undefined) return this.__warnNoWaitUntil('spans');
    waitUntil((async () => {
      try {
        await response;
        await (this.__exporter as { forceFlush?: () => Promise<void> })
          .forceFlush?.();
      } catch {
        // A failed request reaches the caller through fetch() itself, and a
        // failed export must not fail the host's background work.
      }
    })());
  }

  /** On Workers, warn once that `what` is cut off for want of a `waitUntil`. */
  private __warnNoWaitUntil(what: string): void {
    if (!isWorkers || this.__warnedNoWaitUntil) return;
    this.__warnedNoWaitUntil = true;
    this.log.warn(
      `${what} can be lost: app.fetch() got no waitUntil, so a Worker may end it with the response — pass { waitUntil: ctx.waitUntil.bind(ctx) }`,
    );
  }

  /**
   * The websocket handler for a compat `WebServer` the app does not own —
   * the socket half of {@link fetch}. Mount it next to `app.fetch()` and
   * the socket commands, channels and `ui.live` bridge are served at
   * `server.socketPath` exactly as `start()` serves them; `fetch()` then
   * stops refusing socket commands. It prepares the app as the first
   * `fetch()` does, so register routes, socket commands and the
   * {@link pubsub} adapter before it; a second call returns the same
   * handler.
   *
   * @example
   * ```ts ignore
   * import { WebServer } from '@tundralibs/compat/webserver';
   *
   * const web = new WebServer('app', {
   *   mode: 'TCP',
   *   port: 8080,
   *   handler: (request, info) =>
   *     app.fetch(request, { remoteAddress: info.remoteAddress }),
   *   websocket: await app.websocket(),
   * });
   * await web.start();
   * ```
   * @throws {UnsupportedRuntimeError} On Cloudflare Workers and in the
   *   browser, where a compat `WebServer` cannot run.
   * @throws {RapidError} RAPID_CONFIG after `stop()`, when rapid's own
   *   listener is running, when `fetch()` already prepared the app
   *   without it, or on a boot invariant `fetch()` would also fail.
   * @since 0.17.0
   */
  public async websocket(): Promise<
    WebSocketHandler<RapidApplicationSocketData>
  > {
    if (isWorkers || isBrowser) {
      const { UnsupportedRuntimeError } = await import('@tundralibs/compat');
      throw new UnsupportedRuntimeError(
        'Application.websocket',
        undefined,
        'a compat WebServer runs on Deno, Bun and Node',
      );
    }
    if (this.__stopped && !this.__started) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'websocket() after stop(): the application has been torn down — create a new one, or call start() again before serving',
      });
    }
    if (this.__started && this.option('server')!.enabled !== false) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          "websocket() while rapid's own listener runs: start() mounts the socket itself — set server.enabled: false to serve through your own WebServer",
      });
    }
    if (this.__http !== undefined && !this.__externalSocket) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'websocket() after the first fetch(): the app was prepared without a socket — call app.websocket() before serving',
      });
    }
    this.__externalSocket = true;
    try {
      return await (this.__http ?? this.__prepareFetch()).mountSocket();
    } catch (error) {
      if (this.__http === undefined) this.__externalSocket = false;
      throw error;
    }
  }

  /** Build (once) the listener-less HTTP transport behind {@link fetch}. */
  private __prepareFetch(): HTTPTransport<S> {
    // Without AsyncLocalStorage the invoke cycle would reject with a RAW
    // TypeError out of ambient.run — above the disclosure try, no Response
    // at all. Refuse here, typed, before any transport is built.
    if (isBrowser || !hasAsyncContext()) {
      throw new RapidError('RAPID_CONFIG', {
        message: isBrowser
          ? 'app.fetch() cannot serve in a browser: no AsyncLocalStorage for request correlation — run rapid on Deno, Bun, Node or Cloudflare Workers'
          : 'app.fetch() cannot serve without AsyncLocalStorage for request correlation — on Cloudflare Workers, add the nodejs_compat compatibility flag with a compatibility date of 2024-09-23 or later',
      });
    }
    if (this.__socketCommands.size > 0 && !this.__externalSocket) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'fetch() serves HTTP only — socket commands need a listening server; use start(), or mount app.websocket() in your own WebServer',
        details: { socketCommands: [...this.__socketCommands.keys()] },
      });
    }
    this.__assertBootConfig();
    if (this.__ui?.live === true && !this.__externalSocket) {
      // The rpc socket mounts only in start()'s listening server — on a
      // fetch()-only deployment (Workers, tests, any embedder) the
      // bridge has no server end and can never connect. Loud, once.
      this.log.warn(
        'ui.live: true on the fetch()-only path: /ws never mounts here, so the live bridge cannot connect',
      );
    }
    if (this.__channels.size > 0 && !this.__externalSocket) {
      // Same unreachability as ui.live — declared channels have no socket
      // to publish over here, so publish() silently no-ops. Warn, not
      // throw: channels may be declared by shared boot code that also
      // runs on listening replicas.
      this.log.warn(
        this.__pubsub === undefined
          ? 'channels declared on the fetch()-only path: /ws never mounts here, so publish() will no-op'
          : 'channels declared on the fetch()-only path: /ws never mounts here, so publish() reaches only other replicas, through the pub/sub adapter',
        { channels: [...this.__channels.keys()] },
      );
    }
    const http = new HTTPTransport<S>(this);
    http.prepare();
    this.__http = http;
    return http;
  }

  /**
   * Stop the server. `shutdownTimeout` is the graceful-drain window:
   * the HTTP server drains in-flight requests for up to that long, then
   * force-closes the rest on Bun and Node. Deno has no force-close: a
   * handler still running then carries on beside the hooks. What is left of
   * the window goes to the {@link onFinish} work still running. The
   * {@link onStop} hooks then have a `shutdownTimeout` of their own, shared
   * by all of them. A nuclear process-exit backstop is armed for each of the
   * two — `shutdownTimeout` plus a 10% grace, unref'd so it cannot hold the
   * loop open — to guarantee exit if the drain's own force-close or a hook
   * itself wedges. A `stop()` during the boot waits for {@link start} to
   * settle first. Memoised: a second `stop()` arriving during the
   * drain (SIGTERM and SIGINT both bound to it, a supervisor calling twice)
   * joins the in-progress teardown instead of removing the uploads dir and
   * running the hooks under the requests still draining.
   */
  public stop(): Promise<this> {
    const boot = this.__starting;
    if (this.__stopping !== undefined && boot === undefined) {
      return this.__stopping;
    }
    this.__starting = undefined; // a later start() boots after this stop
    const stopping = this.__stop(boot).finally(() => {
      if (this.__stopping === stopping) this.__stopping = undefined;
    });
    return this.__stopping = stopping;
  }

  /** Make each `shutdownSignals` entry stop the app; a signal this platform lacks is skipped with a warning. */
  private __bindShutdownSignals(): void {
    for (const signal of this.option('shutdownSignals')!) {
      try {
        this.__signalDetach.push(
          onSignal(signal, () => {
            this.log.info(`${signal} received — stopping`);
            this.stop().catch((error) =>
              this.log.error('stop() after a shutdown signal failed', {
                error: RapidError.from(error).message,
              })
            );
          }),
        );
      } catch {
        this.log.warn(
          `shutdownSignals: ${signal} is not available on this platform`,
        );
      }
    }
  }

  /** The single-flight body of {@link stop}; `boot` is the start() in flight. */
  private async __stop(boot?: Promise<this>): Promise<this> {
    if (boot !== undefined) await boot.catch(() => {});
    const drainMs = this.option('shutdownTimeout')! * 1000; // configured in seconds
    for (const detach of this.__signalDetach.splice(0)) detach();
    // `__stopped` is set when teardown COMPLETES, on both paths below — not
    // at entry: during the drain the app must keep answering (ready()
    // reports 503 there), and only a request after the drain is served
    // by a torn-down app.
    if (!this.__started) {
      await this.__settleFinishWork(drainMs);
      // The upload temp dir is created at CONSTRUCTION, not start() — an
      // instance that never started still owns one (e.g. a validation
      // probe in tests). Idempotent: a second stop() finds nothing.
      if (this.__ownedUploadPath !== undefined) {
        await remove(this.__ownedUploadPath).catch(() => {});
      }
      try {
        await this.__runStopHooks(); // served through fetch(), never listened
      } catch (error) {
        throw RapidError.from(error);
      } finally {
        this.__stopped = true;
      }
      return this;
    }
    // `drainMs` is the graceful-drain window handed to the HTTP transport; the
    // nuclear exit is armed a 10% grace beyond it so the drain's force-close
    // settles first, and the exit only fires when teardown is genuinely wedged.
    // Nuclear exit via compat (never a raw runtime global — golden rule);
    // unref'd so it can't itself keep the process alive when teardown wins.
    const armExit = () => {
      const armed = setTimeout(() => exit(1), Math.ceil(drainMs * 1.1));
      unrefTimer(armed);
      return armed;
    };
    let timer = armExit();
    try {
      const http = this.__http;
      this.__http = undefined;
      this.__started = false;
      // A failed drain must not skip the hooks: the first failure
      // resurfaces after everything below has run.
      const failures: unknown[] = [];
      const began = performance.now();
      try {
        await http?.stop(drainMs);
      } catch (error) {
        failures.push(error);
      }
      // Before the hooks: they close what this work may be writing to.
      await this.__settleFinishWork(drainMs - (performance.now() - began));
      // The owned upload dir goes only AFTER the drain — a request
      // mid-multipart-parse is still writing temp files into it, and
      // removing it first would 500 the very requests the drain exists
      // to protect.
      if (this.__ownedUploadPath !== undefined) {
        await remove(this.__ownedUploadPath).catch(() => {});
      }
      // The hooks go LAST: in-flight requests may still use what they close.
      // They get a window of their own — a drain that used all of its would
      // otherwise have the exit cut them off.
      clearTimeout(timer);
      timer = armExit();
      try {
        await this.__runStopHooks();
      } catch (error) {
        failures.push(error);
      }
      this._emit('stop');
      if (failures.length > 0) throw RapidError.from(failures[0]);
      return this;
    } finally {
      clearTimeout(timer);
      this.__stopped = true;
    }
  }

  /**
   * Read an application OPTION (constructor-time framework knob). The
   * app's file configuration is a different thing — {@link config}.
   */
  public option<K extends keyof RapidApplicationOptions>(
    name: K,
  ): RapidApplicationOptions[K] {
    return super._getOption(name);
  }

  /**
   * The per-invocation state, built by `stateMode` — a context reads this
   * ONCE, the first time its `state` is used (the app is the state
   * factory; policy and mechanism live in one place). See
   * {@link RapidApplicationOptions.stateMode} for the mode semantics.
   */
  public get state(): S {
    return buildState(this._state, this.option('stateMode') ?? 'CLONE');
  }

  /** What {@link state} is built from, and how. @internal */
  public get _stateDefaults(): StateDefaults {
    return {
      values: this._state,
      mode: this.option('stateMode') ?? 'CLONE',
    };
  }

  /**
   * The framework-owned log correlation source: the ambient invocation
   * bag (requestId, name — opened per invocation by the transports)
   * composed with live trace identity when tracing is on. A stable
   * bound arrow — slogger caches configs by function identity.
   */
  private readonly __logContext = (): Record<string, unknown> => {
    return {
      ...(ambient.get()),
      ...(this._tracer?.logContext()),
    };
  };

  /** Cross-key validation — loud at boot, per the config-error rule. */
  private __validate(): void {
    // `mode` steers error disclosure and log levels — a silently wrong
    // value ('development' from natural YAML casing running as
    // PRODUCTION) is a posture change with no hint why. Any casing of
    // the two values normalizes; anything else fails the boot.
    const mode = this._getOption('mode') as unknown;
    const upper = typeof mode === 'string' ? mode.toUpperCase() : undefined;
    if (upper !== 'DEVELOPMENT' && upper !== 'PRODUCTION') {
      throw new RapidError('RAPID_CONFIG', {
        message: `mode must be 'DEVELOPMENT' or 'PRODUCTION'`,
        details: { key: 'mode', value: mode },
      });
    }
    if (mode !== upper) this._setOption('mode', upper);
    // `stateMode` steers how ctx.state is built; an unknown value would
    // silently fall through to CLONE ('share' from YAML meaning SHARE).
    const stateMode = this._getOption('stateMode') as unknown;
    if (
      stateMode !== 'CLONE' && stateMode !== 'PROTOTYPE' &&
      stateMode !== 'SHARE'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: `stateMode must be 'CLONE', 'PROTOTYPE' or 'SHARE'`,
        details: { key: 'stateMode', value: stateMode },
      });
    }
    // Required + slogger's appName contract, surfaced as OUR error
    // (missing name from a bad Application file must fail loudly here,
    // not deep inside Slogger construction).
    const name = this._getOption('name');
    if (typeof name !== 'string' || name.trim() === '' || name.length > 30) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'name must be a non-empty string of at most 30 characters (it is also the logging appName)',
        details: { key: 'name', value: name },
      });
    }
    // A present-but-weak signing key is worse than none: every signed cookie
    // / session id / CSRF token would be forgeable. Refuse it loudly at boot.
    const secret = this._getOption('secret');
    if (
      secret !== undefined && (typeof secret !== 'string' || secret.length < 32)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'secret must be a string of at least 32 characters (it is the HMAC key for signed cookies, sessions, and CSRF tokens)',
        details: { key: 'secret' },
      });
    }
    const {
      port,
      hostname,
      unixSocketPath,
      trustProxy,
      maxBodySize,
      metrics: metricsOption,
      socketPath,
      socketOrigins,
      versioning,
      requireResponse,
    } = this._getOption('server') ?? {};
    if (requireResponse !== undefined && typeof requireResponse !== 'boolean') {
      throw new RapidError('RAPID_CONFIG', {
        message: 'server.requireResponse must be a boolean',
        details: { key: 'server.requireResponse', value: requireResponse },
      });
    }
    if (
      trustProxy !== undefined && typeof trustProxy !== 'boolean' &&
      (!Number.isInteger(trustProxy) || trustProxy < 0)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'server.trustProxy must be a boolean or a non-negative integer hop count',
        details: { key: 'server.trustProxy', value: trustProxy },
      });
    }
    if (metricsOption !== undefined && typeof metricsOption !== 'boolean') {
      if (
        typeof metricsOption !== 'object' || metricsOption === null ||
        Array.isArray(metricsOption)
      ) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            'server.metrics must be a boolean or an object of per-family booleans',
          details: { key: 'server.metrics', value: metricsOption },
        });
      }
      for (const [family, on] of Object.entries(metricsOption)) {
        if (!METRIC_FAMILIES.has(family)) {
          throw new RapidError('RAPID_CONFIG', {
            message: `server.metrics: unknown family '${family}' (valid: ${
              [...METRIC_FAMILIES].join(', ')
            })`,
            details: { key: 'server.metrics', value: family },
          });
        }
        if (typeof on !== 'boolean') {
          throw new RapidError('RAPID_CONFIG', {
            message: `server.metrics.${family} must be a boolean`,
            details: { key: `server.metrics.${family}`, value: on },
          });
        }
      }
    }
    if (
      maxBodySize !== undefined &&
      (!Number.isInteger(maxBodySize) || maxBodySize < 0)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'server.maxBodySize must be a non-negative integer number of bytes (0 disables the cap)',
        details: { key: 'server.maxBodySize', value: maxBodySize },
      });
    }
    if (
      socketPath !== undefined &&
      (typeof socketPath !== 'string' || !socketPath.startsWith('/'))
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: `server.socketPath must be a path starting with '/'`,
        details: { key: 'server.socketPath', value: socketPath },
      });
    }
    for (const origin of socketOrigins ?? []) {
      // Browsers send the serialized origin verbatim — lowercase, no
      // path — so anything else could never match.
      let ok = false;
      try {
        ok = new URL(origin).origin === origin;
      } catch {
        // unparsable: refused below
      }
      if (!ok) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            `server.socketOrigins entry '${origin}' is not a serialized origin (scheme://host[:port])`,
          details: { key: 'server.socketOrigins', value: origin },
        });
      }
    }
    const versionMode = versioning?.mode;
    if (
      versionMode !== undefined && versionMode !== 'header' &&
      versionMode !== 'accept' && versionMode !== 'path'
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: `server.versioning.mode must be 'header', 'accept' or 'path'`,
        details: { key: 'server.versioning.mode', value: versionMode },
      });
    }
    if (versionMode === 'path' && versioning?.identifier !== undefined) {
      // Compiled per request otherwise — a bad pattern would throw on the
      // first request, outside the disclosure path.
      try {
        new RegExp(versioning.identifier);
      } catch (cause) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            `server.versioning.identifier is not a valid regular expression in path mode`,
          details: {
            key: 'server.versioning.identifier',
            value: versioning.identifier,
          },
          cause: cause as Error,
        });
      }
    }
    if (
      port !== undefined &&
      (!Number.isInteger(port) || port < 0 || port > 65535)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'port must be an integer between 0 and 65535 (0 = OS-assigned)',
        details: { key: 'port', value: port },
      });
    }
    if (
      unixSocketPath !== undefined &&
      (typeof unixSocketPath !== 'string' || unixSocketPath.trim() === '')
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'unixSocketPath must be a non-empty string',
        details: { key: 'unixSocketPath' },
      });
    }
    if (
      unixSocketPath !== undefined &&
      (port !== undefined || hostname !== undefined)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'unixSocketPath is mutually exclusive with port/hostname',
        details: { key: 'unixSocketPath' },
      });
    }
    // Caught HERE: an illegal name would throw a raw TypeError from
    // `headers.get()`/`set()` on every request, outside the disclosure path.
    const headerNames = this._getOption('headers') ?? {};
    const named: [string, unknown][] = [
      ['headers.requestId', headerNames.requestId],
      ['headers.responseTime', headerNames.responseTime],
      ...(headerNames.requestIdEcho ?? []).map((
        name,
      ): [string, unknown] => ['headers.requestIdEcho', name]),
    ];
    for (const [key, value] of named) {
      if (value === undefined) continue;
      // Only the response-time stamp can be switched off with `false`.
      if (value === false && key === 'headers.responseTime') continue;
      if (typeof value !== 'string' || !HEADER_NAME.test(value)) {
        throw new RapidError('RAPID_CONFIG', {
          message: `${key} must be a valid header name (got '${value}')`,
          details: { key, value },
        });
      }
    }
    const uploads = this._getOption('uploads') ?? {};
    if (
      uploads.maxSize !== undefined &&
      (!Number.isInteger(uploads.maxSize) || uploads.maxSize < 1)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'uploads.maxSize must be a positive integer number of bytes',
        details: { key: 'uploads.maxSize', value: uploads.maxSize },
      });
    }
    // `null` is YAML's `allowedExtensions:` with no value — the empty list
    // (the parser treats nullish as deny); anything else non-array is a typo.
    if (
      uploads.allowedExtensions !== undefined &&
      uploads.allowedExtensions !== null &&
      !Array.isArray(uploads.allowedExtensions)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'uploads.allowedExtensions must be an array of dot-prefixed extensions (omit it, or [], to refuse every upload)',
        details: {
          key: 'uploads.allowedExtensions',
          value: uploads.allowedExtensions,
        },
      });
    }
    for (const ext of uploads.allowedExtensions ?? []) {
      // The parser compares `extname(name).toLowerCase()` — `png` or
      // `.PNG` could never match, so every upload would 415 with no hint.
      if (!/^\.[a-z0-9]+$/.test(ext)) {
        throw new RapidError('RAPID_CONFIG', {
          message:
            `uploads.allowedExtensions entry '${ext}' must be lowercase and dot-prefixed (e.g. '.png')`,
          details: { key: 'uploads.allowedExtensions', value: ext },
        });
      }
    }
    if (
      uploads.maxFiles !== undefined &&
      (!Number.isInteger(uploads.maxFiles) || uploads.maxFiles < 1)
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'uploads.maxFiles must be a positive integer',
        details: { key: 'uploads.maxFiles', value: uploads.maxFiles },
      });
    }
    const shutdownSignals = this._getOption('shutdownSignals')!;
    if (
      !Array.isArray(shutdownSignals) ||
      shutdownSignals.some((signal) => !SIGNALS.includes(signal))
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message: `shutdownSignals must be a list of ${SIGNALS.join(', ')}`,
        details: { key: 'shutdownSignals', value: shutdownSignals },
      });
    }
    const shutdownTimeout = this._getOption('shutdownTimeout')!;
    if (
      !Number.isInteger(shutdownTimeout) || shutdownTimeout < 1 ||
      shutdownTimeout > 30
    ) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'shutdownTimeout must be an integer number of SECONDS from 1 to 30',
        details: { key: 'shutdownTimeout', value: shutdownTimeout },
      });
    }
    // The paging/query sub-groups: defaults were merged in, so every
    // key is present — reject nonsense loudly (config-error rule).
    const { paging, query } = this._getOption('server') ?? {};
    for (
      const [key, value] of [
        ['server.paging.defaultSize', paging?.defaultSize],
        ['server.paging.maxSize', paging?.maxSize],
        ['server.paging.maxPage', paging?.maxPage],
        ['server.query.maxFilters', query?.maxFilters],
        ['server.query.maxSorts', query?.maxSorts],
        ['server.query.maxValueLength', query?.maxValueLength],
        ['server.query.maxArrayItems', query?.maxArrayItems],
      ] as const
    ) {
      if (!Number.isInteger(value) || (value as number) < 1) {
        throw new RapidError('RAPID_CONFIG', {
          message: `${key} must be a positive integer`,
          details: { key, value },
        });
      }
    }
    // The three paging header names are written to the RESPONSE now, not
    // only read from the request — an illegal name would throw a raw
    // TypeError out of headers.set() on every paged reply, outside the
    // disclosure path. Same check the other configurable header names get.
    for (
      const [key, value] of [
        ['server.paging.pageHeader', paging?.pageHeader],
        ['server.paging.sizeHeader', paging?.sizeHeader],
        ['server.paging.totalHeader', paging?.totalHeader],
      ] as const
    ) {
      if (typeof value !== 'string' || !HEADER_NAME.test(value)) {
        throw new RapidError('RAPID_CONFIG', {
          message: `${key} must be a valid HTTP header name`,
          details: { key, value },
        });
      }
    }
    if (paging!.defaultSize! > paging!.maxSize!) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'server.paging.defaultSize cannot exceed maxSize',
        details: {
          defaultSize: paging!.defaultSize,
          maxSize: paging!.maxSize,
        },
      });
    }
  }
}
