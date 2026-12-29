/**
 * @fileoverview `Context` — the transport-neutral base of every per-invocation
 * context: correlation id, state, auth, the response slot, and the
 * `respond()` point of no return. `HTTPContext` and `SOCKETContext` add what
 * their transport has.
 * @module
 */
import { ambient } from '@tundralibs/ambient';
import type { StatusCode } from '@tundralibs/compat/http';
import type { Meter } from '../utils/Meter.ts';
import type { Slogger } from '@tundralibs/slogger';
import type { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import {
  readState,
  sharedText,
  type StateRead,
  strayKeys,
} from '../utils/stateDefaults.ts';
import type {
  RapidApplicationFetchInfo,
  RapidContextArgs,
  RapidContextResponse,
  RapidContextState,
  RapidContextType,
} from '../types/mod.ts';

/** Base construction data — subtypes compose it from their own inits. */
/**
 * The per-request channels a handler can read that a cached reply would
 * otherwise freeze for every later caller — one bit each, noted by the
 * getters so a cached route can be checked against its key.
 */
export const CTX_READ = Object.freeze({
  AUTH: 1,
  QUERY: 2,
  PAGING: 4,
  HEADERS: 8,
  COOKIES: 16,
  ADDRESS: 32,
  /** `authFailed` read while it held an error: no key covers it. */
  AUTH_FAILED: 64,
});

export type ContextInit = {
  /** Uniform invocation identity (route / command). */
  action: string;
  /** Pre-validated correlation id; minted (ulid) when absent. */
  requestId?: string;
};

/** A copy that keeps the prototype, which holds the app's keys under `stateMode: 'PROTOTYPE'`. */
const shallowCopy = <T extends object>(state: T): T =>
  Object.create(
    Object.getPrototypeOf(state),
    Object.getOwnPropertyDescriptors(state),
  );

/**
 * The abstract per-invocation context. Constructed by the transport for
 * its type; carries the application reference — config flows through
 * `ctx.app.config(...)`, never threaded.
 */
export abstract class Context<
  S extends RapidContextState = RapidContextState,
  R = unknown,
> {
  /** The owning application — config, publish, and the id factory flow through it. */
  public readonly app: Application<S>;
  /** Backing slot for {@link state}; unset until the first read. */
  private __state?: S;
  /**
   * Under `stateMode: 'SHARE'`, `state` as the invocation began: the default
   * itself is written to there, so it cannot tell what this one replaced.
   */
  private __stateBase?: Readonly<Record<string, unknown>>;
  /**
   * What was read through {@link state} while a cached handler runs: each
   * key against its default at the first read, and under `null`, when the
   * keys were listed, those that came or went.
   */
  private __stateReads?: Map<string | null, StateRead | string[]>;
  /** The recording view handed out while {@link __stateReads} is live. */
  private __stateView?: S;

  /** The invocation's state bag, loaded from {@link Application.state}. */
  public get state(): S {
    return this.__stateReads === undefined
      ? this.__loadState()
      : this.__stateView ??= this.__recordState(this.__stateReads);
  }

  public set state(value: S) {
    // Under SHARE, what the replacement is compared with.
    if (this.app._stateDefaults.mode === 'SHARE') this.__loadState();
    this.__state = value;
    this.__stateView = undefined;
  }

  /**
   * The state bag, built from the app on first use — the app is the state
   * factory (`stateMode`), and an invocation that never reads `state`
   * pays for no copy.
   */
  private __loadState(): S {
    if (this.__state === undefined) {
      this.__state = this.app.state;
      if (this.app._stateDefaults.mode === 'SHARE') {
        this.__stateBase = shallowCopy(this.__state);
      }
    }
    return this.__state;
  }

  /**
   * The invocation's correlation id — a ULID by default (sortable in
   * logs); transports MAY adopt a validated inbound value instead (HTTP
   * reads its header at construction). Adopted ids are not guaranteed
   * unique per invocation (retries reuse them) — that is the point of
   * correlation. NEVER use it to name filesystem resources.
   */
  public readonly requestId: string;
  /**
   * Uniform invocation identity — the route pattern or the
   * command. Generic consumers (logging, tracing, error context) read
   * this without switching on {@link type}; per-type fields stay as the
   * richer aliases. On unmatched HTTP requests this is the RAW pathname
   * — attacker-controlled; treat accordingly in log pipelines.
   */
  public readonly action: string;

  /**
   * Take the name of the action this invocation turned out to run, one
   * registered inside its route: the access line, metrics and logs after this
   * carry it. Never a name only the caller chose. @internal
   */
  public _enter(action: string): void {
    (this as { action: string }).action = action;
    ambient.set('action', action);
  }

  /** The transport discriminator (`'HTTP' | 'SOCKET'`) — each subtype fixes it. */
  public abstract readonly type: RapidContextType;
  /**
   * The uniform invocation arguments — one shape on every transport
   * (see {@link RapidContextArgs} for the per-transport sourcing). Built
   * LAZILY on first access and cached; structural violations (query
   * caps, a non-object socket payload) throw HERE, so invocations that
   * never read args never pay for — or fail on — them.
   *
   * @throws {RapidError} RAPID_QUERY_INVALID (HTTP) when the query
   *   exceeds a structural cap; RAPID_VALIDATION_FAILED (SOCKET) when
   *   the frame payload is not an object — first access only.
   */
  public abstract get args(): Readonly<RapidContextArgs>;
  /** The interpreted outcome status — subtypes narrow it per transport. */
  protected _status: StatusCode = 200;
  /** The universal part of the response — what every transport emits. */
  protected _content: RapidContextResponse['content'] | null = null;
  /** Set by {@link respond} — the point of no return. */
  protected _responded = false;
  /** The error the invocation is answered for, set by the transport. @internal */
  public _failure?: RapidError;
  /** The host's `waitUntil`, when `app.fetch()` got one. @internal */
  public _waitUntil?: RapidApplicationFetchInfo['waitUntil'];

  /**
   * Whether the response has already been materialised — after this the
   * context is frozen (`ctx.response =`/`setHeader` throw). A middleware
   * that awaited `next()` past an OUTER `timeout()`'s 504 sees `true`
   * here and knows the request was answered without it.
   */
  public get responded(): boolean {
    return this._responded;
  }

  /**
   * The application logger, delegated — context code (and subclasses)
   * log via `this._log`; correlation arrives through the framework's
   * contextProvider, no threading.
   */
  protected get _log(): Slogger {
    return this.app.log;
  }

  /** Bind the application and adopt or mint the requestId. */
  constructor(app: Application<S>, init: ContextInit) {
    this.app = app;
    this.action = init.action;
    // Transport-supplied, or minted by the app — the id FACTORY lives on
    // the Application (policy in one place), contexts only carry.
    this.requestId = init.requestId ?? app.newRequestId();
  }

  /**
   * Server-initiated push to subscribers of `channel` — the same
   * {@link Application.publish}, reachable from a handler/middleware.
   * Fire-and-forget; a no-op when nobody is subscribed.
   *
   * ON THE BASE CONTEXT BY DESIGN: fan-out is cross-transport. An HTTP
   * handler publishing to socket subscribers (a POST that broadcasts a new
   * comment) is the canonical pattern — so `publish` is available on every transport, unlike the
   * HTTP-server counters, which moved off the base (read `ctx.app.metrics`).
   */
  public publish(channel: string, data: unknown): Promise<void> {
    return this.app.publish(channel, data);
  }

  /** Backing slot for {@link auth} — set once via {@link _setAuth}. */
  protected _auth?: Record<string, unknown>;
  /** What the binding's `authenticate` threw, when it failed (see {@link authFailed}). */
  private __authFailed?: unknown;
  /** The per-invocation memo behind {@link memo}, allocated on first use. */
  private __memo?: Map<string, Promise<unknown>>;
  /** While a cached handler runs: the memo promises it started itself. */
  private __ownLoads?: Set<Promise<unknown>>;
  /** Whether the cached handler took a memo value loaded before it ran. */
  private __earlyMemo = false;
  /** In a fork: the memo of the invocation it came from, read after its own. */
  private __outerMemo?: Map<string, Promise<unknown>>;

  /**
   * This invocation as another action sees it: the same identity and marks,
   * a shallow copy of the state, a memo that falls back to this one, and a
   * reply of its own. `__stateBase` stays this invocation's, so what its
   * middleware set still counts as per request.
   * @internal
   */
  protected _fork(action: string): this {
    const state = this.__loadState();
    return Object.assign(Object.create(this), {
      action,
      __state: shallowCopy(state),
      __memo: undefined,
      __outerMemo: this.__memo ??= new Map(),
      _status: 200,
      _content: null,
      _paging: undefined,
      _reads: 0,
      __stateReads: undefined,
      __stateView: undefined,
      __ownLoads: undefined,
    });
  }

  /**
   * The authenticated identity for this invocation, or `undefined` when
   * anonymous — a set-once, read-only bag the app's `auth()` binding
   * fills from its `authenticate` answer. The caller type-casts on use
   * (`ctx.auth as MyUser`). Distinct from `ctx.state`: never shared across
   * invocations.
   */
  public get auth(): Record<string, unknown> | undefined {
    this._reads |= CTX_READ.AUTH;
    return this._auth;
  }

  /** The {@link CTX_READ} channels read since the last reset (see `_resetReads`). */
  protected _reads = 0;

  /** The channels read since the last reset — what a cached route checks against its key. @internal */
  public get _readChannels(): number {
    return this._reads;
  }

  /**
   * Start counting reads afresh (before a cached handler runs) — the
   * channels, the `state` keys read through a recording view, and the
   * {@link memo} values that were there already. @internal
   */
  public _resetReads(): void {
    this._reads = 0;
    this.__stateReads = new Map();
    this.__stateView = undefined;
    this.__ownLoads = new Set();
    this.__earlyMemo = false;
  }

  /** The state bag as a view that notes in `reads` what is read through it. */
  private __recordState(reads: Map<string | null, StateRead | string[]>): S {
    const state = this.__loadState() as Record<string, unknown>;
    const defaults = this.app._stateDefaults;
    const note = (key: string | symbol | null) => {
      if (typeof key === 'symbol' || reads.has(key)) return;
      if (key !== null) reads.set(key, readState(state, defaults, key));
      else if (defaults.mode !== 'SHARE') {
        reads.set(key, strayKeys(state, defaults));
      } else reads.set(key, { shared: sharedText(state, defaults, key) });
    };
    return new Proxy(state, {
      get(target, key) {
        note(key);
        return Reflect.get(target, key);
      },
      has(target, key) {
        note(key);
        return Reflect.has(target, key);
      },
      getOwnPropertyDescriptor(target, key) {
        note(key);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      ownKeys(target) {
        const keys = Reflect.ownKeys(target);
        note(null);
        keys.forEach(note);
        return keys;
      },
      set(target, key, value) {
        return Reflect.set(target, key, value);
      },
    }) as S;
  }

  /**
   * Whether every one of `keys` holds the app's default here (`null`: no
   * key came or went, those in `keyed` aside). A state that was never
   * loaded was never written to, and is not loaded to answer. @internal
   */
  public _atDefault(
    keys: readonly (string | null)[],
    keyed: ReadonlySet<string | undefined>,
  ): boolean {
    const state = this.__state as Record<string, unknown> | undefined;
    if (state === undefined) return true;
    const defaults = this.app._stateDefaults;
    return keys.every((key) =>
      key === null
        ? strayKeys(state, defaults).every((stray) => keyed.has(stray))
        : readState(state, defaults, key) === 'default'
    );
  }

  /** The content of the state values in `keys`, as text (see `StateRead`). @internal */
  public _sharedState(keys: readonly (string | null)[]): string[] {
    const defaults = this.app._stateDefaults;
    const state = this.__state ?? defaults.values;
    return keys.map((key) => sharedText(state, defaults, key));
  }

  /**
   * Stop recording and sort what was read through {@link state}, the keys in
   * `keyed` left out: `atDefault` held the app's default, `shared` is an
   * object held in common with it, by content, `scoped` is this request's
   * own, `opaque` could not be compared. @internal
   */
  public _takeStateReads(keyed: ReadonlySet<string | undefined>): {
    atDefault: (string | null)[];
    shared: Map<string | null, string>;
    scoped: Set<string>;
    opaque: string[];
  } {
    const reads = this.__stateReads;
    this.__stateReads = undefined;
    this.__stateView = undefined;
    const atDefault: (string | null)[] = [];
    const shared = new Map<string | null, string>();
    const scoped = new Set<string>();
    const opaque: string[] = [];
    for (const [key, read] of reads ?? []) {
      if (key !== null && keyed.has(key)) continue;
      if (Array.isArray(read)) {
        const stray = read.filter((k) => !keyed.has(k));
        stray.forEach((k) => scoped.add(k));
        if (stray.length === 0) atDefault.push(key);
      } else if (read === 'default') atDefault.push(key);
      else if (read === 'own') scoped.add(key!);
      else if (read === 'opaque') opaque.push(key!);
      else {
        shared.set(key, read.shared);
        if (key !== null && this.__replaced(key)) scoped.add(key);
      }
    }
    return { atDefault, shared, scoped, opaque };
  }

  /** Under `SHARE`: whether `key` was added or replaced since the invocation began. */
  private __replaced(key: string): boolean {
    const now = this.__state as Record<string, unknown>;
    const base = this.__stateBase;
    return base !== undefined && key in now &&
      (!(key in base) || base[key] !== now[key]);
  }

  /**
   * Stop watching {@link memo} and say whether the handler took a value
   * loaded before {@link _resetReads}: what that loader read is unknown.
   * @internal
   */
  public _takeEarlyMemo(): boolean {
    this.__ownLoads = undefined;
    return this.__earlyMemo;
  }

  /**
   * Set the auth bag — once; the framework's own path (the `app.auth()`
   * binding's `authenticate` answer). There is no public setter: the
   * identity is the binding's answer alone, so nothing later in the chain
   * can elevate a request. A second call throws.
   *
   * @internal
   * @throws {RapidError} RAPID_CONFIG when auth is already set.
   */
  public _setAuth(auth: Record<string, unknown>): void {
    if (this._auth !== undefined) {
      throw new RapidError('RAPID_CONFIG', {
        message: 'ctx.auth is already set — the auth bag is written once',
      });
    }
    this._auth = auth;
  }

  /**
   * The error the auth binding's `authenticate` threw for this
   * invocation, or `undefined` when it answered (or no binding exists).
   * Set only for an INFRASTRUCTURE failure (a refused credential is
   * thrown as the response instead): an action declaring `access` was
   * already answered 503 before its handler ran; an action without one
   * runs anonymous and may read this to say "sign-in is unavailable".
   * An `authenticate` that threw `undefined` or `null` is an `Error` here.
   * A cached route's reply is not stored when its handler reads the error
   * here; reading `undefined` changes nothing.
   */
  public get authFailed(): unknown {
    if (this.__authFailed !== undefined) this._reads |= CTX_READ.AUTH_FAILED;
    return this.__authFailed;
  }

  /** Record a failed `authenticate` (see {@link authFailed}). @internal */
  public _markAuthFailed(error: unknown): void {
    this.__authFailed = error;
  }

  /**
   * A per-invocation memo: `load` runs once per `key` for the life of
   * this invocation and every caller of the same key — concurrent ones
   * included — shares the one promise. A rejected load is forgotten so
   * the next caller retries. For values that are derived per request
   * and read in several places (a policy's resolved grants, a tenant's
   * row); never shared across invocations. A part of a composed page
   * reuses what the page memoised; what the part memoises stays in it.
   * A cached route's reply is not stored when its handler takes a value
   * that was memoised before the handler ran.
   */
  public memo<T>(key: string, load: () => T | Promise<T>): Promise<T> {
    const memo = this.__memo ??= new Map();
    const hit = memo.get(key) ?? this.__outerMemo?.get(key);
    if (hit !== undefined) {
      if (this.__ownLoads?.has(hit) === false) this.__earlyMemo = true;
      return hit as Promise<T>;
    }
    const pending = Promise.resolve().then(load);
    memo.set(key, pending);
    this.__ownLoads?.add(pending);
    pending.catch(() => {
      if (memo.get(key) === pending) memo.delete(key);
    });
    return pending;
  }

  /**
   * The INTERPRETED outcome status — 200 until something sets one.
   * Distinct from `response?.status`, which is `null` whenever the
   * content is null: a middleware that sets `{ status: 401, content:
   * null }` leaves `response === null` but the transport still sends
   * 401, so observability code must read THIS to agree with the wire.
   */
  public get status(): StatusCode {
    return this._status;
  }

  /** The metrics recorder ({@link Application.meter}); `undefined` when off. */
  public get meter(): Meter | undefined {
    return this.app.meter;
  }

  /**
   * The application's loaded configuration — every config set beside
   * `Application` (`configs/Auth.yaml` → `ctx.config.get('auth.…')`), so
   * a middleware can read settings without reaching through `ctx.app`.
   * Set names are the file basename LOWERCASED at load; the keys after
   * the set are case-sensitive. Any transport — config is not
   * request-bound.
   */
  public get config(): Application<S>['config'] {
    return this.app.config;
  }

  /**
   * The invocation payload — the RESERVED lazy body channel, uniform
   * via await: HTTP overrides with a cached parse PROMISE, SOCKET with
   * the frame's decoded value (synchronous), and here at the base it is
   * `undefined`. `await ctx.payload` behaves
   * identically on both — awaiting a non-promise passes it
   * through — so one shared middleware needs no type ladder.
   */
  public get payload(): unknown {
    return undefined;
  }

  /**
   * Post-response cleanup — free the per-invocation resources a transport
   * tracked (HTTP deletes the body parse's upload temp files). The base is
   * a no-op; only transports with something to release override it.
   */
  /** Synchronous form — the base has nothing to release. */
  public cleanup(): void;
  /** Asynchronous form — a subtype releasing resources (upload temp files) returns a promise. */
  public cleanup(): Promise<void>;
  /** Implementation — see the overloads above. */
  public cleanup(): void | Promise<void> {
    return;
  }

  /**
   * Set — or OVERRIDE — the response (`null` clears it). Overwriting is
   * legal right up to {@link respond}: that is what lets error handling
   * replace a half-built success response. After `respond()` nothing can
   * change and this throws.
   *
   * The base consumes only `content`; subtypes override to interpret the
   * keys their transport understands (and MUST call `super.response =`
   * so content storage and the freeze guard stay in one place).
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID after {@link respond}.
   */
  public set response(response: RapidContextResponse | null) {
    this._setBaseResponse(response);
  }

  /**
   * The interpreted response so far (`null` until one is set). Subtypes
   * override to compose their extras back in (HTTP adds status/headers).
   */
  public get response(): Readonly<RapidContextResponse> | null {
    return this._content === null ? null : { content: this._content };
  }

  /**
   * The reply's result-set window, kept beside the content so a
   * socket frame can carry it too — HTTP turns it into headers,
   * which SOCKET does not have.
   */
  protected _paging: RapidContextResponse['paging'];

  /** The base setter's body — content storage + the freeze guard, in one place. */
  protected _setBaseResponse(response: RapidContextResponse | null): void {
    this._assertNotResponded();
    const replaced = this._content;
    this._content = response?.content ?? null;
    this._paging = response?.paging;
    // A REPLACED stream body would otherwise never be read NOR cancelled
    // — its file handle (ctx.serve, static) leaks per occurrence, e.g.
    // every time an error path overrides a half-built stream response.
    if (
      replaced !== null && replaced !== this._content &&
      replaced instanceof ReadableStream
    ) {
      replaced.cancel().catch(() => {
        // already locked (being read) or errored — nothing left to free
      });
    }
  }

  /**
   * Materialize the response for this context's transport: a `Response`
   * object for HTTP, a `{ status, content }` frame for SOCKET.
   *
   * Materializing is the point of no return — and the BASE owns it
   * (template method): the freeze happens here, unconditionally, before
   * delegating to the subtype's {@link _respond}. A context type cannot
   * forget to freeze. After this, the `response` setter (and any
   * subtype mutators) throw, and a second `respond()` throws too.
   *
   * @throws {RapidError} RAPID_RESPONSE_INVALID on a second call —
   *   respond() is once-only.
   */
  public respond(): R {
    this._assertNotResponded();
    this._responded = true;
    return this._respond();
  }

  /**
   * Lift the freeze after `respond()` threw: nothing was materialised, so
   * an error reply may still replace the one that failed. @internal
   */
  public _reopen(): void {
    this._responded = false;
  }

  /**
   * Subtype materialization ONLY — no lifecycle duties. Runs after the
   * base has frozen the context.
   */
  protected abstract _respond(): R;

  /** Freeze guard — subtypes use it for their own mutators too. */
  protected _assertNotResponded(): void {
    if (this._responded) {
      throw new RapidError('RAPID_RESPONSE_INVALID', {
        message: 'Response has already been sent for this context instance',
        debug: {
          requestId: this.requestId,
          action: this.action,
          type: this.type,
        },
      });
    }
  }
}
