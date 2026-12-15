# MariaDB / MySQL Engine

MariaDB / MySQL driver wrapping `npm:mariadb`. The driver uses
per-connection mode (`createConnection`) and lets `BaseEngine`'s pool
own the lifecycle — no double-pooling.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Capabilities

- Connects to MariaDB 10.5+ and MySQL 8.0+ ([MySQL](#mysql))
- Native named parameters (`:name:` rewritten to `:name`)
- `BIGINT` returned as `bigint` (`supportBigInt: true`)
- `DECIMAL` returned as `number` (`decimalAsNumber: true`)
- TLS / SSL support (passes through `ssl` config)
- Transactions (commit / rollback / auto-rollback / timeout)

## Quick Start

```typescript
import { MariaEngine } from '@tundralibs/drivers/maria';

const engine = new MariaEngine('app', {
  host: 'localhost',
  port: 3306,
  database: 'app',
  username: 'root',
  password: '...',
});

const r = await engine.execute({
  sql: 'SELECT id, name FROM users WHERE id = :id:',
  params: { id: 1 },
});

await engine.disconnect();
```

## Configuration

Extends [`SQLEngineOptions`](../../docs/Drivers-SQLEngine.md#configuration).

| Option                    | Type      | Default | Notes                                                                                                                                                                                             |
| ------------------------- | --------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`                    | `string`  | —       | Required.                                                                                                                                                                                         |
| `port`                    | `number`  | `3306`  |                                                                                                                                                                                                   |
| `database`                | `string`  | —       | Required.                                                                                                                                                                                         |
| `username`                | `string`  | —       | Required.                                                                                                                                                                                         |
| `password`                | `string`  | —       | Optional.                                                                                                                                                                                         |
| `ssl`                     | various   | —       | See [SSL/TLS](../../docs/Drivers-BaseEngine.md#configuration).                                                                                                                                    |
| `connectTimeoutMs`        | `number`  | `10000` | Passed to the connector as `connectTimeout`, which bounds the dial, TLS, handshake, login and session setup together. Past it the attempt fails with `CONNECTION_FAILED`. `0` waits indefinitely. |
| `applicationName`         | `string`  | `Name`  | Sent as the `program_name` connect attribute (`performance_schema.session_connect_attrs`).                                                                                                        |
| `allowPublicKeyRetrieval` | `boolean` | `false` | Lets the connector fetch a MySQL server's RSA key to send the password on a connection without TLS ([MySQL](#mysql)).                                                                             |

## MySQL

The engine reads which server it reached from the first connection's
handshake. On MySQL, which lacks a few statements MariaDB has, the OQL
methods write MySQL's spelling:

- `insert()` and `upsert()` return the written rows without `RETURNING`: the
  write and a `SELECT … FOR SHARE` of each row by a unique key run in one
  transaction, the caller's when a `transactionId` is given. The server
  compares the key with the column's collation, and the read sees rows other
  sessions committed since the transaction began. An `AUTO_INCREMENT` key the
  row leaves out, or sets to 0, comes from `LAST_INSERT_ID()`; a key given as
  an expression, such as `UUID()`, is computed by a `SELECT` before the
  write. An INSERT row with nothing to find it by, in a table with no unique
  key or with NULL in each, makes `data` `[]`. A row that sets no unique key
  and leaves one to the server some other way is refused with
  `UNSUPPORTED_OPERATION` before anything is written.
- `ON DUPLICATE KEY UPDATE` updates the row that any unique key hits, not
  only the conflict keys, so `upsert()` reads a row back by every unique key
  it sets. It refuses with `UNSUPPORTED_OPERATION`, before anything is
  written, a row that leaves part of a unique key to a column default, a
  generated column or an index expression, and fails with
  `QUERY_EXECUTION_FAILED` when a row's keys find two stored rows, since
  MySQL does not say which one it updated. MariaDB's `RETURNING` returns the
  row it updated.
- A trigger that changes a key on INSERT makes the read-back return the row
  stored at the key sent, if there is one, and fail with
  `QUERY_EXECUTION_FAILED` if not.
- A failed read-back rolls the write back, unless it runs in the caller's
  transaction.
- `createTable()` and `alterTable()` write a `UUID` column as `CHAR(36)`.
- `createIndex()` with `ifNotExists` looks the index up in
  `information_schema.STATISTICS` and sends nothing when it exists.

MySQL 8's default `caching_sha2_password` login sends the password over TLS
(`ssl`), or encrypted with the server's RSA key when
`allowPublicKeyRetrieval` is `true`. The key arrives unauthenticated, so
prefer TLS on a network you do not trust. With neither, a connect fails with
`CONNECTION_FAILED` until the account has logged in once since the server
started, over TLS or with `allowPublicKeyRetrieval`.

Values are the server's own: on MySQL an integer literal such as `SELECT 1`
is a `BIGINT` and reads as a `bigint`, and the default `sql_mode` turns
`CAST('0000-00-00' AS DATE)` into `NULL`.

## Type round-trips

| MariaDB type                   | JS                    |
| ------------------------------ | --------------------- |
| `INT` / `SMALLINT` / `TINYINT` | `number`              |
| `BIGINT`                       | `bigint`              |
| `DECIMAL` / `NUMERIC`          | `number`              |
| `FLOAT` / `DOUBLE`             | `number`              |
| `BIT(1)`                       | `boolean`             |
| `VARCHAR` / `TEXT`             | `string`              |
| `BLOB` / `BINARY`              | `Buffer` (Node-style) |
| `JSON`                         | parsed object         |
| `DATE`                         | `Date` (UTC midnight) |
| `DATETIME` / `TIMESTAMP`       | `Date`                |

Dates are written and read in UTC whatever the host's time zone: each
connection sets its session `time_zone` to `+00:00`, a `Date` parameter is
sent as its UTC clock, and a `DATETIME` is read as a UTC clock. The session
zone also applies to SQL you write: `NOW()`, `CURDATE()` and
`CURRENT_TIMESTAMP`, column defaults included, give the UTC clock whatever the
server's `time_zone`.

Existing rows are not converted. Earlier versions of this driver left the
session in the server's zone and sent a `Date` as the host's clock. Where
either was not UTC, a `DATETIME` they wrote holds that clock and is now read
as UTC, and a `TIMESTAMP` reads as the instant stored, which can differ from
what those versions returned.

A `Uint8Array` parameter is sent as its bytes. Up to drivers 1.10.0 one that
was not a Node `Buffer` was sent as its JSON text, `{"0":1,"1":2,…}`: a narrow
`BINARY` / `VARBINARY` column refused it with `QUERY_EXECUTION_FAILED`
(`ER_DATA_TOO_LONG`), and a `BLOB` or a wide column stored the text. Such rows
are not converted. This finds them in column `data` of table `files`:

```sql
SELECT id FROM files
WHERE CONVERT(TRIM(TRAILING 0x00 FROM data) USING latin1)
  REGEXP '^[{]"0":[0-9]{1,3}(,"[0-9]+":[0-9]{1,3})*[}]$';
```

and this writes each one back as its bytes (MariaDB 10.6 or later, or MySQL
8.0, for `JSON_TABLE`). `GROUP_CONCAT` writes two characters per byte and no
more than `group_concat_max_len`, 1 MiB by default on MariaDB and 1024 bytes
on MySQL, so raise it for the session first if a value can exceed half of
that:

```sql
UPDATE files SET data = (
  SELECT UNHEX(GROUP_CONCAT(LPAD(HEX(j.b), 2, '0') ORDER BY j.i SEPARATOR ''))
  FROM JSON_TABLE(
    CONVERT(TRIM(TRAILING 0x00 FROM data) USING utf8mb4), '$.*'
    COLUMNS (i FOR ORDINALITY, b INT PATH '$')
  ) AS j
)
WHERE CONVERT(TRIM(TRAILING 0x00 FROM data) USING latin1)
  REGEXP '^[{]"0":[0-9]{1,3}(,"[0-9]+":[0-9]{1,3})*[}]$';
```

Both queries match the pattern against the stored bytes read as `latin1`,
which has a character for every byte. MySQL refuses to match the bytes
themselves against a text pattern (`ERROR 3995`). Converting them to `utf8mb4`
in the `WHERE` clause fails the `UPDATE` with `ERROR 1300` under strict mode,
the default, once any row holds bytes that are not valid UTF-8, such as an
image. `TRIM` drops the zero bytes a `BINARY(n)` column pads the text with.
The `CONVERT` inside `JSON_TABLE` sees only the matched rows, which are ASCII.

An empty `Uint8Array` was stored as `{}`, the same two bytes as `0x7B7D`, so
neither query touches it: check such values by hand.

## Errors

MariaDB error codes (`ER_*`) are mapped to standard `EngineError.code`
values. Both the driver-native `code` (e.g. `ER_DUP_ENTRY`) and the
MariaDB `errno` and `sqlState` are preserved in the error meta for
debugging. MySQL's failed CHECK, errno `3819`, is `CHECK_VIOLATION`.

A connection that died is `CONNECTION_LOST`: a `KILL`, `wait_timeout`, a
shutdown, or a socket that closed or failed. Whether the failed statement ran
is under [`CONNECTION_LOST`](../../docs/Drivers-Errors.md#connection_lost).

A value the server returns that the connector cannot decode fails the
statement with `QUERY_EXECUTION_FAILED`, the decoder's error as `cause`. For
example, MariaDB's `JSON_OBJECT` writes a `BIT` value as its raw bits, which
is not JSON. The statement ran on the server, and its connection stays in the
pool. Up to drivers 1.10.0 such a value threw an uncaught exception from the
socket handler, and the statement never settled.

## Soak testing

```bash
deno run --allow-all packages/drivers/engines/maria/soak.ts
```

[← Back to Drivers](../../README.md)
