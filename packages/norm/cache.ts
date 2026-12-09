/**
 * @module
 *
 * The read-query cache seam. OFF by default: a `Norm` caches nothing
 * unless constructed with a {@link NormCacheConfig}, and even then only
 * entities that declare a per-entity `cache` TTL (minutes) participate.
 *
 * The model is one `@tundralibs/cacher` instance PER `(Norm, entity)`
 * — namespace `${normName}__${entityKey}`, where `normName` is the
 * `name` the `Norm` was constructed with — because cacher can only
 * clear a WHOLE namespace, never a key prefix. That single fact buys
 * both requirements at once: a write to `TableA` prunes exactly
 * `app__TableA` (per-table invalidation), and two `Norm`s pointed at
 * one cache engine never collide as long as their `name`s differ
 * (multi-connection isolation).
 *
 * What is cacheable is deliberately narrow — plain single-entity reads
 * with no joins and no aggregates — so every cached entry depends on
 * exactly ONE table and per-table pruning is provably correct. VIEW /
 * QUERY entities ARE cacheable: they derive from base tables, so
 * {@link buildCachePlan} statically resolves each one's source tables
 * (recursively, through composed views) and a write to any of those
 * tables prunes the view's namespace too.
 *
 * Values round-trip through {@link encodeForCache} / {@link
 * decodeFromCache}: cacher persists via `JSON.stringify`, which THROWS
 * on a `bigint` and silently degrades a `Date` to a string, so norm
 * tags those (and `Uint8Array`) into a JSON-safe carrier and revives
 * them on read.
 *
 * @since 1.4.0
 */

import { Cacher } from '@tundralibs/cacher';
import type { AbstractEngine, CacherOptions } from '@tundralibs/cacher';
import { digest } from '@tundralibs/crypt/digest';
import type { AnyDefinition, EmittedForeignKey } from './definition/mod.ts';
import { NormError } from './errors/mod.ts';
import { ulid } from './result.ts';

/** Namespace separator between the Norm's name and the entity key.
 * Distinct from cacher's reserved `:` (which separates namespace from
 * key), so `app__TableA` and `app__TableB` are never colon-prefixes
 * of one another and `clear()` can't cross namespaces. */
const NS_SEP = '__';

/** Cacher's hard ceiling on `expiry` (30 days, in seconds). Above it
 * Memcached would treat the value as an absolute timestamp and store it
 * already-expired, so cacher rejects it — norm rejects the equivalent
 * per-entity `cache` minutes up front instead. */
const MAX_TTL_SECONDS = 2592000;

/** Engines that cannot slide a TTL on read. Entries there get a fixed
 * TTL instead: Workers KV rejects `window` mode, since extending a TTL
 * means rewriting the value. */
const FIXED_TTL_ENGINES: ReadonlySet<string> = new Set(['WORKERS_KV']);

/** Engines where a windowed hit renews its TTL in the read itself (Redis
 * `GETEX`, Memcached `gat`): one round trip instead of a read and then a
 * TTL update. The renewal is the entity TTL, which the entry's own window
 * would have applied. Other engines keep that window renewal. */
const RENEW_ON_READ_ENGINES: ReadonlySet<string> = new Set([
  'REDIS',
  'MEMCACHED',
]);

/** Engines whose write stamps stay in the process: `MEMORY` has no other
 * process to tell, and Workers KV would pay a second metered write per
 * prune for a stamp other data centres read up to a minute late. Every
 * other engine keeps them in the backend, where each process on it sees
 * a write. */
const LOCAL_STAMP_ENGINES: ReadonlySet<string> = new Set([
  'MEMORY',
  'WORKERS_KV',
]);

/** The entity-key slot of the namespace that holds the write stamps on a
 * shared engine. No entity may be cached under this key. */
const STAMPS_KEY = '.writes';

/** Process-local write stamps, by cache namespace. Module-wide, like
 * cacher's registry: every `QueryCache` on a namespace must see them. */
const LOCAL_STAMPS = new Map<string, number>();

/**
 * Enable read caching on a `Norm`. Passed as `cache` to the
 * constructor; the `Norm`'s `name` roots the namespace (explicit on an
 * external engine — see `NormConfig.name`). Individual entities opt in
 * with their own `cache` (minutes) TTL.
 */
export type NormCacheConfig = {
  /**
   * Cacher engine name — `'MEMORY'` (default, in-process),
   * `'REDIS'`, `'MEMCACHED'`, `'WORKERS_KV'`, or any engine registered on the
   * `@tundralibs/cacher` singleton. Encrypted columns may only be
   * cached on `'MEMORY'` (see the compose-time guard in
   * `compileRuntime`): an external store would hold their plaintext.
   */
  readonly engine?: string;
  /** Options forwarded verbatim to `Cacher.create` for every per-entity
   * instance (e.g. a Redis host/port/password). */
  readonly options?: CacherOptions & Record<string, unknown>;
};

/**
 * Static caching metadata derived once from the composed registry by
 * {@link buildCachePlan}.
 */
export type CachePlan = {
  /** Entity key → windowed TTL in SECONDS. Only entities with
   * `cache > 0` appear. */
  readonly ttlSeconds: ReadonlyMap<string, number>;
  /** Entity keys with caching enabled (`ttlSeconds` key set). */
  readonly cacheable: ReadonlySet<string>;
  /** Source entity key → the cacheable VIEW / QUERY keys that read from
   * it (directly or transitively through composed views). A write to
   * the source prunes each dependent's namespace. */
  readonly invalidates: ReadonlyMap<string, readonly string[]>;
  /** Parent entity key → every entity key whose rows the DATABASE
   * removes when a parent row is deleted/truncated, via a chain of
   * `onDelete: 'CASCADE'` foreign keys (direct or transitive — a
   * cascade-child's own cascade-children are included). A delete /
   * truncate on the parent prunes each of these too, since the DB
   * mutates their rows without norm ever calling their `delete()`. */
  readonly cascadeDependents: ReadonlyMap<string, readonly string[]>;
};

/** A missed read's claim on its cache entry: the key, and the entity's
 * write stamp as it stood before the read queried the database. */
export type CacheSlot = {
  readonly key: string;
  readonly stamp: string | number | undefined;
};

const TAG = '$$normEnc';

/**
 * Encode a value into a JSON-safe carrier, tagging the types that a
 * plain `JSON.stringify` cannot round-trip: `bigint` (would throw),
 * `Date` (would degrade to a bare string), and `Uint8Array` (would
 * become an index-keyed object). Everything else — strings, numbers,
 * booleans, `null`, and already-JSON `json`-column payloads — passes
 * through, recursing into arrays and plain objects.
 *
 * A `json`-column payload that itself carries the {@link TAG} key (e.g.
 * a document literally shaped like `{ $$normEnc: 'date', v: … }`) is
 * indistinguishable from a norm carrier on read, so it is wrapped in a
 * `'raw'` escape carrier — {@link decodeFromCache} unwraps it verbatim
 * instead of reviving it as the wrong type.
 */
export function encodeForCache(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'bigint') {
    return { [TAG]: 'bigint', v: (value as bigint).toString() };
  }
  if (t !== 'object') return value;
  if (value instanceof Date) return { [TAG]: 'date', v: value.toISOString() };
  if (value instanceof Uint8Array) {
    return { [TAG]: 'u8', v: Array.from(value) };
  }
  if (Array.isArray(value)) return value.map(encodeForCache);
  const obj = value as Record<string, unknown>;
  const fields = encodeFields(obj);
  // A user object that carries the tag key would be mistaken for a
  // carrier on decode — escape it so it round-trips unchanged.
  return TAG in obj ? { [TAG]: 'raw', v: fields } : fields;
}

/** Field-wise encode of a plain object (never re-interprets the object
 * itself as a carrier — that decision belongs to {@link encodeForCache}). */
function encodeFields(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = encodeForCache(v);
  return out;
}

/** Inverse of {@link encodeForCache}: revive tagged `bigint` / `Date` /
 * `Uint8Array` carriers and unwrap `'raw'` escapes, recursing through
 * arrays and plain objects. */
export function decodeFromCache(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map(decodeFromCache);
  const obj = value as Record<string, unknown>;
  const tag = obj[TAG];
  if (typeof tag === 'string') {
    if (tag === 'bigint') return BigInt(obj.v as string);
    if (tag === 'date') return new Date(obj.v as string);
    if (tag === 'u8') return Uint8Array.from(obj.v as number[]);
    // Escaped user object: decode its FIELDS, but do not re-interpret the
    // restored object (which carries the tag key) as a carrier again.
    if (tag === 'raw') return decodeFields(obj.v as Record<string, unknown>);
  }
  return decodeFields(obj);
}

/** Field-wise decode of a plain object (mirror of {@link encodeFields}). */
function decodeFields(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = decodeFromCache(v);
  return out;
}

/** Stable-ish JSON of a query IR for hashing. Filter values that plain
 * JSON cannot keep apart are tagged: a `bigint` (e.g. a bigint pk) would
 * throw, a `Date` would become its ISO string, and `NaN` / `±Infinity`
 * would become `null`, each of which the database answers differently.
 * A string that starts with the tag is tagged as well, so it cannot pose
 * as one of those. The IR's own keys are inserted in a fixed order by
 * the read path, so two identical calls hash identically (logically-equal
 * filters written with a different key order are a benign cache miss). */
function stringifyQuery(q: unknown): string {
  return JSON.stringify(q, function (this: unknown, k: string, v: unknown) {
    // `toJSON` has already run on `v`; the holder still has the Date.
    const raw = (this as Record<string, unknown>)[k];
    if (typeof raw === 'bigint') return `${TAG}:bigint:${raw}`;
    if (raw instanceof Date) return `${TAG}:date:${v}`;
    if (typeof raw === 'number' && !Number.isFinite(raw)) {
      return `${TAG}:number:${raw}`;
    }
    if (typeof raw === 'string' && raw.startsWith(TAG)) {
      return `${TAG}:string:${raw}`;
    }
    return v;
  });
}

/**
 * The per-`Norm` cache facade. Owns one cacher instance per cached
 * entity (lazily via `Cacher.create`, which is get-or-create) and the
 * {@link CachePlan} that says what is cacheable and what a write
 * invalidates.
 */
export class QueryCache {
  /** Uppercased engine name (`'MEMORY'`, `'REDIS'`, …). */
  public readonly engineName: string;
  private readonly __name: string;
  private readonly __options: CacherOptions & Record<string, unknown>;
  private readonly __plan: CachePlan;
  private readonly __warn: (entity: string, message: string) => void;

  /**
   * @param name - The owning `Norm`'s `name`: the namespace root and the
   *   isolation boundary between Norms sharing a cache engine.
   * @throws {NormError} `INVALID_CACHE_CONFIG` when `name` is missing or
   *   contains a reserved separator, or an entity keyed `.writes` is
   *   cached.
   */
  public constructor(
    name: string | undefined,
    cfg: NormCacheConfig,
    plan: CachePlan,
    warn?: (entity: string, message: string) => void,
  ) {
    const trimmed = (name ?? '').trim();
    if (trimmed.length === 0) {
      throw new NormError(
        `new Norm({ cache }): a 'name' on the Norm is required — it is the ` +
          `cache namespace and the isolation boundary between Norms ` +
          `sharing a cache engine.`,
        { code: 'INVALID_CACHE_CONFIG' },
      );
    }
    if (trimmed.includes(':') || trimmed.includes(NS_SEP)) {
      throw new NormError(
        `new Norm({ cache }): 'name' must not contain ':' (cacher reserves ` +
          `it) or '${NS_SEP}' (norm's entity separator); got ${
            JSON.stringify(trimmed)
          }.`,
        { code: 'INVALID_CACHE_CONFIG' },
      );
    }
    if (plan.cacheable.has(STAMPS_KEY)) {
      throw new NormError(
        `new Norm({ cache }): the entity key '${STAMPS_KEY}' cannot be ` +
          `cached; norm keeps the cache's write stamps under it.`,
        { code: 'INVALID_CACHE_CONFIG' },
      );
    }
    this.__name = trimmed;
    this.engineName = (cfg.engine ?? 'MEMORY').trim().toUpperCase();
    this.__options = { ...(cfg.options ?? {}) };
    this.__plan = plan;
    this.__warn = warn ?? (() => {});
  }

  /** Whether reads on this entity are cached. */
  public enabledFor(entityKey: string): boolean {
    return this.__plan.cacheable.has(entityKey);
  }

  /** The cacher instance backing one entity's namespace (get-or-create). */
  private __engineFor(entityKey: string): AbstractEngine {
    return Cacher.create(
      this.engineName,
      `${this.__name}${NS_SEP}${entityKey}`,
      this.__options,
    );
  }

  /** The entity's write stamp: a value every prune of its namespace
   * replaces (`renew`) with one it never held before. On a shared engine
   * the stamps have a namespace of their own ({@link STAMPS_KEY}), since
   * a prune clears the entity's. It comes from {@link __engineFor} like
   * every other instance this cache opens. */
  private async __stamp(
    entityKey: string,
    renew = false,
  ): Promise<string | number | undefined> {
    if (LOCAL_STAMP_ENGINES.has(this.engineName)) {
      const ns = `${this.__name}${NS_SEP}${entityKey}`;
      if (renew) LOCAL_STAMPS.set(ns, (LOCAL_STAMPS.get(ns) ?? 0) + 1);
      return LOCAL_STAMPS.get(ns);
    }
    const stamps = this.__engineFor(STAMPS_KEY);
    if (!renew) return await stamps.get<string>(entityKey);
    const stamp = ulid();
    await stamps.set(entityKey, stamp, { expiry: 0, window: false });
    return stamp;
  }

  /** Hash a query IR (plus the read's `decrypt` mode, which changes the
   * cached shape) into a cache key. */
  public keyFor(
    entityKey: string,
    q: unknown,
    decrypt: boolean,
  ): Promise<string> {
    return digest(`${entityKey} ${decrypt ? 1 : 0} ${stringifyQuery(q)}`);
  }

  /**
   * Read + revive a cached value, or `undefined` on a miss. A cache
   * BACKEND failure (e.g. Redis unreachable) degrades to a miss — the
   * caller falls back to the database — rather than failing the read.
   */
  public async get<T>(entityKey: string, key: string): Promise<T | undefined> {
    try {
      const ttl = this.__plan.ttlSeconds.get(entityKey);
      const raw = await this.__engineFor(entityKey).get<unknown>(
        key,
        ttl !== undefined && RENEW_ON_READ_ENGINES.has(this.engineName)
          ? { expiry: ttl }
          : {},
      );
      return raw === undefined ? undefined : (decodeFromCache(raw) as T);
    } catch (e) {
      this.__warn(
        entityKey,
        `cache read failed, serving from source: ${msg(e)}`,
      );
      return undefined;
    }
  }

  /**
   * Claim the entry for a read that missed. Call it BEFORE the read
   * queries the database: it notes the entity's write stamp, and
   * {@link set} stores only while that stamp still stands.
   *
   * @returns The slot, or `undefined` when the stamp cannot be read
   *   (the read is then not cached).
   */
  public async slot(
    entityKey: string,
    key: string,
  ): Promise<CacheSlot | undefined> {
    try {
      return { key, stamp: await this.__stamp(entityKey) };
    } catch (e) {
      this.__warn(entityKey, `cache write failed (not cached): ${msg(e)}`);
      return undefined;
    }
  }

  /** Store a value under this entity's windowed TTL (each read resets
   * the clock), or a fixed TTL on an engine in {@link FIXED_TTL_ENGINES}.
   * Nothing is stored when the entity was written since `slot` was
   * taken: the value predates that write, and its prune has already run.
   * No-op if the entity is not cacheable; a backend failure is swallowed
   * (the read already succeeded — it just was not cached). */
  public async set(
    entityKey: string,
    slot: CacheSlot,
    value: unknown,
  ): Promise<void> {
    const ttl = this.__plan.ttlSeconds.get(entityKey);
    if (ttl === undefined) return;
    let stored: AbstractEngine | undefined;
    try {
      if (await this.__stamp(entityKey) !== slot.stamp) return;
      const engine = this.__engineFor(entityKey);
      await engine.set(slot.key, encodeForCache(value), {
        expiry: ttl,
        window: !FIXED_TTL_ENGINES.has(this.engineName),
      });
      stored = engine;
      // The check and the store are two steps. A write that pruned
      // between them replaced the stamp first, so this sees it.
      if (await this.__stamp(entityKey) !== slot.stamp) {
        await engine.delete(slot.key);
      }
    } catch (e) {
      this.__warn(entityKey, `cache write failed (not cached): ${msg(e)}`);
      await stored?.delete(slot.key).catch(() => {});
    }
  }

  /**
   * Prune everything that a write to `entityKey` could stale: the
   * entity's own namespace (if cacheable) plus every cacheable VIEW /
   * QUERY that reads from it.
   */
  public async invalidate(entityKey: string): Promise<void> {
    const jobs: Promise<void>[] = [];
    if (this.__plan.cacheable.has(entityKey)) {
      jobs.push(this.__clear(entityKey));
    }
    for (const dep of this.__plan.invalidates.get(entityKey) ?? []) {
      jobs.push(this.__clear(dep));
    }
    await Promise.all(jobs);
  }

  /**
   * Like {@link invalidate}, plus every entity a DELETE/TRUNCATE on
   * `entityKey` cascades into via `onDelete: 'CASCADE'` foreign keys —
   * the database removes their rows without norm ever calling their
   * `delete()`, so their caches (and any VIEW/QUERY built over them)
   * would otherwise sit stale for the full TTL. Use for `delete()` and
   * `truncate()`; a plain `insert()`/`update()` never cascades and
   * should call {@link invalidate} instead.
   */
  public async invalidateCascading(entityKey: string): Promise<void> {
    const targets = [
      entityKey,
      ...(this.__plan.cascadeDependents.get(entityKey) ?? []),
    ];
    await Promise.all(targets.map((k) => this.invalidate(k)));
  }

  /** Clear every cacheable entity's namespace for this connection. */
  public async clearAll(): Promise<void> {
    await Promise.all(
      [...this.__plan.cacheable].map((k) => this.__clear(k)),
    );
  }

  private async __clear(entityKey: string): Promise<void> {
    try {
      // The stamp changes before the clear, so a read that stores after
      // the clear has passed its entry finds the stamp changed.
      await this.__stamp(entityKey, true);
    } catch (e) {
      this.__warn(entityKey, `cache prune failed (may be stale): ${msg(e)}`);
    }
    try {
      await this.__engineFor(entityKey).clear();
    } catch (e) {
      this.__warn(entityKey, `cache prune failed (may be stale): ${msg(e)}`);
    }
  }
}

/** Best-effort error message for a cache-backend failure. */
function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Read a validated, positive per-entity TTL in seconds from a
 * definition, or `undefined` when caching is off for it. */
function ttlSecondsOf(key: string, def: AnyDefinition): number | undefined {
  const minutes = (def as { cache?: number }).cache;
  if (minutes === undefined || minutes === 0) return undefined;
  if (
    typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes < 0 ||
    !Number.isInteger(minutes)
  ) {
    throw new NormError(
      `Entity '${key}': cache must be a non-negative integer number of ` +
        `minutes; got ${JSON.stringify(minutes)}.`,
      { code: 'INVALID_CACHE_CONFIG' },
    );
  }
  const seconds = minutes * 60;
  if (seconds > MAX_TTL_SECONDS) {
    throw new NormError(
      `Entity '${key}': cache TTL ${minutes} minutes exceeds the cache ` +
        `ceiling of ${MAX_TTL_SECONDS / 60} minutes (30 days).`,
      { code: 'INVALID_CACHE_CONFIG' },
    );
  }
  return seconds;
}

/** Physical `${schema}\0${table}` and bare-`table` indices → entity
 * key, for resolving a stored query's source tables back to entities. */
function tableIndex(
  registry: Record<string, AnyDefinition>,
): { qualified: Map<string, string>; bare: Map<string, string> } {
  const qualified = new Map<string, string>();
  const bare = new Map<string, string>();
  for (const [key, def] of Object.entries(registry)) {
    const name = (def as { name?: string }).name;
    if (typeof name !== 'string') continue;
    const schema = (def as { dbSchema?: string }).dbSchema ?? '';
    qualified.set(`${schema} ${name}`, key);
    // First writer wins for the bare index — a schema-qualified source
    // still resolves exactly via `qualified`; the bare map is only the
    // fallback for a source that names no schema.
    if (!bare.has(name)) bare.set(name, key);
  }
  return { qualified, bare };
}

/** Collect every physical table/view name a SELECT IR reads — its base
 * `table` plus every join's `table`, recursing into nested joins. */
function collectSources(
  node: unknown,
  out: Array<{ schema: string; table: string }>,
): void {
  if (node === null || typeof node !== 'object') return;
  const n = node as {
    table?: unknown;
    schema?: unknown;
    joins?: Record<string, unknown>;
  };
  if (typeof n.table === 'string') {
    out.push({
      table: n.table,
      schema: typeof n.schema === 'string' ? n.schema : '',
    });
  }
  if (n.joins !== null && typeof n.joins === 'object') {
    for (const jd of Object.values(n.joins as Record<string, unknown>)) {
      collectSources(jd, out);
    }
  }
}

/**
 * Derive the {@link CachePlan} from a composed registry: per-entity
 * TTLs, the cacheable set, and the source→dependents invalidation map
 * for VIEW / QUERY entities (their stored query's tables resolved
 * transitively through composed views, with a cycle guard).
 *
 * @throws {NormError} `INVALID_CACHE_CONFIG` on a malformed or
 *   out-of-range per-entity `cache` value.
 */
export function buildCachePlan(
  registry: Record<string, AnyDefinition>,
): CachePlan {
  const ttlSeconds = new Map<string, number>();
  for (const [key, def] of Object.entries(registry)) {
    const seconds = ttlSecondsOf(key, def);
    if (seconds !== undefined) ttlSeconds.set(key, seconds);
  }
  const cacheable = new Set(ttlSeconds.keys());

  const { qualified, bare } = tableIndex(registry);
  const resolve = (s: { schema: string; table: string }): string | undefined =>
    qualified.get(`${s.schema} ${s.table}`) ?? bare.get(s.table);

  // Direct source entities for each VIEW / QUERY that has a stored query.
  const directSources = new Map<string, Set<string>>();
  for (const [key, def] of Object.entries(registry)) {
    const query = (def as { query?: unknown }).query;
    if (query === undefined) continue;
    const found: Array<{ schema: string; table: string }> = [];
    collectSources(query, found);
    const keys = new Set<string>();
    for (const s of found) {
      const rk = resolve(s);
      if (rk !== undefined && rk !== key) keys.add(rk);
    }
    if (keys.size > 0) directSources.set(key, keys);
  }

  // Transitive closure per derived entity (through composed views).
  const closureOf = (start: string): Set<string> => {
    const seen = new Set<string>();
    const stack = [...(directSources.get(start) ?? [])];
    while (stack.length > 0) {
      const s = stack.pop()!;
      if (seen.has(s)) continue;
      seen.add(s);
      for (const next of directSources.get(s) ?? []) {
        if (!seen.has(next)) stack.push(next);
      }
    }
    return seen;
  };

  // Reverse: source entity → cacheable dependents that read from it.
  const invalidates = new Map<string, string[]>();
  for (const key of cacheable) {
    if (!directSources.has(key)) continue; // only derived entities have sources
    for (const source of closureOf(key)) {
      const list = invalidates.get(source) ?? [];
      list.push(key);
      invalidates.set(source, list);
    }
  }

  // CASCADE FK graph: invert child→parents into parent→direct children,
  // then close it transitively (a cascade-child's own cascade-children
  // are removed too when the top parent is deleted).
  const childToParents = directCascadeParents(registry);
  const directChildren = new Map<string, Set<string>>();
  for (const [child, parents] of childToParents) {
    for (const parent of parents) {
      const kids = directChildren.get(parent) ?? new Set<string>();
      kids.add(child);
      directChildren.set(parent, kids);
    }
  }
  const cascadeDependents = new Map<string, string[]>();
  for (const parent of directChildren.keys()) {
    const seen = new Set<string>();
    const stack = [...(directChildren.get(parent) ?? [])];
    while (stack.length > 0) {
      const child = stack.pop()!;
      if (seen.has(child)) continue;
      seen.add(child);
      for (const grandchild of directChildren.get(child) ?? []) {
        if (!seen.has(grandchild)) stack.push(grandchild);
      }
    }
    if (seen.size > 0) cascadeDependents.set(parent, [...seen]);
  }

  return { ttlSeconds, cacheable, invalidates, cascadeDependents };
}

/** Direct CASCADE FK edges: child entity key → the parent entity keys
 * (`fk.model`) it declares an `onDelete: 'CASCADE'` foreign key to. */
function directCascadeParents(
  registry: Record<string, AnyDefinition>,
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [childKey, def] of Object.entries(registry)) {
    const fks = (def as { foreignKeys?: Record<string, EmittedForeignKey> })
      .foreignKeys;
    if (fks === undefined) continue;
    for (const fk of Object.values(fks)) {
      if (fk.onDelete !== 'CASCADE') continue;
      const parents = out.get(childKey) ?? new Set<string>();
      parents.add(fk.model);
      out.set(childKey, parents);
    }
  }
  return out;
}
