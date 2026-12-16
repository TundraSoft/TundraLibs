# Read caching

An opt-in read-through cache over
[`@tundralibs/cacher`](../../cacher/README.md). It is off by default: a
`Norm` caches nothing unless you pass a `cache` config, and even then
only entities that declare a per-entity `cache` TTL participate. When
it is on, non-transactional `find`, `findOne`, `count`, and `getByPK`
reads are served from the cache, keyed by the query, and any write to
a table prunes that table's cache.

## Table of Contents

- [Enabling caching](#enabling-caching)
- [Sliding or fixed TTL](#sliding-or-fixed-ttl)
- [What gets cached](#what-gets-cached)
- [Invalidation](#invalidation)
- [Bypassing the cache per call](#bypassing-the-cache-per-call)
- [Manual clearing](#manual-clearing)
- [Views and queries](#views-and-queries)
- [Temporal and audit tables](#temporal-and-audit-tables)
- [Encryption](#encryption)
- [Cache engines](#cache-engines)
- [Backend failures](#backend-failures)
- [Events](#events)
- [Rules and limits](#rules-and-limits)
- [Related documentation](#related-documentation)

## Enabling caching

Two things must both be present: a `cache` config on the `Norm`, and a
`cache` TTL (in minutes) on each entity you want cached.

```typescript
import { Column, Entity, Norm, Schema } from '@tundralibs/norm';

const App = Schema('App', {
  Users: Entity('users', {
    id: Column.integer(),
    name: Column.varchar(40),
  }, {
    pk: ['id'],
    cache: 5, // cache reads for 5 minutes (sliding, see below)
  }),
});

const norm = new Norm({
  name: 'app',
  database: { dialect: 'sqlite', path: './data' },
  cache: { engine: 'MEMORY' },
});
const db = norm.use(App);
```

`cache: 0` (or omitting it) turns caching off for that entity.

The `Norm`'s `name` roots the cache namespace and is the isolation
boundary: two `Norm`s pointed at the same cache engine must use
different names, or they would share (and cross-prune) each other's
entries. It defaults to `norm-<n>`, a per-process counter. That is fine
for `MEMORY`, whose store is private to the process, but every other
engine (`REDIS`, `MEMCACHED`, `WORKERS_KV`) requires an explicit `name`,
since every process would otherwise call itself `norm-1`; the
constructor throws `INVALID_CACHE_CONFIG` without one.

## Sliding or fixed TTL

The TTL slides by default: each cache hit resets the clock, so an entry
read at least once per TTL never expires. One that a failed prune or a
write outside norm left stale is then served for as long as it keeps being
read.

`sliding: false` fixes the TTL instead: an entry expires `cache` minutes
after it was stored, however often it is read, which caps how long a stale
entry can be served. Set it on the `Norm` for every entity, or on one
entity with the object form of `cache`. An entity's own `sliding` wins; a
plain number follows the `Norm`.

```typescript
import { Column, Entity, Norm, Schema } from '@tundralibs/norm';

const App = Schema('App', {
  Users: Entity('users', { id: Column.integer() }, {
    pk: ['id'],
    cache: 5, // follows the Norm: fixed
  }),
  Countries: Entity('countries', { code: Column.varchar(2) }, {
    pk: ['code'],
    cache: { minutes: 60, sliding: true }, // slides anyway
  }),
});

const norm = new Norm({
  name: 'app',
  database: { dialect: 'sqlite', path: './data' },
  cache: { engine: 'MEMORY', sliding: false },
});
const db = norm.use(App);
```

What each mode does on each engine:

| Engine               | Sliding (default)                                                                                                        | Fixed (`sliding: false`)                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `REDIS` (and Valkey) | A hit renews the TTL in the same round trip as the read: `GETEX` on Redis 6.2+, a second round trip on older servers     | A hit is a plain `GET`; the key keeps the TTL it was stored with                                         |
| `MEMCACHED`          | A hit renews the TTL in the same round trip as the read: `gat` on memcached 1.5.3+, a second round trip on older servers | A hit is a plain `get`; the key keeps the TTL it was stored with                                         |
| `MEMORY`             | A hit restarts the entry's timer                                                                                         | The timer runs from the store                                                                            |
| `WORKERS_KV`         | Not available: KV can extend a TTL only by rewriting the value                                                           | Always, see [Workers KV](#workers-kv)                                                                    |
| A registered engine  | The entry is stored with cacher's `window: true`, and the engine's own window handling renews it on a hit                | The entry is stored with `window: false` and read with a plain `get`, so the engine has nothing to renew |

On `WORKERS_KV`, `sliding: true` on the `Norm` throws `INVALID_CACHE_CONFIG`
at `use()` time, and on an entity it is ignored, since a schema does not
know its engine.

A fixed entity's cache keys differ from a sliding one's. While processes
that share a `name` disagree on `sliding`, for example during a rolling
deploy, a fixed one never reads, and so never renews, an entry a sliding
one stored. Both kinds share the entity's namespace, so a prune clears
both.

## What gets cached

Cached: `find`, `findOne`, `count`, and `getByPK`, outside a
transaction, when the entity declares a `cache` TTL.

Not cached:

- **Reads that join another table.** A joined result depends on more
  than one table, which would break per-table invalidation. These emit
  a `cache-skip` `warning` so the miss is diagnosable. Model a cached
  multi-table read as a [VIEW](#views-and-queries) instead. A
  single-table aggregate (`GROUP BY` on one table) is cached normally.
- **Reads inside a transaction.** A transaction sees uncommitted data;
  serving it from, or writing it into, the shared cache would leak that
  view to other connections. In-transaction reads always hit the
  database.
- **`raw()` and `query()`.** The escape hatches bypass the typed
  pipeline entirely, caching included.

## Invalidation

Any write to a table (`insert`, `update`, `delete`, `upsert`,
`truncate`) prunes that table's cache: the whole namespace, since the
cache is keyed by query, not by row. An `update` or `delete` whose filter
matched no rows changed nothing and prunes nothing — a shared engine is
spared the write (an engine that reports no affected count still prunes).

```typescript ignore
await db.repo('Users').find(); // miss → database, then cached
await db.repo('Users').find(); // hit
await db.repo('Users').insert({ id: 2, name: 'Bo' }); // prunes the cache
await db.repo('Users').find(); // miss again → database
```

A write also prunes the tables the database changes with it through a
foreign key. A `delete` or `truncate` prunes every table that references
this one with `onDelete: 'CASCADE'` or `'SET_NULL'`. An `update` or
`upsert` that sets a referenced column prunes every table that references
that column with `onUpdate: 'CASCADE'` or `'SET_NULL'`. Both follow the
chain through the tables that reference those in turn.
`truncate({ cascade: true })` prunes every table it empties.

Inside a transaction the prune is deferred to commit. A rollback prunes
nothing, since nothing changed, and the pruned entries never carry a
transaction's uncommitted view.

Prune-on-write is not atomic with the database write: a read that
arrives after the write lands and before its prune finishes is still
served the entry from before the write. Once the prune has finished, no
entry from before the write is left, and none comes back (within the
per-engine limits [below](#reads-in-flight-during-a-write)). External
writes and `raw()` do not invalidate at all: their stale entries last until
their TTL ends, which a [sliding TTL](#sliding-or-fixed-ttl) can postpone
for as long as they keep being read.

### Reads in flight during a write

A read that was already querying the database when a write landed holds
rows from before the write, and would store them after the prune. To stop
that, every prune first replaces the entity's write stamp. A read that
misses notes the stamp before it queries the database and stores its
result only if the stamp is unchanged; it checks once more after storing
and removes the entry if a write got in between. A VIEW or QUERY read is
covered the same way against a write to any of its source tables, and a
transaction replaces the stamp at commit, together with its prune.

Where the stamp lives decides which writers a read is protected from:

| Engine                                    | Stamp lives in                           | Covers writes from                                 |
| ----------------------------------------- | ---------------------------------------- | -------------------------------------------------- |
| `MEMORY`                                  | the process                              | this process, the only one that sees the cache     |
| `REDIS`, `MEMCACHED`, a registered engine | the backend, namespace `<name>__.writes` | every process on that backend with this `name`     |
| `WORKERS_KV`                              | the isolate                              | this isolate; elsewhere the fixed TTL is the bound |

A cache hit reads no stamp. Where the stamp lives in the backend, a miss
makes three more round trips (the stamp before the query, before the
store and after it) and a write makes one more per pruned namespace. On
`MEMCACHED` a process sees another process's prune up to one second
late, since cacher re-reads a namespace's version once a second.

## Bypassing the cache per call

Pass `noCache: true` to skip the cache for a single read. It neither
reads a cached value nor populates one; the query still runs against
the database:

```typescript ignore
await db.repo('Users').find(undefined, { noCache: true });
await db.repo('Users').getByPK({ id: 1 }, { noCache: true });
await db.repo('Users').count(undefined, { noCache: true });
```

## Manual clearing

```typescript ignore
await db.repo('Users').clearCache(); // drop one entity (and dependent views)
await db.clearCache(); // drop every entity's cache for this connection
```

`repo.clearCache()` mirrors what a write to that model does: it drops
the model's own cache plus any VIEW or QUERY that reads from it.
`db.clearCache()` drops everything. Both are no-ops when no `cache` was
configured.

> A schema [migration](NORM-Migrations.md) never calls either of these.
> `Migrator.apply()` and `rollback()` run DDL only and do not touch the
> read cache. If the `Norm` instance you migrate against also has
> `cache` configured, call `db.clearCache()` afterward so rows cached
> under the old shape do not linger on an external engine
> (Redis/Memcached) that outlives the process.

## Views and queries

VIEW and QUERY entities are cacheable too. Because they derive from
base tables, norm resolves each one's stored query source tables at
compose time, recursively through composed views, and prunes the
view's cache whenever any of those tables is written.

```typescript ignore
const App = Schema('App', {
  Orders: Entity('orders', {/* ... */}, { pk: ['id'] }),
  RecentOrders: Entity('recent_orders', {/* ... */}, {
    type: 'VIEW',
    cache: 2,
    query: { type: 'SELECT', table: 'orders' /* ... */ },
  }),
});
// A write to Orders prunes the RecentOrders cache automatically.
```

This is the sanctioned way to cache a multi-table read: model it as a
VIEW and invalidation follows the dependencies precisely.

## Temporal and audit tables

`cache` combines with [`temporal`](NORM-Temporal.md) on the same
TABLE: `insert`, the only write verb a temporal table allows,
invalidates the cache like any other write. The one caveat is `@AsOf`:
a filter like `find({ '@AsOf': new Date() })` bakes that exact
millisecond into the cache key, so consecutive calls almost never hit.
Filter on `'@EffectiveTo': sentinel` instead for a cacheable "current"
read (see [Temporal → Common issues](NORM-Temporal.md#common-issues)).

`cache` also combines with [`audit`](NORM-Audit.md) on the source
table; the mirror write into the replica does not change how the
source's own cache is invalidated. The generated replica itself can
never be cached, though: `audit` has no `cache` option, so
`db.repo('<name>')` always reads the database. Do not route around
this with a VIEW over the replica's physical table. A mirrored write
invalidates the source's cache namespace only, never the replica's, so
that VIEW's cache would never get pruned and would serve stale rows
past its TTL (see [Audit → Common issues](NORM-Audit.md#common-issues)).

## Masks and `afterRead`

The cache holds rows before `Column.mask()` columns are computed, so it
holds the unmasked source value. Masks, `afterRead` column transforms
and the `afterRead` row hook run on every read, cached or not. A masked
projection and an unmasked one of the same column share one entry and
each still gets its own shape.

## Encryption

Caching stores the decrypted rows a read returns. On an external cache
(Redis / Memcached) that would put the plaintext of `.encrypt()`
columns at rest, defeating the point of encrypting them. So an entity
with encrypted columns may only be cached on the in-process `MEMORY`
engine; combining encrypted columns, `cache > 0`, and a non-MEMORY
engine throws a `NormError` (`INVALID_CACHE_CONFIG`) at `use()` time.

## Cache engines

Any engine registered on the `@tundralibs/cacher` singleton works. norm
goes through cacher's unified API; the one engine-specific rule is the
fixed TTL on `WORKERS_KV`:

```typescript ignore
// In-process, no dependencies (the only engine that may cache encrypted
// entities):
cache: { engine: 'MEMORY' }

// Redis / Memcached — options are forwarded verbatim to cacher:
cache: {
  engine: 'REDIS',
  options: { host: '10.0.0.1', port: 6379, username: '', password: '…', db: 0 },
}

// Cloudflare Workers KV — the namespace binding from the Worker's env:
cache: { engine: 'WORKERS_KV', options: { binding: env.CACHE } }
```

Each entity gets its own cache namespace (`<name>__Entity`, rooted at
the `Norm`'s `name`), and every engine's namespace clear is scoped:
Redis deletes `name:*`, Memcached bumps a per-namespace version counter
(never a server-wide `flush_all`), and Memory clears its own map.
Pruning one table never disturbs another table's cache or another app
sharing the same server. Workers KV writes a new namespace version, like
Memcached.

`norm.disconnect()` and `db.disconnect()` also close the cacher
instances norm opened: that releases their Redis or Memcached connection
and empties a `MEMORY` cache. After `connect()`, the next cached read
opens them again. The instances live in cacher's process-wide registry
under their namespace names, so code that fetches `<name>__Entity` from
`Cacher` itself shares the instance and finds it closed too.

### Workers KV

`WORKERS_KV` suits read-mostly entities in a Worker. Its limits change
three things:

| Behaviour    | On Workers KV                                                                                                                                                                                |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TTL          | Fixed, whatever `sliding` says: KV can extend a TTL only by rewriting the value. The entity's `cache` minutes still apply                                                                    |
| Invalidation | A write's prune reaches other data centres within about 60 seconds, so reads elsewhere can be stale for that long                                                                            |
| Write rate   | Each prune writes one key, and KV accepts one write per second per key. On a table written faster than that, prunes fail with a `cache-error` warning and entries stay stale until their TTL |

Cache an entity on Workers KV only if it is written less than once a
second and a minute of cross-region staleness is acceptable. For
anything else, leave `cache` off on that entity. See
[Cacher-WorkersKV](../../cacher/engines/workers-kv/Cacher-WorkersKV.md)
for the engine itself.

## Backend failures

A cache backend is best-effort. If the cache engine is unreachable
mid-request, the query degrades to the database rather than failing: a
failed read is a miss (the row is fetched from the source), a failed
write or prune is skipped, a read whose write stamp cannot be read is
not cached, and each surfaces a `cache-error` `warning`. A skipped prune
leaves its entries until their TTL ends; see
[Sliding or fixed TTL](#sliding-or-fixed-ttl).
A Redis blip slows requests down; it never takes them down.

## Events

Wire these on the [event bus](../README.md#events):

- **`cacheHit(entity, op, id)`**: a read was served from the cache; no
  `call` event fires for it. `id` matches the returned `NormResult`
  envelope.
- **`warning(entity, op, 'cache-skip', message)`**: a joined read could
  not be cached.
- **`warning(entity, op, 'cache-error', message)`**: a cache backend
  failed and the query fell back to the database.

## Rules and limits

- Both the `Norm` `cache` config and a per-entity `cache` TTL are
  required; either alone caches nothing.
- A non-`MEMORY` cache engine requires an explicit `Norm` `name`, and a
  `name` used for caching must not contain `:` (cacher's reserved
  separator) or `__` (norm's entity separator).
- An entity keyed `.writes` cannot be cached: norm keeps the write
  stamps under that key. It throws `INVALID_CACHE_CONFIG` at `use()` time.
- Per-entity `cache`, or its `minutes`, is a non-negative integer number
  of minutes, capped at 30 days (the cacher expiry ceiling); the object
  form needs `minutes`. `sliding`, on an entity or the `Norm`, is a
  boolean. An invalid value throws
  `INVALID_CACHE_CONFIG` at `use()` time.
- The cache key is derived from the compiled query, so two logically
  equal filters written with a different key order are a benign cache
  miss rather than a correctness problem.

## Related documentation

- [Temporal tables](NORM-Temporal.md): `cache` combined with
  `temporal`, and the `@AsOf` cache-key caveat.
- [Audit tables](NORM-Audit.md): `cache` on an audited source table;
  why the generated replica can never be cached.
- [Migrations](NORM-Migrations.md): the `Migrator` never touches the
  read cache; call `db.clearCache()` after a schema change.
- [Schema definition](NORM-Schema.md): columns, entities, and the
  `cache` option in context.

---

[← Back to NORM](../README.md)
