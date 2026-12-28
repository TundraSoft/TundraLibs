# SQLite Engine

SQLite driver — runtime-branched wrapper. SQLite is embedded (no wire
protocol), so each runtime ships its own bindings:

| Runtime  | Backend                             | Notes                               |
| -------- | ----------------------------------- | ----------------------------------- |
| Deno     | `jsr:@db/sqlite` (FFI to libsqlite) | Auto-installed                      |
| Deno     | `node:sqlite` (built-in)            | When drivers is installed from npm  |
| Bun      | `bun:sqlite` (built-in)             | Zero dependency                     |
| Node 22+ | `node:sqlite` (built-in)            | Preferred                           |
| Node     | `npm:better-sqlite3`                | Fallback when `node:sqlite` missing |

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Capabilities

- File-backed and in-memory (`:memory:`) databases
- Native `:name:` parameters (rewritten to `:name`, which SQLite itself
  binds on Deno, Bun and Node, so `strftime('%H:%M', …)` or
  `WHERE code = 'AB:CD'` behave identically across the three)
- Per-runtime native bindings auto-selected
- Transactions (commit / rollback / auto-rollback / timeout)

The driver pins the pool to a single shared handle: any `pool.min` /
`pool.max` you pass is **clamped to `1`** — it cannot be overridden.
Concurrent `execute` calls serialize on that one handle automatically, and
`Capabilities.pooledConnections` is `false`.

> **The single handle is a hard invariant, not just a default.** `pool.min` /
> `pool.max` are forced back to `1` in the constructor — before the options
> merge that otherwise lets caller values win — so `pool: { min: 2, max: 5 }`
> still yields exactly one connection. This protects correctness: SQLite
> serializes writers poorly, and in `':memory:'` mode each extra handle would
> be a **separate, empty** database — a table created on one connection would
> simply be missing on another, surfacing as `TABLE_NOT_FOUND`. Other pool
> knobs (`idleTimeoutSeconds`, `acquireTimeoutSeconds`) are still honored.

## Quick Start

```typescript
import { SQLiteEngine } from '@tundralibs/drivers/sqlite';

const db = new SQLiteEngine('app', { path: './data' });
// → ./data/app/main.db (directory mode)

await db.execute({
  sql: 'CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT)',
});
await db.execute({
  sql: 'INSERT INTO users (name) VALUES (:name:)',
  params: { name: 'Alice' },
});

await db.disconnect();
```

## Configuration

Extends [`SQLEngineOptions`](../../docs/Drivers-SQLEngine.md#configuration).

| Option          | Type      | Default | Notes                                                                                                     |
| --------------- | --------- | ------- | --------------------------------------------------------------------------------------------------------- |
| `path`          | `string`  | —       | Required. Directory path (or `:memory:`).                                                                 |
| `readonly`      | `boolean` | `false` | Open in read-only mode.                                                                                   |
| `create`        | `boolean` | `true`  | Create file if missing (ignored for `:memory:`).                                                          |
| `busyTimeoutMs` | `number`  | `0`     | Wait this long for another process's lock (`PRAGMA busy_timeout`). Blocking — no help within one process. |

A write or commit that meets another connection's lock fails with `database is
locked`. Its transaction is rolled back, so run it again from the start.

## Storage layout

`path` selects one of two modes:

- **Memory mode** (`path: ':memory:'`) — a single in-process database.
- **Directory mode** (`path: '<dir>'`) — `path` is treated as a parent
  directory. The engine creates `<dir>/<name-lowercased>/` and stores
  `main.db` there, so multiple named engines can share one parent
  directory without colliding on filenames.

SQLite has no schema object in either mode: `CREATE_SCHEMA` /
`DROP_SCHEMA` do nothing (the engine runs `SELECT 1`), and a drop removes
no table: drop the tables. An OQL `schema` on any other query (CREATE_TABLE,
SELECT, CREATE_INDEX, …) is folded into the physical identifier
as a `<schema>_<name>` prefix by the translator, so every "schema" lives
in the same `main.db` — including foreign keys that cross a `schema`
boundary, which are enforced like any other.

## API

`SQLiteEngine` extends [`SQLEngine`](../../docs/Drivers-SQLEngine.md) and
inherits its full OQL surface (`execute`, transactions, schema
lifecycle, etc.).

## Value encoding

SQLite values are normalized via `_encodeValue`:

| JS                                  | SQLite binding           |
| ----------------------------------- | ------------------------ |
| `undefined`                         | `null`                   |
| `Date`                              | ISO string               |
| `boolean`                           | `0` or `1`               |
| `-0`                                | `0`                      |
| `Uint8Array`                        | BLOB (raw)               |
| object (non-buffer)                 | JSON string              |
| `string`                            | as-is                    |
| `number`, whole, within ±(2^53 − 1) | INTEGER on every runtime |
| `number`, whole, outside int64      | REAL on every runtime    |
| `number`, fractional                | REAL                     |

Text that contains U+0000 is stored whole, but on Deno it reads back cut at
the first U+0000, through `jsr:@db/sqlite` and Deno's `node:sqlite` alike.
`bun:sqlite` and Node's `node:sqlite` read it whole.

## In-memory caveat

`:memory:` databases are per-handle. Each `:memory:` handle is its own
private in-process database, so two `SQLiteEngine` instances with
`path: ':memory:'` are completely independent — they don't share data.
The single-handle pin keeps one shared handle _within_ a single instance
(which is exactly why `pool.max` is clamped to `1` — a second handle in
`:memory:` mode would silently read from an empty database); it is not
what isolates separate instances.

## Errors

SQLite error codes (`SQLITE_*`) and message text are mapped to standard
`EngineError.code` values. The driver also extracts table / column /
constraint names from SQLite's predictable error messages so the error
meta is fully populated.

## Soak testing

```bash
deno run --allow-all packages/drivers/engines/sqlite/soak.ts
```

[← Back to Drivers](../../README.md)
