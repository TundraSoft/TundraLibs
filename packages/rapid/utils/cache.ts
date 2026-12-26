/**
 * @fileoverview The route cache: one lookup-run-store cycle (`cached`)
 * that the HTTP transport wraps a cached route's handler in and the
 * composer wraps a cached part in, so a direct visit and a composed tile
 * share one entry. rapid builds the key — route · surface · path params
 * plus the declared `key` binders — and the bound {@link RapidCacheStore}
 * holds the value. Runs AFTER `access`: a denied caller never reaches it.
 *
 * @module
 */

import type { Slogger } from '@tundralibs/slogger';
import { CTX_READ } from '../context/Context.ts';
import type { HTTPContext } from '../context/HTTPContext.ts';
import { RapidError } from '../errors/mod.ts';
import { meterAction } from './Meter.ts';
import { isStreamBody } from './streams.ts';
import type {
  RapidBinder,
  RapidCacheStore,
  RapidContextResponse,
  RapidContextState,
  RapidRouteCache,
} from '../types/mod.ts';

/** What the cycle needs from the application — structural, no import cycle. */
export type CacheHost = {
  readonly cacheStore: RapidCacheStore | undefined;
  readonly log: Slogger;
  readonly mode: 'DEVELOPMENT' | 'PRODUCTION';
};

/** The binder sources a `cache.key` may carry (each a read channel the handler may then use). */
const KEY_SOURCES: ReadonlyMap<RapidBinder['source'], number> = new Map([
  ['config', 0],
  ['state', 0], // per key — matched by name, see assertRouteCache
  ['query', CTX_READ.QUERY],
  ['paging', CTX_READ.PAGING],
  ['header', CTX_READ.HEADERS],
  ['cookie', CTX_READ.COOKIES],
  ['auth', CTX_READ.AUTH],
  ['clientAddress', CTX_READ.ADDRESS],
]);

/** The channel a route's own binder reads (`session` loads from the cookie; `param` and `surface` are in the default key). */
const BIND_CHANNEL: ReadonlyMap<RapidBinder['source'], number> = new Map([
  ...KEY_SOURCES,
  ['param', 0],
  ['surface', 0],
  ['session', CTX_READ.COOKIES],
]);

const NAMES: readonly [number, string][] = [
  [CTX_READ.AUTH, 'auth'],
  [CTX_READ.QUERY, 'query'],
  [CTX_READ.PAGING, 'paging'],
  [CTX_READ.HEADERS, 'header'],
  [CTX_READ.COOKIES, 'cookie'],
  [CTX_READ.ADDRESS, 'clientAddress'],
];

const nameOf = (channels: number): string =>
  NAMES.filter(([bit]) => (channels & bit) !== 0).map(([, n]) => n).join(', ');

/** A header name compares case-insensitively; a cookie name does not. */
const nameIn = (source: 'header' | 'cookie', name: string | undefined) =>
  source === 'header' ? String(name).toLowerCase() : String(name);

/** The header or cookie names a key carries. */
const namesOf = (
  key: readonly RapidBinder[],
  source: 'header' | 'cookie',
): Set<string> =>
  new Set(
    key.filter((b) => b.source === source).map((b) => nameIn(source, b.name)),
  );

/** The channels a key covers. */
const covered = (key: readonly RapidBinder[]): number =>
  key.reduce((mask, b) => mask | (KEY_SOURCES.get(b.source) ?? 0), 0);

/**
 * Validate a route's `cache` declaration at registration.
 *
 * @throws {RapidError} RAPID_CONFIG — a non-GET route, `seconds` not a
 *   positive number, a `key` that is not an array of binders, or a key
 *   binder whose source cannot key a reply (`payload`, `session`,
 *   `connection`); with `binds` (the route's own binders), one
 *   that reads a channel the key does not carry.
 */
export function assertRouteCache(
  label: string,
  method: string,
  cache: RapidRouteCache,
  binds: readonly RapidBinder[] = [],
): void {
  const fail = (message: string, details: Record<string, unknown> = {}) => {
    throw new RapidError('RAPID_CONFIG', {
      message: `${label}: ${message}`,
      details,
    });
  };
  if (method !== 'GET') {
    fail('cache is for GET routes — only a read is replayable');
  }
  if (
    cache === null || typeof cache !== 'object' ||
    typeof cache.seconds !== 'number' || !(cache.seconds > 0) ||
    !Number.isFinite(cache.seconds)
  ) {
    fail('cache.seconds must be a positive number of seconds');
  }
  const key = cache.key ?? [];
  if (!Array.isArray(key)) fail('cache.key must be an array of binders');
  for (const binder of key) {
    if (
      binder === null || typeof binder !== 'object' ||
      !KEY_SOURCES.has(binder.source)
    ) {
      fail(
        `cache.key takes query(), paging(), header(), cookie(), auth() or config() binders`,
        { source: (binder as { source?: unknown })?.source },
      );
    }
  }
  // A bound state key is per request too — it must appear in the key by
  // NAME (the channel mask cannot tell one key from another).
  const keyed = new Set(
    key.filter((b) => b.source === 'state').map((b) => b.name),
  );
  const unkeyed = binds.find((b) => b.source === 'state' && !keyed.has(b.name));
  if (unkeyed !== undefined) {
    fail(
      `cache.key must carry state('${unkeyed.name}') — the route binds it, so the cached reply would serve one request's value to the next`,
      { missing: `state('${unkeyed.name}')` },
    );
  }
  // A header or cookie is one value of many on its channel: like state,
  // it must be in the key by NAME, or `header('accept-language')` would
  // pass for a route that binds `header('authorization')`.
  for (const source of ['header', 'cookie'] as const) {
    const names = namesOf(key, source);
    const loose = binds.find((b) =>
      b.source === source && !names.has(nameIn(source, b.name))
    );
    if (loose !== undefined) {
      fail(
        `cache.key must carry ${source}('${loose.name}') — the route binds it, so the cached reply would serve one caller's value to the next`,
        { missing: `${source}('${loose.name}')` },
      );
    }
  }
  const missing = binds.reduce(
    (mask, b) => mask | (BIND_CHANNEL.get(b.source) ?? 0),
    0,
  ) & ~covered(key);
  if (missing !== 0) {
    fail(
      `cache.key must carry what the route binds — add ${
        nameOf(missing)
      }() to key, or the cached reply would serve one caller's ${
        nameOf(missing)
      } to the next`,
      { missing: nameOf(missing) },
    );
  }
}

/** The audit's one-line description of a route's cache. */
export const describeCache = (cache: RapidRouteCache): string =>
  `${cache.seconds}s${(cache.key ?? []).map((b) => ` +${b.source}`).join('')}`;

/** Key prefix for every entry of one action — what `invalidate({ prefix })` takes. */
const cachePrefix = (source: string): string => `rapid:${source}:`;

/** What was already reported — one warning of a kind per route per process. */
const warned = new Set<string>();

/** The misses being filled right now, per store: key → what gets stored. */
const FLIGHTS = new WeakMap<RapidCacheStore, Map<string, Promise<unknown>>>();

/** One running miss: `stale` once an invalidation overtook it, `writing` while its reply goes to the store. */
type Run = { id: string; stale: boolean; writing?: Promise<unknown> };

/** Every miss running right now, per store — a caller that runs beside a flight included. */
const RUNS = new WeakMap<RapidCacheStore, Set<Run>>();

const runsOf = (store: RapidCacheStore): Set<Run> => {
  let runs = RUNS.get(store);
  if (runs === undefined) RUNS.set(store, runs = new Set());
  return runs;
};

const flightsOf = (store: RapidCacheStore): Map<string, Promise<unknown>> => {
  let flights = FLIGHTS.get(store);
  if (flights === undefined) FLIGHTS.set(store, flights = new Map());
  return flights;
};

/**
 * Drop every entry of `action`. A miss of it still running in this process
 * read what is being invalidated: it stores nothing, and nobody joins it any
 * more. One already writing is waited for, so the drop comes after it.
 */
export async function invalidateRoute(
  store: RapidCacheStore,
  action: string,
): Promise<void> {
  const prefix = cachePrefix(action);
  const flights = flightsOf(store);
  const writing: Promise<unknown>[] = [];
  for (const run of runsOf(store)) {
    if (!run.id.startsWith(prefix)) continue;
    run.stale = true;
    flights.delete(run.id);
    if (run.writing !== undefined) writing.push(run.writing);
  }
  await Promise.all(writing);
  await store.invalidate({ prefix });
}

/**
 * A stored reply. `atDefault` names the state keys its handler read while they
 * held the app's default; `shared` those that are the default's own object,
 * which a write changes for everyone, with a digest of their content.
 */
type Stored = {
  atDefault?: (string | null)[];
  shared?: { keys: (string | null)[]; digest: string };
};

/** Each cached route's last digest: shared values rarely change between two requests. */
const DIGESTS = new WeakMap<
  RapidRouteCache,
  { text: string; digest: string }
>();

/** State values as one digest: the store never holds the values. */
const digestOf = async (
  route: RapidRouteCache,
  values: readonly string[],
): Promise<string> => {
  const text = JSON.stringify(values);
  const last = DIGESTS.get(route);
  if (last?.text === text) return last.digest;
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  );
  const digest = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('');
  DIGESTS.set(route, { text, digest });
  return digest;
};

/**
 * Run `work` through the cache: a stored value serves as is; otherwise
 * `work` runs, `storable` projects what to keep (`undefined` = not
 * cacheable: an error, a redirect, a reply with cookies), and the
 * projection is written for `cache.seconds`. The key is
 * `rapid:<source>:<surface>:<params>:<key binder values>`. A handler
 * that read a channel the key does not carry (`ctx.auth` with no
 * `auth()` key binder, …) is served uncached — a warning in PRODUCTION,
 * a `RAPID_CONFIG` throw in DEVELOPMENT, so the mistake surfaces where
 * it is made. So is one that read a `state` value this request set, unless
 * the key carries it: a reply is kept only when what it read was the app's
 * default, and a request whose own value is another runs `work` instead of
 * taking it. A reply whose handler read the error in `ctx.authFailed` is not
 * stored either, without a warning. Store failures are logged and never fail
 * the request.
 * Requests that miss one key at the same moment share one run of `work`,
 * per store and per process: the others answer from what that run stored.
 * The meter counts each call whose answer or `work` was reached, once: `hit`,
 * `miss` or `uncached`. In DEVELOPMENT the same word is the reply's
 * `rapid-cache` header.
 *
 * @throws {RapidError} RAPID_CACHE_UNBOUND when no store is bound (the
 *   boot check makes this unreachable in a started app).
 */
export async function cached<T>(
  ctx: HTTPContext<RapidContextState>,
  host: CacheHost,
  spec: {
    source: string;
    /** The route's version: two versions of one path never share an entry. */
    version?: string;
    cache: RapidRouteCache;
    params: Readonly<Record<string, unknown>>;
    bind: (binder: RapidBinder) => unknown | Promise<unknown>;
    /** Whether `work` reads through `ctx` (a route's handler) — then its reads are checked against the key. */
    checkReads: boolean;
  },
  work: () => Promise<T>,
  storable: (value: T) => unknown,
  fromStore: (stored: unknown) => T,
): Promise<T> {
  const store = host.cacheStore;
  if (store === undefined) {
    throw new RapidError('RAPID_CACHE_UNBOUND', {
      message:
        `${spec.source} declares cache but no cache store is bound — call app.cache(store)`,
      details: { action: spec.source },
    });
  }
  const key = spec.cache.key ?? [];
  const keyedState = new Set(
    key.filter((b) => b.source === 'state').map((b) => b.name),
  );
  const extras = await Promise.all(key.map((b) => spec.bind(b)));
  // A BigInt (pact's grant masks, in an `auth()` key) has no JSON form.
  const id = `${cachePrefix(spec.source)}${ctx.surface}:${
    JSON.stringify(
      [
        Object.entries(spec.params).sort(([a], [b]) => a.localeCompare(b)),
        extras,
        ...(spec.version !== undefined ? [spec.version] : []),
      ],
      (_, value) => typeof value === 'bigint' ? `${value}n` : value,
    )
  }`;
  /** Whether the store took it. */
  const write = async (projection: unknown): Promise<boolean> => {
    try {
      await store.write(id, projection, spec.cache.seconds);
      return true;
    } catch (error) {
      host.log.warn(`cache write failed for ${spec.source}`, {
        requestId: ctx.requestId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };
  let hit: unknown;
  try {
    hit = await store.read(id);
  } catch (error) {
    host.log.warn(`cache read failed for ${spec.source} — serving uncached`, {
      requestId: ctx.requestId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  const own = hit === undefined ? undefined : await serve(hit);
  if (own !== undefined) return own.value;
  // A miss another request is already filling: wait for what that one
  // stores and answer from it, exactly as a hit a moment later would.
  // When it stores nothing (it failed, or its reply is not one to keep),
  // run our own — a reply that was never stored is never shared.
  const flights = flightsOf(store);
  const flying = flights.get(id);
  if (flying !== undefined) {
    const stored = await flying;
    const shared = stored === undefined ? undefined : await serve(stored);
    return (shared ?? await fill()).value;
  }
  const filling = fill();
  const flight = filling.then((filled) => filled.stored, () => undefined);
  flights.set(id, flight);
  try {
    return (await filling).value;
  } finally {
    // An invalidation may have let a newer flight take the place.
    if (flights.get(id) === flight) flights.delete(id);
  }

  function warnOnce(about: string, message: string): void {
    if (warned.has(about)) return;
    warned.add(about);
    host.log.warn(message, { action: spec.source });
  }

  /** The stored reply, unless it was built from other state than this request's. */
  async function serve(stored: unknown): Promise<{ value: T } | undefined> {
    const { atDefault = [], shared, ...reply } = stored as Stored;
    if (!ctx._atDefault(atDefault, keyedState)) return undefined;
    if (
      shared !== undefined &&
      await digestOf(spec.cache, ctx._sharedState(shared.keys)) !==
        shared.digest
    ) return undefined;
    const value = fromStore(reply);
    count('hit');
    return { value };
  }

  function count(result: 'hit' | 'miss' | 'uncached'): void {
    ctx.meter?.cache(meterAction(ctx), result);
    // Set after `work`, so it is never part of what is stored. A part's
    // headers are discarded, so a composed page never carries it.
    if (host.mode === 'DEVELOPMENT' && !ctx.responded) {
      ctx.setHeader('rapid-cache', result);
    }
  }

  /** Run `work`; `stored` is what was written under the key, if anything. */
  async function fill(): Promise<{ value: T; stored?: unknown }> {
    const run: Run = { id, stale: false };
    const runs = runsOf(store!);
    runs.add(run);
    let written = false;
    try {
      const { value, stored } = await produce();
      if (stored === undefined || run.stale) return { value };
      const writing = write(stored);
      run.writing = writing;
      written = await writing;
      return run.stale ? { value } : { value, stored };
    } finally {
      runs.delete(run);
      count(written ? 'miss' : 'uncached');
    }
  }

  /** Run `work`; `stored` is what may be written under the key, if anything. */
  async function produce(): Promise<{ value: T; stored?: unknown }> {
    if (!spec.checkReads) {
      const value = await work();
      return { value, stored: storable(value) };
    }
    ctx._resetReads();
    let value: T;
    let state: ReturnType<typeof ctx._takeStateReads>;
    let earlyMemo: boolean;
    let named: { headers: string[]; cookies: string[] };
    try {
      value = await work();
    } finally {
      state = ctx._takeStateReads(keyedState);
      named = ctx._takeNamedReads();
      earlyMemo = ctx._takeEarlyMemo();
    }
    const projection = storable(value);
    if (projection === undefined) return { value };
    // Headers and cookies are judged by name below; every other channel by
    // whether the key carries it at all.
    const uncovered = ctx._readChannels & ~covered(key) &
      ~(CTX_READ.HEADERS | CTX_READ.COOKIES | CTX_READ.AUTH_FAILED);
    const keyedHeaders = namesOf(key, 'header');
    const keyedCookies = namesOf(key, 'cookie');
    const unkeyedNames = [
      ...named.headers.filter((n) => !keyedHeaders.has(n)).map((n) =>
        n === '*' ? 'every header' : `header('${n}')`
      ),
      ...named.cookies.filter((n) => !keyedCookies.has(n)).map((n) =>
        n === '*' ? 'every cookie' : `cookie('${n}')`
      ),
    ];
    // A request-scoped state key (one this request's middleware set — a
    // tenant, the rows it loaded) is per caller like ctx.auth: read raw, it
    // must be in the key by NAME, or one caller's reply serves the next.
    const unkeyedState = [...state.scoped];
    if (
      uncovered !== 0 || unkeyedState.length > 0 || unkeyedNames.length > 0
    ) {
      const read = [
        ...(uncovered !== 0 ? [nameOf(uncovered)] : []),
        ...unkeyedNames,
        ...unkeyedState.map((k) => `state('${k}')`),
      ].join(', ');
      const message =
        `${spec.source} is cached but its handler read ctx ${read} with no matching cache.key binder — served uncached; add the binder to the key`;
      if (host.mode === 'DEVELOPMENT') {
        throw new RapidError('RAPID_CONFIG', {
          message,
          details: { action: spec.source, read },
        });
      }
      warnOnce(spec.source, message);
      return { value };
    }
    // The reply tells of an auth outage: true for this request, not for one
    // after auth is back. Not a mistake in the route, so nothing is reported.
    if ((ctx._readChannels & CTX_READ.AUTH_FAILED) !== 0) return { value };
    // No binder can key it, so there is nothing to refuse the route for.
    if (earlyMemo) {
      warnOnce(
        `${spec.source} memo`,
        `${spec.source} is cached but its handler took a ctx.memo() value loaded before it ran — served uncached; load the value in the handler`,
      );
      return { value };
    }
    if (state.opaque.length > 0) {
      warnOnce(
        `${spec.source} state`,
        `${spec.source} is cached but its handler read ctx state ${
          state.opaque.join(', ')
        }, which cannot be compared with the default state — served uncached`,
      );
      return { value };
    }
    const { atDefault, shared } = state;
    const stored: Stored = {
      ...projection,
      ...(atDefault.length > 0 ? { atDefault } : {}),
      ...(shared.size > 0
        ? {
          shared: {
            keys: [...shared.keys()],
            digest: await digestOf(spec.cache, [...shared.values()]),
          },
        }
        : {}),
    };
    return { value, stored };
  }
}

/**
 * What a reply keeps in the store, or `undefined` when it is not one to
 * replay: only a 2xx data reply without cookies or a redirect. `extra`
 * headers (set on the context while the handler ran) are kept under the
 * reply's own.
 */
export function storableReply(
  reply: RapidContextResponse | void | null,
  extra: readonly [string, string][] = [],
): RapidContextResponse | undefined {
  if (
    reply === undefined || reply === null || reply.redirect !== undefined ||
    reply.cookies !== undefined ||
    (reply.status !== undefined &&
      (reply.status < 200 || reply.status >= 300)) ||
    reply.content instanceof Uint8Array || isStreamBody(reply.content)
  ) return undefined;
  const headers = Object.fromEntries([
    ...extra,
    ...(reply.headers instanceof Headers
      ? reply.headers
      : Object.entries(reply.headers ?? {})),
  ]);
  if (Object.keys(headers).some((n) => n.toLowerCase() === 'set-cookie')) {
    return undefined;
  }
  return {
    content: reply.content,
    ...(reply.status !== undefined ? { status: reply.status } : {}),
    ...(reply.paging !== undefined ? { paging: reply.paging } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    // A cached page keeps its handler's choice of parts.
    ...(reply.compose !== undefined ? { compose: reply.compose } : {}),
  };
}
