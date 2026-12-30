# Redis Engine

Redis driver speaking RESP3 (with RESP2 fallback) over plain TCP. Built
from scratch on `@tundralibs/compat/net` — no external dependencies,
runs on Deno, Bun, and Node.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Capabilities

- RESP3 negotiation via `HELLO 3` with auth, RESP2 fallback for older
  servers
- Logical database selection (`SELECT N`)
- Strings: `get` / `set` (with `EX`/`PX`/`NX`/`XX`/`KEEPTTL`) /
  `getex` (with `EX`/`PX`; Redis 6.2+ / Valkey 7+) / `mset` / `mget` /
  `incr` / `incrBy` / `decr` / `decrBy` / `append` / `strlen`
- Keys: `del` / `unlink` (Redis 4+) / `exists` / `expire` / `pexpire` /
  `ttl` / `persist` / `type` / `rename` / `keys` / `scan`
- Hashes: `hset` / `hget` / `hmget` / `hgetAll` / `hdel` / `hexists` /
  `hlen` / `hkeys` / `hvals` / `hincrBy`
- Lists: `lpush` / `rpush` / `lpop` / `rpop` / `lrange` / `llen`
- Sets: `sadd` / `srem` / `smembers` / `sismember` / `scard`
- Sorted sets: `zadd` / `zrem` / `zrange` / `zscore` / `zcard`
- Server: `info` / `select` / `flushDb` / `flushAll` / `dbsize` / `echo`
- Pub/sub: `publish` / `subscribe` (see [Pub/sub](#pubsub))
- Scripting: `eval` (see [Scripting](#scripting))
- Transactions: `multi` (see [Transactions](#transactions))
- TLS / SSL support
- Pool integration — each pooled resource is a `RedisConnection`
  wrapping the TCP socket and the receive buffer

## Quick Start

```typescript
import { RedisEngine } from '@tundralibs/drivers/redis';

const redis = new RedisEngine('cache', {
  host: 'localhost',
  port: 6379,
  password: 'secret',
  pool: { min: 1, max: 8 },
});

await redis.set('user:1', JSON.stringify({ name: 'Alice' }), { ex: 60 });
const raw = await redis.get('user:1');

await redis.disconnect();
```

## Exports

`@tundralibs/drivers/redis` exports:

- `RedisEngine` — the engine class.
- `RedisConnection` — the pooled connection wrapping the TCP socket and
  receive buffer (each pool resource is one of these).
- `RedisEngineOptions` (type) — the constructor options shape (see
  [Configuration](#configuration)).
- `RedisSubscription` (type) — what `subscribe` resolves to.
- `RespValue` (type) — a parsed reply, as `eval` and `multi` return it:
  branch on `kind` (`'integer'`, `'bulk'`, `'array'`, …) and read `value`.
- `RespError` — the error carried by a `RespValue` of kind `'error'`, with
  the reply's first token on `prefix`.

## Configuration

Extends [`EngineOptions`](../../docs/Drivers-BaseEngine.md#configuration).

| Option             | Type                | Default | Notes                                                                                                                                                                                                                     |
| ------------------ | ------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`             | `string`            | —       | Required.                                                                                                                                                                                                                 |
| `port`             | `number`            | `6379`  |                                                                                                                                                                                                                           |
| `username`         | `string`            | —       | Optional. Send only if Redis 6+ ACL is enabled.                                                                                                                                                                           |
| `password`         | `string`            | —       | Optional.                                                                                                                                                                                                                 |
| `database`         | `number`            | `0`     | Logical DB index.                                                                                                                                                                                                         |
| `connectTimeoutMs` | `number`            | `10000` | Milliseconds to open one connection: TCP dial, TLS, and the protocol handshake and login together. Past it the attempt fails with `CONNECTION_FAILED` and its pool slot is freed. `0` waits indefinitely.                 |
| `commandTimeoutMs` | `number`            | —       | Milliseconds a command may wait for its reply. Past it the command fails with `QUERY_TIMEOUT` and the connection is closed and destroyed, so a late reply is never read as the next command's. Unset or `0`: no deadline. |
| `maxBufferSize`    | `number`            | `16`    | MiB. A reply larger than this throws `OPERATION_FAILED`; because the frame is left mid-stream, the connection is closed and destroyed (never recycled) so the leftover bytes can't be served to the next command.         |
| `ssl`              | `boolean` \| object | —       | `true`/`false` for defaults, or a [`TLSOptions`](../../docs/Drivers-BaseEngine.md#configuration) object plus the engine-only `enforce` field below.                                                                       |
| `ssl.enforce`      | `boolean`           | `true`  | When `true`, any TLS failure throws. When `false`, Redis retries the connection in plaintext (cleartext credentials and data) and emits a `notice`.                                                                       |

## Connection health

A connection a failed command left unusable is destroyed rather than
returned to the pool: a server _error reply_ leaves the socket in a known
state and the connection is kept, but an I/O or parse failure is not. A
rejected read or write (ECONNRESET, EPIPE, an aborted TLS session), a socket
closed mid-reply, and a reply that overran `maxBufferSize` all mark the
`RedisConnection` closed, so `_validateResource` rejects it and the pool
replaces it — including on paths that release rather than destroy, such as
`ping()`.

## Auth handshake

`HELLO 3 [AUTH user pass]` is tried first. If the server responds with
an error (Redis < 6 doesn't recognize HELLO), the driver falls back to
plain `AUTH` + RESP2. After auth, `SELECT` runs if the engine's current
target database is non-zero (the configured `database`, or whatever a later
`select()` set — so a reconnected/new pooled connection lands on the same
keyspace as the rest of the pool).

## Logical database (`select`)

`select(n)` is **pool-wide**, not per-connection: it switches the connection
it acquires, records `n` as the engine's target database, and every other
pooled connection converges onto `n` the next time it is used (via a
`SELECT` issued before the command). New connections adopt the target during
their handshake. This keeps a multi-connection pool from splitting across
keyspaces — otherwise `select()` would move a single arbitrary connection and
subsequent commands would land on a random database. The sanctioned way to
pin a keyspace up front is still the `database` option.

The engine target only moves once the **server accepts** the index. If the
server rejects it — out of range for its `databases` setting (16 by default),
or cluster mode, which refuses `SELECT` outright — `select()` throws
`OPERATION_FAILED` and the engine stays on the database it was already using;
subsequent commands are unaffected.

## Scripting

`eval(script, keys, args)` runs a Lua script on the server in one round trip
(`EVAL`). The script runs atomically, so a read-then-write on a key cannot
interleave with another client.

- **Signature:** `eval(script: string, keys?: readonly string[], args?: ReadonlyArray<string | number>): Promise<RespValue>`
- **Parameters:** `keys` become the script's `KEYS`, `args` its `ARGV`.
- **Returns:** the script's reply as a `RespValue`, unconverted.
- **Throws:** `OPERATION_FAILED` when the script fails or Redis returns an
  error reply.

The script text is sent on every call; `EVALSHA` is not used.

```typescript
import { RedisEngine } from '@tundralibs/drivers/redis';

const redis = new RedisEngine('cache', { host: 'localhost', port: 6379 });

// Delete the key only while it still holds the value this caller wrote.
const reply = await redis.eval(
  "if redis.call('GET', KEYS[1]) == ARGV[1] " +
    "then return redis.call('DEL', KEYS[1]) else return 0 end",
  ['lock:report'],
  ['owner-42'],
);
const deleted = reply.kind === 'integer' && reply.value === 1;
```

## Pub/sub

`subscribe(channel, handler)` calls `handler` with each message published on
`channel`, by any client.

- **Signature:** `subscribe(channel: string, handler: (message: string) => void): Promise<RedisSubscription>`
- **Returns:** once Redis has confirmed the subscription, so a message
  published after that is delivered. The result's `unsubscribe()` ends this
  handler's subscription; calling it again does nothing.
- **Throws:** `CONNECTION_FAILED` when the connection cannot be opened,
  `PERMISSION_DENIED` when an ACL refuses the channel, `QUERY_TIMEOUT` when
  `commandTimeoutMs` passes without a confirmation.

```typescript
import { RedisEngine } from '@tundralibs/drivers/redis';

const redis = new RedisEngine('events', {
  host: 'localhost',
  port: 6379,
  _onerror: (id, error) => console.error(id, error.message),
});

const subscription = await redis.subscribe('orders', (message) => {
  console.log('order', message);
});
await redis.publish('orders', JSON.stringify({ id: 42 }));

await subscription.unsubscribe();
await redis.disconnect();
```

**One extra connection.** All of an engine's subscriptions share one
connection, opened by the first `subscribe` and closed after the last
`unsubscribe()`. It is outside the pool: `pool.max` and `poolStats` do not
count it. Handlers on the same channel share one Redis subscription.

**At most once.** If that connection drops, the engine emits `error` with
`CONNECTION_LOST`, reconnects, and subscribes every channel again. It retries
after 100 ms, doubling to at most 10 s, and emits `error` for each failed
attempt. Messages published while it was down are lost: Redis pub/sub does
not replay them. A network that fails without closing the connection goes
unnoticed until the operating system reports it. For delivery that must not
be missed, store the data and use the message only as a signal to read it.

**Handler errors.** A handler that throws, or returns a promise that rejects,
is reported as an `error` event with code `OPERATION_FAILED` and the original
error as `cause`. The other handlers and later messages still run.

**Disconnecting.** `disconnect()` ends every subscription.

**Runtimes.** `subscribe` opens the same kind of TCP connection as every
other command. On a runtime with no socket primitive, such as Vercel Edge or
the browser, it fails with `CONNECTION_FAILED`, with compat's
`UnsupportedRuntimeError` as the `cause`. On Cloudflare Workers a socket
belongs to the request that opened it, so a subscription cannot outlive its
request.

## Transactions

`multi(commands)` runs a list of commands atomically inside a
`MULTI` / `EXEC` block on a single pooled connection.

- **Signature:** `multi(commands: ReadonlyArray<ReadonlyArray<string | number>>): Promise<RespValue[]>`
- **Parameters:** `commands` — the commands to queue, each an array of
  parts (e.g. `['SET', 'k', 'v']`).
- **Returns:** the `EXEC` reply array — one entry per queued command.
- **Throws:** `OPERATION_FAILED` if `MULTI`, a queued command, or `EXEC`
  errors (a failed queue triggers `DISCARD`).

```typescript
import { RedisEngine } from '@tundralibs/drivers/redis';

const redis = new RedisEngine('cache', { host: 'localhost', port: 6379 });

const replies = await redis.multi([
  ['SET', 'counter', '1'],
  ['INCR', 'counter'],
]);
```

## Errors

Standard `EngineError` codes. The handshake throws `INVALID_AUTH` /
`OPERATION_FAILED` as appropriate.

A connection that dies under a command, such as one ended by `CLIENT KILL`, a
restart, or a failed socket read or write, fails that command with
`CONNECTION_LOST` on every runtime, and the next command runs on a new
connection. Whether the command ran is under
[`CONNECTION_LOST`](../../docs/Drivers-Errors.md#connection_lost). A
connection the server closes while it is idle in the pool is
[replaced before the next command](../../docs/Drivers-BaseEngine.md#when-the-server-closes-an-idle-connection).

## Soak testing

```bash
deno run --allow-all packages/drivers/engines/redis/soak.ts
SOAK_DURATION_S=120 deno run --allow-all packages/drivers/engines/redis/soak.ts
```

[← Back to Drivers](../../README.md)
