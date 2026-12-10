# Postgres Engine

Wire-protocol Postgres driver — written from scratch over `compat.connect`.
No external dependencies, runs on Deno, Bun, and Node.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Status: 1.0.0-rc](https://img.shields.io/badge/Status-1.0.0--rc-yellow)

## Status

Functional and tested against Postgres 12+ on the common path. Treat as
needing real-world soak testing before relying on it for production. A
30-minute soak (1.08M ops, 6 concurrent workers) runs clean in the test
suite (`packages/drivers/engines/postgres/soak.ts`).

## Capabilities

- PostgreSQL wire protocol v3.0 (Postgres ≥ 7.4)
- SCRAM-SHA-256 auth (PG 10+ default) + cleartext password (warns when sent
  over an unencrypted connection — see `allowCleartextPassword`) + MD5
  password when opted in with `allowMd5Password`
- **Binary parameter format** for `int4`, `int8`, `float8`, `bool`,
  `timestamptz`, `bytea`, `jsonb` — text format for everything else
- Result decoding: text format (binary decode is a v1.x add)
- `:name:` named parameters (rewritten internally to `$N`)
- Transactions (commit / rollback / auto-rollback / timeout)
- Server `NOTICE` messages emitted as the `notice` event
- Custom `applicationName` and `statementTimeoutMs`

## Authentication

SCRAM-SHA-256 is the recommended mechanism and provides mutual
authentication (the server must prove it knows the stored key). MD5 is
refused by default — see [MD5](#md5) below.

Cleartext-password auth (`AuthenticationCleartextPassword`) sends the
password in the clear. Over an **unencrypted** connection that leaks the
credential to any on-path attacker, and it is the lever a rogue/MITM server
pulls to downgrade away from SCRAM's mutual-auth guarantee.

The driver still authenticates in that situation — `pg_hba` `password` and
PgBouncer's `auth_type = plain` are real, working deployments, and libpq
does the same unless `require_auth` is pinned — but it is **loud** about it:
every cleartext handshake over a non-TLS socket emits a `notice` beginning
`WARNING: server requested cleartext-password auth over an unencrypted
connection …`, the same treatment an `ssl.enforce: false` downgrade gets.
Subscribe to the `notice` event (or pass `_onnotice`) if you want that in
your logs.

To harden, set **`allowCleartextPassword: false`**: the driver then throws
`INVALID_AUTH` instead of sending the password over an unencrypted socket.
Combined with the default MD5 refusal, that pins the connection to
SCRAM-SHA-256 (or to cleartext over TLS, which is always permitted — the
transport is already encrypted).

```typescript
import { PostgresEngine } from '@tundralibs/drivers/postgres';

// Refuse to send a password unless the transport is encrypted.
const pg = new PostgresEngine('app', {
  host: 'db.internal',
  database: 'app',
  username: 'app',
  password: '...',
  allowCleartextPassword: false,
});
```

Password normalization follows PostgreSQL: SCRAM applies SASLprep
(RFC 4013), and for a password SASLprep rejects (a prohibited code point or
a bidi violation) the driver falls back to the **raw** password — matching
what the server and libpq do, so such credentials keep authenticating.

### MD5

When the server asks for MD5 (`AuthenticationMD5Password`) the driver throws
`INVALID_AUTH` unless **`allowMd5Password: true`** is set. Set it only for a
peer that offers nothing better: Cloudflare Hyperdrive asks Workers for MD5 on
the Worker → Hyperdrive hop, with short-lived credentials it generates, and
PgBouncer with `auth_type = md5` asks for it too.

While the flag is on, the password is exposed to offline cracking:

- **Downgrade.** MD5 has no server proof, so a rogue server, or anyone who can
  intercept the connection, can ask for MD5 even where the real server would
  use SCRAM-SHA-256. It chooses the salt and receives
  `md5(md5(password + user) + salt)`, which it can brute-force offline.
- **Eavesdropping.** Over an unencrypted connection, anyone who can read the
  traffic captures the same salted hash. The driver emits **no** warning for
  this, unlike cleartext passwords, because it would fire on every Hyperdrive
  connection.

TLS closes both when `ssl` is set with `enforce` left on (the default) and
certificate verification not disabled: an interceptor can neither read the
exchange nor answer in the server's place. Keep the flag off for connections
that go straight to Postgres, and give it its own engine configuration rather
than sharing one config between the Hyperdrive connection and a direct one.

```typescript
import { PostgresEngine } from '@tundralibs/drivers/postgres';

// The Worker's Hyperdrive binding (`env.HYPERDRIVE`).
declare const hyperdrive: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
};

const pg = new PostgresEngine('app', {
  host: hyperdrive.host,
  port: hyperdrive.port,
  username: hyperdrive.user,
  password: hyperdrive.password,
  database: hyperdrive.database,
  allowMd5Password: true,
  // A connection per acquire: no socket outlives its request.
  pool: { min: 0, max: 4, maxIdle: 0 },
});
```

Build that engine once per isolate and reuse it across requests. Workers
refuses to let one request use a socket another request opened, so the pool
must never keep or pass on a connection: `maxIdle: 0` closes each one on
release and lets a waiting request open its own. Hyperdrive pools the real
database connections on its side, so a fresh socket per acquire is cheap.
Without `maxIdle: 0`, a shared engine fails every other request with
`Cannot perform I/O on behalf of a different request`.

## Quick Start

```typescript
import { PostgresEngine } from '@tundralibs/drivers/postgres';

const pg = new PostgresEngine('app', {
  host: 'localhost',
  port: 5432,
  database: 'app',
  username: 'app',
  password: '...',
  pool: { min: 2, max: 10 },
});

const r = await pg.execute({
  sql: 'SELECT id, name FROM users WHERE id = :id:',
  params: { id: 1 },
});

console.log(r.data);
await pg.disconnect();
```

## Configuration

Extends [`SQLEngineOptions`](../../docs/Drivers-SQLEngine.md#configuration).

| Option                   | Type      | Default | Notes                                                                                                                                                                                                                                                                                                                 |
| ------------------------ | --------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`                   | `string`  | —       | Required.                                                                                                                                                                                                                                                                                                             |
| `port`                   | `number`  | `5432`  |                                                                                                                                                                                                                                                                                                                       |
| `database`               | `string`  | —       | Required.                                                                                                                                                                                                                                                                                                             |
| `username`               | `string`  | —       | Required.                                                                                                                                                                                                                                                                                                             |
| `password`               | `string`  | —       | Optional (e.g. local trust auth).                                                                                                                                                                                                                                                                                     |
| `applicationName`        | `string`  | `Name`  | Sent in StartupMessage as `application_name`.                                                                                                                                                                                                                                                                         |
| `connectTimeoutMs`       | `number`  | `10000` | Milliseconds to open one connection: TCP dial, TLS, and the protocol handshake and login together. Past it the attempt fails with `CONNECTION_FAILED` and its pool slot is freed. `0` waits indefinitely. There is no client-side deadline on a query: a slow query is bounded on the server by `statementTimeoutMs`. |
| `statementTimeoutMs`     | `number`  | —       | Sent in StartupMessage as `statement_timeout`. PgBouncer refuses it (see [Behind PgBouncer](#behind-pgbouncer--pgcat--rds-proxy)).                                                                                                                                                                                    |
| `ssl`                    | various   | —       | See [SSL/TLS](../../docs/Drivers-BaseEngine.md#configuration).                                                                                                                                                                                                                                                        |
| `allowCleartextPassword` | `boolean` | `true`  | Permit cleartext-password auth over an **unencrypted** connection. Permitted by default but warns via `notice` on every such handshake; set `false` to throw `INVALID_AUTH` instead (see [Authentication](#authentication)).                                                                                          |
| `allowMd5Password`       | `boolean` | `false` | Answer MD5 password auth. Refused with `INVALID_AUTH` by default; set `true` only for a peer that offers nothing better, such as Cloudflare Hyperdrive (see [MD5](#md5)).                                                                                                                                             |
| `allowNonUtcTimeZone`    | `boolean` | `false` | Keep the server's session `TimeZone`. By default the driver asks for UTC at startup (see [Time zone](#time-zone)).                                                                                                                                                                                                    |

## Behind PgBouncer / pgcat / RDS Proxy

Just point `host` / `port` at the pooler. **Don't configure the driver's
`pool` option** — single-connection mode keeps a single backend and lets
the server-side pooler do its job. With `pool: { max: N }` you'd be
running a pool on top of a pool.

The driver uses the unnamed prepared-statement slot, so it is compatible
with PgBouncer's transaction-pooling mode out of the box. Don't use
LISTEN/NOTIFY, advisory locks, or session-scoped `SET` under transaction
pooling — those break regardless of the driver.

On auth: PgBouncer's `auth_type = md5` needs `allowMd5Password: true` (see
[MD5](#md5)); prefer `scram-sha-256`. `auth_type = plain` works, but if the hop
to the pooler is unencrypted every connection emits the cleartext-auth
warning described under [Authentication](#authentication); set
`allowCleartextPassword: false` if you would rather that be a hard failure.

On startup parameters: the driver sends `user`, `database`,
`client_encoding` and `application_name` in its startup message, `TimeZone`
unless `allowNonUtcTimeZone` is set, and `statement_timeout` when
`statementTimeoutMs` is set. PgBouncer takes the first five and refuses
`statement_timeout`, so with `statementTimeoutMs` set, even to `0`,
`connect()` throws `CONNECTION_FAILED` and the message names the parameter.
Leave `statementTimeoutMs` unset behind a pooler, or add `statement_timeout`
to the pooler's `ignore_startup_parameters`. PgBouncer's manual says a
parameter listed there is accepted and ignored, so the timeout then has to
come from the server, for example
`ALTER ROLE app SET statement_timeout = '5s'`. The driver does not fall back
to a `SET` after connect: under transaction pooling the next statement can run
on another backend, where the setting would not hold.

## Type round-trips

| Postgres type                        | JS                             |
| ------------------------------------ | ------------------------------ |
| `int2` / `int4`                      | `number`                       |
| `int8` (BIGINT)                      | `bigint` (preserves precision) |
| `float4` / `float8`                  | `number`                       |
| `bool`                               | `boolean`                      |
| `text` / `varchar`                   | `string`                       |
| `bytea`                              | `Uint8Array`                   |
| `json` / `jsonb`                     | parsed object                  |
| `date` / `timestamp` / `timestamptz` | `Date`                         |
| `numeric`                            | `string` (preserves precision) |
| `uuid`                               | `string`                       |

### Numbers as parameters

An integer `number` is sent as `int4`, or `int8` past the `int4` range. Any
other number, an integer past the `int8` range included, is sent as `float8`,
unless its shortest text, `String(n)`, has more than 15 significant digits:
that number is sent as `numeric` text. Postgres converts `float8` to `numeric`
with 15 digits, so this keeps every digit of `1234567890.123456` in a
`numeric` or `decimal` column. A `float8` or `real` column stores the same
value either way, except for a number exactly halfway between two `real`
values, which is therefore always sent as `float8`.

Such a number then acts as a `numeric`, not a `float8`:

- In an expression such as `SELECT :v:`, `2 + :v:`, `SQRT(:v:)` or
  `COALESCE(int_col, :v:)`, the result is `numeric`, which the driver returns
  as a `string`.
- `ROUND(:v:, 2)` works. Postgres has no `round` for `float8` with digits.
- Written to an integer column, a value exactly halfway between two integers
  rounds half away from zero, where a `float8` rounds half to even.
- Written to a `text` column, it is stored as plain digits:
  `1234567890123456800000`, not `1.2345678901234568e+21`.

The Neon engine does not use this encoding. Neon binds each parameter as text
that Postgres types from where it is used, so a `numeric` column there already
received every digit.

### Time zone

Postgres converts a `Date` written to a `date` or `timestamp` column, and
evaluates `date_trunc`, `EXTRACT` and casts, in the session's `TimeZone`. In
any zone but UTC those store and filter the wrong day and clock time;
`timestamptz` is correct in every zone. The driver therefore sends
`TimeZone=UTC` in the startup message, so the session runs in UTC whatever
zone the database or the role is set to, and `RESET` returns to UTC. The
driver does not check the zone the server reports: a pooler that does not pass
the parameter on leaves the session in the zone the server gives it. Set the
zone on the server for that case. A role's own `timezone` setting overrides
its database's, so use `ALTER ROLE` when the role has one, otherwise the
database:

```sql
ALTER DATABASE app SET timezone TO 'UTC';
```

`allowNonUtcTimeZone: true` sends no `TimeZone`, so the session keeps the zone
the server gives it. Set it when the application wants the session zone's days
and clock times, or behind a pooler that rejects the startup parameter.

## Performance

Comparable to `node-pg` on single queries; **1.92× faster** than
`node-pg` on a 16-concurrent-over-pool-of-8 workload thanks to the
inline pool. See [PERFORMANCE.md](PERFORMANCE.md) for head-to-head
numbers.

## Errors

Postgres SQLSTATE codes are mapped to standard `EngineError.code` values.
See [Drivers.md → Standardized SQL error codes](../../README.md#standardized-error-codes).

A connection that died is `CONNECTION_LOST` on every runtime, with
`context.sqlState` when the server said why. Whether the failed statement ran
is under [`CONNECTION_LOST`](../../docs/Drivers-Errors.md#connection_lost).

## Soak testing

```bash
# 30-minute soak with 6 concurrent workers:
deno run --allow-all packages/drivers/engines/postgres/soak.ts
SOAK_DURATION_S=120 deno run --allow-all packages/drivers/engines/postgres/soak.ts
```

[← Back to Drivers](../../README.md)
