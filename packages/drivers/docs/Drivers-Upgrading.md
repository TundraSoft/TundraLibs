# Upgrade notes

Changes that alter what an existing app stores, reads or gets as an
error when it moves to a newer drivers. A change that only adds an API is
not listed; the changelog has those.

## Table of Contents

- [1.14.0](#1140)
  - [The MongoDB engine uses version 8 of the `mongodb` package](#the-mongodb-engine-uses-version-8-of-the-mongodb-package)
- [1.12.0](#1120)
  - [A MongoDB TLS failure fails the connect at once](#a-mongodb-tls-failure-fails-the-connect-at-once)
  - [The maria engine writes MySQL's SQL to a MySQL server](#the-maria-engine-writes-mysqls-sql-to-a-mysql-server)
  - [A Postgres `SELECT … INTO` counts as a write in a nested block](#a-postgres-select--into-counts-as-a-write-in-a-nested-block)
- [1.11.0](#1110)
  - [A Postgres number of more than 15 significant digits is sent as `numeric`](#a-postgres-number-of-more-than-15-significant-digits-is-sent-as-numeric)
  - [MongoDB honours `ssl` and `pool`](#mongodb-honours-ssl-and-pool)
  - [A nested transaction that catches a failure rejects](#a-nested-transaction-that-catches-a-failure-rejects)
  - [A dead connection is `CONNECTION_LOST`](#a-dead-connection-is-connection_lost)
  - [MariaDB writes a `Uint8Array` as its bytes](#mariadb-writes-a-uint8array-as-its-bytes)
  - [SQLite on Deno stores a whole number beyond int64 as `REAL`](#sqlite-on-deno-stores-a-whole-number-beyond-int64-as-real)
- [1.9.0](#190)
  - [A Postgres session runs in UTC](#a-postgres-session-runs-in-utc)
  - [Neon types a `Date` parameter as `timestamptz`](#neon-types-a-date-parameter-as-timestamptz)
  - [MariaDB sessions and `Date` values are UTC](#mariadb-sessions-and-date-values-are-utc)
  - [A `:name:` in quoted text or a comment is text](#a-name-in-quoted-text-or-a-comment-is-text)
  - [A colon after a colon never opens a placeholder](#a-colon-after-a-colon-never-opens-a-placeholder)
  - [Error codes and messages](#error-codes-and-messages)
  - [SQLite binds `-0` as `0` and whole numbers as integers](#sqlite-binds--0-as-0-and-whole-numbers-as-integers)

## 1.14.0

### The MongoDB engine uses version 8 of the `mongodb` package

- An `ObjectId`, `Long`, `Binary` or other BSON object made by `mongodb` 7
  or `bson` 7 is refused with a `BSONVersionError`. An app that installs
  either package itself moves it to version 8 with this upgrade.
- A document that holds a JavaScript `Symbol` is refused. The field was
  left out before.
- On Node.js the engine needs 22.24 or later; npm prints an `EBADENGINE`
  warning on an older one. The other engines still run on any Node.js 22.

Code that uses `client()`, `db()` or `collection()` calls the package
directly: read its
[8.0.0 release notes](https://github.com/mongodb/node-mongodb-native/releases/tag/v8.0.0).

## 1.12.0

### A MongoDB TLS failure fails the connect at once

With `ssl` set and `ssl.enforce` not `false`, a connect whose servers all
fail at the TLS layer (a server without TLS, a refused certificate)
rejected when server selection gave up, 30 s by default. It now rejects as
soon as the driver reports the failure, within milliseconds, with the same
`OPERATION_FAILED` code and reason.

### The maria engine writes MySQL's SQL to a MySQL server

On MySQL, `insert()` and `upsert()` failed with a syntax error at
`RETURNING`, `createTable()` and `alterTable()` at a `UUID` column, and
`createIndex()` with `ifNotExists` at `IF NOT EXISTS`. They now run, with
MySQL's spelling ([MySQL](../engines/maria/Drivers-Maria.md#mysql)). An
`insert()` or `upsert()` takes two to five statements in one transaction,
and one more for every 500 rows past the first 500, which a `query` listener
counts. A failed CHECK on MySQL was
`QUERY_EXECUTION_FAILED` and is now `CHECK_VIOLATION`, with the
constraint's name. MariaDB is unchanged.

### A Postgres `SELECT … INTO` counts as a write in a nested block

A nested `tx.transaction()` block that caught a statement failure after a
`SELECT … INTO` resolved, although the failure's rollback had dropped the table
the `SELECT … INTO` created. Such a block is now rolled back whole and rejects
with `SAVEPOINT_ROLLED_BACK`, as after any other write. An `INTO` in quoted
text or a comment does not count. MariaDB is unchanged: its `SELECT … INTO`
sets a user variable or writes a file, which the rollback keeps.

## 1.11.0

### A Postgres number of more than 15 significant digits is sent as `numeric`

The Postgres engine sent every non-integer `number` as `float8`, which
Postgres converts to `numeric` with 15 digits: `1234567890.123456` was
stored in a `numeric(20,6)` column as `1234567890.123460`, and a filter,
update or upsert by the written value missed the row. A number whose
shortest text has more than 15 significant digits is now sent as
`numeric` text, so the column keeps every digit. Rows written before keep
the rounded value.

Numbers of 15 significant digits or fewer, integers in the `int8` range,
`bigint` values, and a number halfway between two `real` values are sent
as before. A `float8` or `real` column stores the same value as before.

Only for a number of more than 15 significant digits:

- In an expression such as `SELECT :v:`, `2 + :v:`, `SQRT(:v:)` or
  `COALESCE(int_col, :v:)`, the result is `numeric`, so the driver returns
  a `string` where it returned a `number`.
- `ROUND(:v:, 2)` works. It failed, because Postgres has no `round` for
  `float8` with digits.
- Written to an integer column, a value exactly halfway between two
  integers rounds half away from zero, not half to even:
  `123456789012344.5` stores `123456789012345`, not `123456789012344`.
- Written to a `text` column, it is stored as plain digits,
  `1234567890123456800000`, not `1.2345678901234568e+21`.

The Neon engine is unchanged: Neon binds each parameter as text that
Postgres types from where it is used, so a `numeric` column already
received every digit. See
[Postgres → Numbers as parameters](../engines/postgres/Drivers-Postgres.md#numbers-as-parameters).

### MongoDB honours `ssl` and `pool`

drivers 1.10.0 accepted `ssl` and `pool` on the MongoDB engine and ignored
both. They now reach the driver:

| Setting                                                 | drivers 1.10.0                  | Now                                                                         |
| ------------------------------------------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| `ssl: true` or an `ssl` object, server without TLS      | connects in plaintext           | the connect fails when server selection gives up, 30 s by default           |
| the same with `ssl.enforce: false`                      | connects in plaintext           | connects in plaintext and emits a `notice`                                  |
| `ssl` next to a `uri` that says `tls=false`/`ssl=false` | connects in plaintext           | `INVALID_CONFIG_VALUE` at construction                                      |
| `pool.max`                                              | the driver's `maxPoolSize`, 100 | caps the driver's pool                                                      |
| `pool.min`                                              | none kept open                  | `minPoolSize`: that many connections kept open                              |
| `pool.idleTimeoutSeconds`                               | no idle limit                   | `maxIdleTimeMS`: a connection idle that long is closed                      |
| `pool.acquireTimeoutSeconds`                            | no wait limit                   | `waitQueueTimeoutMS`: an operation that waits longer for a connection fails |

The same keys in `driverOptions` still win. See
[MongoDB → Pool](../engines/mongo/Drivers-Mongo.md#pool) and
[MongoDB → TLS](../engines/mongo/Drivers-Mongo.md#tls).

### A nested transaction that catches a failure rejects

A failed statement inside a nested `tx.transaction()` block rolls back to
the block's savepoint, taking the block's earlier statements with it. In
drivers 1.10.0 a block that caught that error and carried on resolved, and
the outer transaction committed without those statements.

Such a block is now rolled back whole, and its `tx.transaction()` rejects
with `SAVEPOINT_ROLLED_BACK`, the statement's error as `cause`. The outer
transaction stays usable. A block still resolves after a caught failure when
no statement ran before the failure, or only `SELECT` statements did. See
[SQLEngine → Nested transactions](Drivers-SQLEngine.md#nested-transactions--savepoints).

### A dead connection is `CONNECTION_LOST`

| Failure                                                                                                                 | drivers 1.10.0                          | Now                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------- |
| Postgres and Neon: SQLSTATE `57P04` database dropped, `57P05` idle session timeout, `25P03` idle in transaction timeout | `QUERY_EXECUTION_FAILED`                | `CONNECTION_LOST`, `sqlState` kept                                   |
| Postgres on Bun and Node: a statement written to a connection the server closed (`EPIPE`)                               | `QUERY_EXECUTION_FAILED`, no `sqlState` | the server's error by its SQLSTATE, as above, else `CONNECTION_LOST` |
| Postgres: a socket read that fails after the handshake, such as a reset                                                 | `QUERY_EXECUTION_FAILED`                | `CONNECTION_LOST`                                                    |
| MariaDB: `EPIPE`, `ER_SOCKET_UNEXPECTED_CLOSE`, `ER_CMD_CONNECTION_CLOSED`                                              | `QUERY_EXECUTION_FAILED`                | `CONNECTION_LOST`                                                    |
| Redis: a failed socket write or read                                                                                    | `OPERATION_FAILED`                      | `CONNECTION_LOST`                                                    |
| Memcached: a failed socket write or read                                                                                | the transport's own `Error`             | `CONNECTION_LOST`                                                    |
| Memcached: `get`, `gets` or `getMany` whose connection ended mid-reply                                                  | `OPERATION_FAILED`                      | `CONNECTION_LOST`                                                    |
| MariaDB: a transaction timeout that fires while a statement runs                                                        | the statement never settled             | `QUERY_TIMEOUT`                                                      |

A failure while connecting is still `CONNECTION_FAILED`. Whether the failed
statement ran is under
[`CONNECTION_LOST`](Drivers-Errors.md#connection_lost).

### MariaDB writes a `Uint8Array` as its bytes

drivers 1.10.0 sent a `Uint8Array` parameter that was not a Node `Buffer`
as its JSON text, `{"0":1,"1":2,…}`. It is now sent as its bytes, alone or
inside a list parameter. Rows written before keep the text;
[MariaDB → Type round-trips](../engines/maria/Drivers-Maria.md#type-round-trips)
has a query that finds them and one that repairs them.

### SQLite on Deno stores a whole number beyond int64 as `REAL`

On Deno, drivers 1.10.0 wrapped a whole `number` beyond the int64 range,
in a column and in a filter value alike: `1e19` stored as
`-8446744073709551616`, and `1e100` as `0`. It is now stored as that number,
a `REAL`, as on Bun and Node. Rows written before keep the wrapped value.
Whole numbers inside the int64 range and `bigint` values bind as before.

## 1.9.0

Each entry compares drivers 1.8.0 with the current release. Where the app
host and the database both run on UTC, the Postgres and MariaDB zone
changes alter no stored value.

### A Postgres session runs in UTC

The driver now sends `TimeZone=UTC` in its startup message. A database or
role set to another zone connects and runs in UTC, and `RESET ALL` and
`DISCARD ALL` return to UTC. drivers 1.8.0 ran the session in that zone,
so a `Date` written to a `date` or `timestamp` column stored that zone's
day and clock time.

Rows 1.8.0 wrote that way keep the old zone's clock, and filters now
compare them in UTC. Convert each `timestamp` column once:

```sql
UPDATE events
SET starts_at = (starts_at AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC';
```

A `date` column holds the old zone's day, with no time to convert from.

A pooler that rejects a `TimeZone` startup parameter fails the
connection. `allowNonUtcTimeZone: true` sends no `TimeZone`, as 1.8.0
did. [Postgres → Time zone](../engines/postgres/Drivers-Postgres.md#time-zone)
has the fixes.

### Neon types a `Date` parameter as `timestamptz`

drivers 1.8.0 sent a `Date` as untyped text. Its placeholder is now
typed `timestamptz`, as on the socket engine, so `date_trunc('day', :at:)`
runs. Against a `date` column, `d = :at:` matches only a `Date` at UTC
midnight, and against a `text` column, `t = :at:` fails with
`operator does not exist`. Pass an ISO string where the text comparison
was meant.

### MariaDB sessions and `Date` values are UTC

| What                                         | drivers 1.8.0                           | Now                              |
| -------------------------------------------- | --------------------------------------- | -------------------------------- |
| the session `time_zone`                      | the server's, `SYSTEM`                  | `+00:00`, so `NOW()` is UTC      |
| a `Date` parameter, also inside an array     | the app host's local clock              | its UTC clock                    |
| `DATE`, `DATETIME` and `TIMESTAMP` on a read | in the app host's zone                  | in UTC                           |
| an Invalid Date parameter                    | sent as `'NaN-NaN-NaN NaN:NaN:NaN.NaN'` | `EngineError` `OPERATION_FAILED` |

A row 1.8.0 wrote from a host outside UTC holds that host's clock, and
reads back shifted by its offset. Convert it once, from the old host's
zone to UTC. See
[MariaDB → Type round-trips](../engines/maria/Drivers-Maria.md#type-round-trips).

### A `:name:` in quoted text or a comment is text

Every SQL engine now skips quoted text and comments when it looks for
placeholders, by the dialect's own quoting rules, listed under
[Named parameters](Drivers-SQLEngine.md#named-parameters).

| Statement, with `{ a: 1 }`                 | drivers 1.8.0                                    | Now                                                   |
| ------------------------------------------ | ------------------------------------------------ | ----------------------------------------------------- |
| `SELECT ':a:'`                             | `'$1'` on Postgres, `':a'` on MariaDB and SQLite | `':a:'`                                               |
| `SELECT ':zz:'`                            | `MISSING_PARAMETERS` for `zz`                    | `':zz:'`                                              |
| `SELECT :a: -- :b:`                        | `MISSING_PARAMETERS` for `b`                     | `1`                                                   |
| `SELECT :a: /* x /* y */ :b: */`, Postgres | `MISSING_PARAMETERS` for `b`                     | `1`, the nested comment ends where the server ends it |

### A colon after a colon never opens a placeholder

`SELECT now()::date::text` and `SELECT :a:::int::text` run. drivers 1.8.0
threw `MISSING_PARAMETERS` for `date` and `int`. Two placeholders joined
by a lone colon now read as a cast: the Postgres slice `arr[:lo:::hi:]`
fails with `type "hi" does not exist`, so write `arr[:lo:: :hi:]`, which
both versions accept. `:a::b:` with only `a` supplied fails at the server
with a syntax error, where 1.8.0 threw `MISSING_PARAMETERS` for `b`.

### Error codes and messages

| Error                                                                                | drivers 1.8.0            | Now                                  |
| ------------------------------------------------------------------------------------ | ------------------------ | ------------------------------------ |
| a CHECK failure on MariaDB                                                           | `QUERY_EXECUTION_FAILED` | `CHECK_VIOLATION`                    |
| access denied to a database on MariaDB, errno 1044, as on `CREATE DATABASE` or `USE` | `INVALID_AUTH`           | `PERMISSION_DENIED`                  |
| an insert naming a column the table lacks, on SQLite, Turso and D1                   | `QUERY_EXECUTION_FAILED` | `COLUMN_NOT_FOUND`                   |
| a Postgres server error during startup or login that has no code of its own          | `QUERY_EXECUTION_FAILED` | `CONNECTION_FAILED`                  |
| a MariaDB login with a wrong password, or to an unknown database                     | `CONNECTION_FAILED`      | `INVALID_AUTH`, `DATABASE_NOT_FOUND` |

Messages that ended in a raw placeholder such as `${constraint}` now end
with the name the server reported, which also lands on `context`:

| Error                                                       | Now ends with, for example                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------- |
| `DUPLICATE_KEY` on MariaDB and MongoDB                      | the key or index, `orders_ref_u`                              |
| `COLUMN_NOT_FOUND` on Postgres, Neon and MariaDB            | the column, `nope`                                            |
| `FOREIGN_KEY_VIOLATION` and `NOT_NULL_VIOLATION` on MariaDB | the key or column                                             |
| `TABLE_NOT_FOUND` on Postgres and MariaDB                   | the table, `users`, on MariaDB with its database, `app.users` |

A SQLite foreign-key failure names no key, so its message ends at the
instance id.

A `CONNECTION_FAILED` message now ends with the reason when the engine
reports one, which Postgres, MariaDB and MongoDB do:
`Failed to connect to POSTGRES::app: connect ECONNREFUSED 127.0.0.1:5432`.
Behind PgBouncer, `statementTimeoutMs` still fails the login, now as
`CONNECTION_FAILED` with a message that names `statement_timeout` and says how
to allow it. See
[Postgres → Behind PgBouncer](../engines/postgres/Drivers-Postgres.md#behind-pgbouncer--pgcat--rds-proxy).

### SQLite binds `-0` as `0` and whole numbers as integers

A bound `-0` reads back as `0` on every runtime. drivers 1.8.0 failed
on Deno with `Invalid FFI i32 type, expected integer`, and read back `-0`
on Bun and Node.

On Node a whole number or a boolean was bound as `REAL`, so `:v: / 2`
with `v` 5 was `2.5` and a column with no type stored a `REAL`. It is
now `INTEGER`, as on Deno and Bun, so the same query returns `2`.

---

[← Back to Drivers](../README.md)
