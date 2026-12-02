# Cacher

Cross-runtime caching with a unified, TTL-aware API over Memory, Redis, Memcached and Cloudflare Workers KV engines — for Deno, Bun, and Node.js.

[![JSR](https://jsr.io/badges/@tundralibs/cacher)](https://jsr.io/@tundralibs/cacher)
[![JSR Score](https://jsr.io/badges/@tundralibs/cacher/score)](https://jsr.io/@tundralibs/cacher)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

## Overview

The Cacher package provides a unified caching abstraction that works with multiple backends. A singleton `Cacher` manager handles engine registration and instance lifecycle, while `AbstractEngine` defines the common API that all cache engines implement.

## Browser / Worker compatibility

The `MEMORY` engine is process-local and works on every runtime — Deno,
Bun, Node, Cloudflare Workers and the browser. The `REDIS` and
`MEMCACHED` engines need a reachable TCP target, dialed through
`@tundralibs/drivers`' `RedisEngine`/`MemcachedEngine`, which connect via
`@tundralibs/compat/net`'s `connect()`. On **Workers** that now runs on
real TCP through `cloudflare:sockets` — no `nodejs_compat` flag needed —
so both engines work there. In a plain **browser** they still don't:
a browser has no raw TCP at all, `cloudflare:sockets` included.

The `WORKERS_KV` engine stores entries in a Workers KV namespace: through the
namespace `binding` from a Worker's `env`, inside a Worker or under
Miniflare, or through Cloudflare's KV REST API with `http` on any runtime.

`RedisCacher`/`MemCacher` statically import those `@tundralibs/drivers`
engines at module top level, so importing `@tundralibs/cacher` never
throws or fails to bundle anywhere — the driver classes load fine; it is
only the socket that a target lacks. The connection is deferred to
`connect()`, so a browser bundle that only ever touches `MemoryCacher`
runs fine and a Redis/Memcached engine fails only if you actually try to
`connect()` it.

## Modules

| Module             | Description                                                           | Documentation                                                                  |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `Cacher` (default) | Singleton manager for engine registration and cache instance creation | This page                                                                      |
| `AbstractEngine`   | Base class for custom cache engine implementations                    | [Custom Engine](#custom-engine)                                                |
| `./engines`        | Built-in engines: Memory, Redis, Memcached, Workers KV                | [Cacher-Engines](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Engines) |
| `./errors`         | `CacherError` and `CacherEngineError` error classes                   | [Cacher-Errors](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Errors)   |
| `./types`          | `CacherOptions`, `CacheValue`, `CacheValueOptions`                    | —                                                                              |

## Documentation

- [Engines Overview](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Engines) — All built-in cache engines and their common API
- [Memory Engine](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Memory) — In-process cache, no dependencies
- [Redis Engine](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Redis) — Redis-backed cache with TLS support
- [Memcached Engine](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Memcached) — Memcached-backed cache with TLS support
- [Workers KV Engine](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-WorkersKV) — Cloudflare Workers KV-backed cache for Workers
- [Errors](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Errors) — Error classes and error code reference

## Installation

**Deno:**

```bash
deno add @tundralibs/cacher
```

**Bun:**

```bash
bunx jsr add @tundralibs/cacher
```

**Node.js:**

```bash
npx jsr add @tundralibs/cacher
```

## Quick Start

### In-Memory Cache

```typescript
import { Cacher } from '@tundralibs/cacher';

// Create a memory cache instance
const cache = Cacher.create('MEMORY', 'my-cache', {
  defaultExpiry: 300, // 5 minutes
});

// Store a value
await cache.set('user:1', { name: 'Alice', role: 'admin' });

// Retrieve a value
const user = await cache.get<{ name: string; role: string }>('user:1');
console.log(user?.name); // 'Alice'

// Check existence
if (await cache.has('user:1')) {
  console.log('User is cached');
}

// Delete a value
await cache.delete('user:1');

// Clear all entries
await cache.clear();
```

### Redis Cache

```typescript
import { Cacher } from '@tundralibs/cacher';

const cache = Cacher.create('REDIS', 'session-cache', {
  host: 'localhost',
  port: 6379,
  password: 'secret',
  db: 0,
  defaultExpiry: 3600, // 1 hour
});

await cache.set('session:abc123', {
  userId: 42,
  expires: Date.now() + 3600000,
});
const session = await cache.get<{ userId: number; expires: number }>(
  'session:abc123',
);
```

### Memcached Cache

```typescript
import { Cacher } from '@tundralibs/cacher';

const cache = Cacher.create('MEMCACHED', 'object-cache', {
  host: 'localhost',
  port: 11211,
  defaultExpiry: 600,
});

await cache.set('product:1', { id: 1, name: 'Widget', price: 9.99 });
```

### Workers KV Cache

```typescript
import { Cacher, type WorkersKVNamespace } from '@tundralibs/cacher';

declare const env: { CACHE: WorkersKVNamespace }; // the Worker's env

const cache = Cacher.create('WORKERS_KV', 'page-cache', {
  binding: env.CACHE,
  defaultExpiry: 600,
});

await cache.set('page:home', { title: 'Home' });
```

## Engines

### Memory (`MEMORY`)

In-process cache with no external dependencies.

| Option          | Type     | Default | Description                                                     |
| --------------- | -------- | ------- | --------------------------------------------------------------- |
| `defaultExpiry` | `number` | `300`   | Default TTL in seconds. `0` = no expiry (max 2592000 = 30 days) |

### Redis (`REDIS`)

Uses a Redis server as the cache backend.

| Option           | Type                          | Default               | Description                                |
| ---------------- | ----------------------------- | --------------------- | ------------------------------------------ |
| `host`           | `string`                      | required              | Redis server hostname                      |
| `port`           | `number`                      | `6379`                | Redis server port                          |
| `username`       | `string`                      | —                     | Optional Redis username                    |
| `password`       | `string`                      | —                     | Optional Redis password                    |
| `db`             | `number`                      | —                     | Optional Redis database number             |
| `ssl`            | `boolean \| EngineSSLOptions` | —                     | TLS configuration (`true` for defaults)    |
| `pool`           | `EnginePoolOptions`           | `{ min: 1, max: 20 }` | Driver connection pool                     |
| `connectTimeout` | `number`                      | driver's 10           | Seconds to connect; `0` waits indefinitely |
| `commandTimeout` | `number`                      | none                  | Seconds a command may wait for its reply   |
| `defaultExpiry`  | `number`                      | `300`                 | Default TTL in seconds                     |

### Memcached (`MEMCACHED`)

Uses a Memcached server as the cache backend.

| Option           | Type                          | Default               | Description                                |
| ---------------- | ----------------------------- | --------------------- | ------------------------------------------ |
| `host`           | `string`                      | required              | Memcached server hostname                  |
| `port`           | `number`                      | `11211`               | Memcached server port                      |
| `maxBufferSize`  | `number`                      | `10`                  | Maximum buffer size in MB                  |
| `ssl`            | `boolean \| EngineSSLOptions` | —                     | TLS configuration (`true` for defaults)    |
| `pool`           | `EnginePoolOptions`           | `{ min: 1, max: 20 }` | Driver connection pool                     |
| `connectTimeout` | `number`                      | driver's 10           | Seconds to connect; `0` waits indefinitely |
| `commandTimeout` | `number`                      | none                  | Seconds a command may wait for its reply   |
| `defaultExpiry`  | `number`                      | `300`                 | Default TTL in seconds                     |

A command past `commandTimeout` fails with `OPERATION_FAILED`, the driver's
`QUERY_TIMEOUT` as its `cause`. Leaving either timeout unset keeps the
driver's default.

Redis and Memcached instances whose connection options (`pool` and timeouts
included) are identical share one driver engine per process, which closes when the last of
them is finalized; keys stay namespaced per instance. On Cloudflare Workers
nothing is shared and `pool` defaults to the driver's single connection.

### Workers KV (`WORKERS_KV`)

Uses a Cloudflare Workers KV namespace as the cache backend — through a
Worker's `binding`, or from anywhere else over the REST API with `http`
(low-volume use: it counts against Cloudflare's API rate limit). KV is
eventually consistent: a delete or `clear()` can take 60 seconds to reach other data
centres. The engine rejects `window` mode and any `expiry` between 1 and 59
seconds. See [Cacher-WorkersKV](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-WorkersKV).

| Option          | Type                   | Default | Description                                                 |
| --------------- | ---------------------- | ------- | ----------------------------------------------------------- |
| `binding`       | `WorkersKVNamespace`   | —       | The KV namespace from the Worker's `env`                    |
| `http`          | `WorkersKVHttpOptions` | —       | `{ accountId, namespaceId, apiToken, baseURL? }` — REST API |
| `defaultExpiry` | `number`               | `300`   | Default TTL in seconds: `0` (no expiry) or 60–2592000       |

Pass exactly one of `binding` or `http`.

## API Reference

### `Cacher.create(name, url, options)`

Creates or retrieves a named cache instance. The URL scheme picks the engine
and the URL carries the server; `options` holds only what a URL cannot, such
as `defaultExpiry`, `pool`, timeouts or TLS certificates.

```typescript
import { Cacher } from '@tundralibs/cacher';

const cache = Cacher.create('sessions', 'rediss://:secret@localhost:6380/0', {
  defaultExpiry: 3600,
});
```

| URL                              | Engine       | Sets                                                    |
| -------------------------------- | ------------ | ------------------------------------------------------- |
| `redis://user:pass@host:port/N`  | `REDIS`      | `host`, `port`, `username`, `password`, `db: N`         |
| `rediss://…`                     | `REDIS`      | as `redis://`, plus `ssl: true`                         |
| `memcached://host:port`          | `MEMCACHED`  | `host`, `port`                                          |
| `memory:///`                     | `MEMORY`     | nothing                                                 |
| `kv:///`                         | `WORKERS_KV` | nothing; pass `binding` in options                      |
| `kv://<accountId>/<namespaceId>` | `WORKERS_KV` | `http`; pass `apiToken` and optional `baseURL`          |
| `<name>://user:pass@host:port/d` | registered   | `host`, `port`, `username`, `password`, `database: 'd'` |

A custom engine answers to its registered name in lower case, so only a name
that is a valid URL scheme can be reached this way. Percent-encode reserved
characters in credentials; an empty username with a password is password-only
Redis AUTH.

The options must not repeat or contradict the URL. `host`, `port`, `username`,
`password`, `db` or `database` in options throw `CacherEngineError`
`CONFIG_INVALID` naming the field, as do `ssl: false` with `rediss://`, any
other `ssl` with `redis://`, and a query string, fragment or path the scheme
does not use. Errors never include the value.

### `Cacher.create(engine, name, options)`

**Deprecated:** use the URL form above. This form is removed in the next major
version.

Creates or retrieves a named cache instance for the specified engine.

```typescript
import { Cacher } from '@tundralibs/cacher';

const cache = Cacher.create('MEMORY', 'my-cache', { defaultExpiry: 300 });
```

The instance `name` must not contain `:` — it is the reserved namespace
separator (entries are stored as `${name}:${key}`), and a colon in the name
would let one namespace become a prefix of another and break the namespace
isolation guaranteed by `clear()`. The same rule is enforced by
`AbstractEngine`, so it also applies when an engine is constructed directly
(e.g. `new RedisCacher('user-cache', …)`), not just through `Cacher.create`.

> **Calling `create()` again for an existing name ignores `options`.** The
> manager returns the already-built instance verbatim — it does not merge,
> replace, or even read the new `options` object (only the `engine` type is
> checked, and a mismatch throws). `Cacher.create('MEMORY', 'x', { defaultExpiry: 300 })`
> followed later by `Cacher.create('MEMORY', 'x', { defaultExpiry: 60 })`
> still has a 300-second default. To rebuild `'x'` with different options,
> call `await Cacher.removeInstance('x')` first (or `await Cacher.clear()`
> to drop every instance).

### `Cacher.addEngine(name, engine)`

Registers a custom cache engine constructor.

```typescript
import { AbstractEngine, Cacher } from '@tundralibs/cacher';
import type { CacherOptions, CacheValue } from '@tundralibs/cacher/types';

class MyCustomEngine extends AbstractEngine<CacherOptions> {
  public readonly Engine = 'CUSTOM';

  protected _set(_key: string, _value: CacheValue): void {}
  protected _get(_key: string): CacheValue | undefined {
    return undefined;
  }
  protected _has(_key: string): boolean {
    return false;
  }
  protected _delete(_key: string): void {}
  protected _clear(): void {}
}

Cacher.addEngine('CUSTOM', MyCustomEngine);
const cache = Cacher.create('CUSTOM', 'custom-cache', { defaultExpiry: 300 });
```

### `Cacher.getInstance(name)` / `Cacher.hasInstance(name)`

Look up an instance already built by `Cacher.create()` without constructing a
new one. `getInstance` returns `undefined` (not a throw) for an unknown or
invalid name; `hasInstance` returns `false`.

```typescript
import { Cacher } from '@tundralibs/cacher';

Cacher.create('MEMORY', 'lookup-demo', { defaultExpiry: 300 });

if (Cacher.hasInstance('lookup-demo')) {
  const cache = Cacher.getInstance('lookup-demo')!;
  await cache.set('key', 'value');
}
```

### `Cacher.removeInstance(name)`

Finalizes (disconnects, for Redis/Memcached) and forgets one named instance,
returning `true` if it existed. This is the only way to change an existing
name's engine or options — see the callout on `Cacher.create()` above.

```typescript
import { Cacher } from '@tundralibs/cacher';

Cacher.create('MEMORY', 'removable', { defaultExpiry: 300 });
const removed = await Cacher.removeInstance('removable');
console.log(removed); // true
```

### `Cacher.getRegisteredEngines()` / `Cacher.getActiveInstances()`

List the engine identifiers registered with `addEngine` (built-in engines
included) and the instance names built with `create`, both sorted
alphabetically.

```typescript
import { Cacher } from '@tundralibs/cacher';

Cacher.create('MEMORY', 'inventory-demo', { defaultExpiry: 300 });

console.log(Cacher.getRegisteredEngines()); // ['MEMCACHED', 'MEMORY', 'REDIS', 'WORKERS_KV']
console.log(Cacher.getActiveInstances().includes('inventory-demo')); // true
```

### `Cacher.clear()`

Finalizes and removes **every** active instance process-wide — not to be
confused with `cache.clear()` below, which only empties one instance's
entries and leaves the instance itself registered and usable.

```typescript
import { Cacher } from '@tundralibs/cacher';

Cacher.create('MEMORY', 'shutdown-demo', { defaultExpiry: 300 });

// Application shutdown: disconnect every Redis/Memcached instance and
// drop all instances from the manager's registry.
await Cacher.clear();
console.log(Cacher.getActiveInstances().length); // 0
```

> **`Cacher.clear()` (manager) vs. `cache.clear()` (instance).** `Cacher.clear()`
> tears down and unregisters every instance the manager knows about — after
> it runs, `Cacher.getInstance(name)` returns `undefined` for names that
> existed a moment ago, and a later `Cacher.create()` with the same name
> builds a fresh instance (this time honouring the new `options`, since the
> old one is gone). `cache.clear()` only deletes that one instance's data —
> the instance stays connected and registered.

### `cache.set<T>(key, value, options?)`

Stores a value in the cache. The value is JSON-serialized.

| Parameter        | Type      | Description                                |
| ---------------- | --------- | ------------------------------------------ |
| `key`            | `string`  | Cache key                                  |
| `value`          | `T`       | Value to cache (must be JSON-serializable) |
| `options.expiry` | `number`  | Override TTL in seconds for this entry     |
| `options.window` | `boolean` | Extend TTL on each access (sliding expiry) |

`expiry` accepts fractional seconds, but only the **Memory** engine honours
sub-second precision (it uses millisecond timers). **Redis** and **Memcached**
operate in whole seconds, and they normalise a fractional TTL differently.
**Redis** rounds it up to the next whole second (e.g. `1.2` → 2s). **Memcached**
truncates it toward zero (e.g. `1.9` → 1s), except that a positive sub-second
TTL is clamped up to `1s` (e.g. `0.2` → 1s) so it is never mistaken for `0`
("never expire"). An `expiry` of `0` always means "never expire" on both.

### `cache.get<T>(key, options?)`

Retrieves a cached value. Returns `undefined` if the key does not exist or has expired.

With `options.expiry` (seconds, above 0 and at most 30 days) the read also
sets a found key's remaining lifetime, in place of its own `window` renewal.
On Redis (`GETEX`, 6.2+) and Memcached (`gat`, 1.5.3+) that is one round
trip instead of a read then a TTL update. An older server that rejects the
command is remembered per connection and served with the two round trips.
Workers KV throws `OPERATION_NOT_SUPPORTED`.

```ts
import { MemoryCacher } from '@tundralibs/cacher/engines';

const sessions = new MemoryCacher('sessions', {});
await sessions.set('s:1', { userId: 7 }, { expiry: 1800 });
const session = await sessions.get('s:1', { expiry: 1800 }); // 30 more minutes
```

### `cache.has(key)`

Returns `true` if the key exists and has not expired.

### `cache.delete(key)`

Removes a single entry from the cache.

### `cache.getMany(keys)` / `cache.setMany(entries, options?)` / `cache.deleteMany(keys)`

Many keys in one call. `getMany` returns a `Map` holding only the keys
found (missing and expired ones are absent); `setMany` takes `{ key: value }`
or `[key, value]` pairs and applies the same `expiry` / `window` to every
entry, validating them all before writing any. Bulk calls save round trips
but are **not atomic**: a failure part-way can leave some entries written.

```ts
import { MemoryCacher } from '@tundralibs/cacher/engines';

const cache = new MemoryCacher('pages', {});
await cache.setMany({
  'page:home': { title: 'Home' },
  'page:about': { title: 'About' },
}, {
  expiry: 600,
});
const pages = await cache.getMany<{ title: string }>(['page:home', 'page:faq']);
pages.get('page:home'); // { title: 'Home' }; 'page:faq' is not in the Map
await cache.deleteMany(['page:home', 'page:about']);
```

| Engine            | Bulk calls                                                      |
| ----------------- | --------------------------------------------------------------- |
| Memory            | in-process                                                      |
| Redis             | one `MGET` / one `MULTI` of `SET … EX` / one multi-key `DEL`    |
| Memcached         | one multi-key `get` per 100 keys; parallel writes and deletes   |
| Workers KV `http` | REST bulk endpoints — one request per 100 reads / 10 000 writes |
| Workers KV        | parallel single calls through the binding                       |

### `cache.add(key, value, options?)` / `cache.increment(key, by?, options?)`

Atomic primitives for state every server copy shares — rate limits,
single-use tokens and nonces, locks. Never build these from `get` + `set`:
two copies can both read the old value.

```ts
import { MemoryCacher } from '@tundralibs/cacher/engines';

const shared = new MemoryCacher('limits', {});
// Set only if absent: true for exactly one of any concurrent callers.
if (!await shared.add('nonce:n-42', true, { expiry: 600 })) {
  throw new Error('nonce reused');
}
// Atomic counter, created at `by` with `expiry` when absent.
const hits = await shared.increment('ip:203.0.113.7', 1, { expiry: 60 });
await shared.get<number>('ip:203.0.113.7'); // the count, as a number
```

`expiry` defaults to `defaultExpiry`; on `increment` it applies when the
counter is created. `by` must be a positive integer, and incrementing a key
that holds a non-integer value fails with `OPERATION_FAILED`.

| Engine     | `add`         | `increment`                                         |
| ---------- | ------------- | --------------------------------------------------- |
| Memory     | one sync step | one sync step                                       |
| Redis      | `SET NX EX`   | `INCRBY` + `EXPIRE NX` in MULTI (Redis 7+ / Valkey) |
| Memcached  | `add`         | `incr`, creating with `add` when absent             |
| Workers KV | refused       | refused                                             |

Workers KV throws `OPERATION_NOT_SUPPORTED` for both: it is eventually
consistent, so neither can be atomic, and cacher never emulates them.

### `cache.deleteIfEquals(key, expected)`

Deletes `key` only if it still holds `expected`, atomically, and returns
`true` when it did. This releases a lock safely: if the lock expired and
another holder took it, the release leaves their lock alone, where a
`get` then `delete` would remove it.

```ts
import { MemoryCacher } from '@tundralibs/cacher/engines';

const locks = new MemoryCacher('locks', {});
const token = crypto.randomUUID();
if (await locks.add('lock:report', token, { expiry: 30 })) {
  try {
    // ... the work the lock guards
  } finally {
    await locks.deleteIfEquals('lock:report', token);
  }
}
```

Equal means the same serialized form: the stored value's `JSON.stringify`
encoding, as `set` wrote it, is identical to that of `expected`. Objects
compare by key order too (`{ a: 1, b: 2 }` is not `{ b: 2, a: 1 }`), and a
counter left by `increment` equals its number.

| Engine     | `deleteIfEquals`                                               |
| ---------- | -------------------------------------------------------------- |
| Memory     | one sync step                                                  |
| Redis      | one `EVAL` that compares and `DEL`s                            |
| Memcached  | `gets`, then a delete guarded by its CAS (memcached 1.6.10+)   |
| Workers KV | refused: `OPERATION_NOT_SUPPORTED`, as for `add` / `increment` |

### `cache.clear()`

Removes all entries in this cache instance's namespace, leaving other
namespaces on the same backend untouched. This is **not** the same operation
as the manager-level `Cacher.clear()` documented above — this one only
empties data; the instance itself stays connected and registered.

On **Memory** and **Redis** the entries are deleted outright. **Redis**'s
`clear()` walks `${name}:*` with `SCAN` and `DEL`s each batch, so it never
blocks the server the way `KEYS` would — see
[Cacher-Redis.md](https://github.com/TundraSoft/TundraLibs/wiki/Cacher-Redis#notes). **Memcached**
has no key enumeration, so the engine keys every entry with a per-namespace
version and `clear()` bumps that version: prior entries become unreachable
immediately for the clearing instance, then get reclaimed by Memcached's LRU
eviction over time rather than being deleted synchronously. No server-wide
`flush_all` is issued, so cachers sharing the server are unaffected. Other
instances of the same namespace (e.g. peer processes) pick up the clear within
about a second — each caches the version counter locally but re-reads it on a
short interval, so there is no unbounded window where a peer serves cleared
data or writes invisible keys.

## Window Mode

Setting `window: true` when calling `set()` enables sliding expiry — the TTL is reset each time the value is accessed with `get()`.

```typescript
import { Cacher } from '@tundralibs/cacher';

const cache = Cacher.create('MEMORY', 'session-cache', {});
const data = { userId: 42 };

// Entry expires 5 minutes after the last access, not after creation
await cache.set('active-session', data, { expiry: 300, window: true });
```

## Custom Engine

Extend `AbstractEngine` to implement a custom backend.

```typescript
import { AbstractEngine } from '@tundralibs/cacher';
import type { CacherOptions, CacheValue } from '@tundralibs/cacher/types';

class FileEngine extends AbstractEngine<CacherOptions> {
  public readonly Engine = 'FILE';

  protected async _set(key: string, value: CacheValue): Promise<void> {
    // write to disk
  }

  protected async _get(key: string): Promise<CacheValue | undefined> {
    // read from disk
    return undefined;
  }

  protected async _has(key: string): Promise<boolean> {
    // check existence
    return false;
  }

  protected async _delete(key: string): Promise<void> {
    // remove file
  }

  protected async _clear(): Promise<void> {
    // remove all files for this namespace
  }
}
```

## Error Handling

```typescript
import { Cacher } from '@tundralibs/cacher';
import { CacherError } from '@tundralibs/cacher/errors';

try {
  const cache = Cacher.create('REDIS', 'my-cache', { host: 'localhost' });
} catch (err) {
  if (err instanceof CacherError) {
    console.error('Cacher error:', err.message);
  }
}
```

| Error Class         | When thrown                                       |
| ------------------- | ------------------------------------------------- |
| `CacherError`       | Invalid engine name, duplicate registration       |
| `CacherEngineError` | Connection failures, invalid operations or params |

## Features

| Feature                  | Memory | Redis | Memcached |
| ------------------------ | ------ | ----- | --------- |
| No external dependencies | ✅     | ❌    | ❌        |
| Distributed/shared cache | ❌     | ✅    | ✅        |
| TLS support              | ❌     | ✅    | ✅        |
| Window (sliding) expiry  | ✅     | ✅    | ✅        |
| Custom TTL per entry     | ✅     | ✅    | ✅        |
| Namespace isolation      | ✅     | ✅    | ✅        |

## License

MIT
