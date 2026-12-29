# Using NORM and OQL Together

`@tundralibs/norm` is built directly on `@tundralibs/oql` — every repo method
(`find`, `findAndLock`, `insert`, `update`, `upsert`, `delete`) compiles down
to OQL IR and translates it for PostgreSQL, MariaDB/MySQL, SQLite, MongoDB,
Neon, Turso, and D1.

This guide explains **when to stay on NORM's typed repos, when to drop down to
OQL IR (`db.query()`), how row locking behaves across dialects, and how to
keep edge/Workers builds portable**.

---

## 1. Choosing the right layer

| Layer                                                                           | When to use it                                                                                                                | What you keep                                                                                                                        |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **NORM repos (`db.repo('...').find / findAndLock / insert / update / delete`)** | Default for 95% of application queries                                                                                        | Full TS types, Guardian validation, multi-tenant `db.scope()`, at-rest encryption/hashing, masks, read caching, audit/temporal hooks |
| **OQL IR via `db.query(ir, { entity })`**                                       | Cross-dialect queries NORM's repo API doesn't expose directly (custom expressions, non-key parent locks, specialized updates) | Cross-dialect translation (including MongoDB), plus decryption and `afterRead` hooks when `{ entity }` is passed                     |
| **Raw SQL via `db.raw(sql, params)`**                                           | Dialect-specific SQL with no OQL equivalent (CTEs, window functions, `EXPLAIN`)                                               | Parameter binding only — skips scoping, validation, encryption, and emits a `warning` event; unavailable on MongoDB                  |

---

## 2. Schema workflow: `norm design` + `norm generate`

Keep your schema portable across dialects by separating schema definition from
connection config (`configs/Norm.yaml`):

```bash
deno run -A jsr:@tundralibs/norm/cli design ./norm.design.json
deno run -A jsr:@tundralibs/norm/cli generate ./norm.design.json --out ./models
```

`norm design` opens a local browser UI (`127.0.0.1`, per-launch token) that
validates every edit against NORM's real `Column`/`Entity`/`Schema` builders,
and `norm generate` writes typed model files from the JSON design file. See
[Design files](./NORM-Design.md) for the full schema format.

---

## 3. Row locking & concurrency (`findAndLock` vs `FOR NO KEY UPDATE`)

### Standard row locking: `tx.repo(...).findAndLock()`

Use `findAndLock()` inside `db.transaction()` whenever you read a row, decide
based on its state, and write back (payouts, balances, counters, job claims):

```ts
import { Column, Entity, Norm, Schema } from '@tundralibs/norm';

const Accounts = Entity('accounts', {
  id: Column.ulid(),
  balance: Column.integer(),
}, { pk: ['id'] });

const App = Schema('App', { Accounts });
const norm = new Norm({
  database: {
    dialect: 'postgres',
    host: 'localhost',
    database: 'app',
    username: 'app',
  },
});
const db = norm.use(App);

async function debit(id: string, amount: number): Promise<void> {
  await db.transaction(async (tx) => {
    const { data: [account] } = await tx.repo('Accounts').findAndLock({
      '@id': id,
    });
    if (!account || account.balance < amount) return;
    await tx.repo('Accounts').update(
      { balance: account.balance - amount },
      { '@id': id },
    );
  });
}
```

How `findAndLock()` behaves per dialect:

- **PostgreSQL & MariaDB/MySQL:** Translates via OQL `forUpdate: true` into
  `SELECT ... ORDER BY <pk> ASC FOR UPDATE`. Defaulting to primary-key
  ascending order prevents deadlocks when locking multiple rows.
- **SQLite:** Takes a database-wide `RESERVED` write lock upfront (via a
  0-row `UPDATE`) after validating the `SELECT` query, so a second transaction
  fails or waits up to `busyTimeoutMs` before reading stale state.
- **D1, Neon, Turso, MongoDB:** `capabilities.transactions` is `false` —
  `db.transaction()` and `findAndLock()` throw `NormUnsupportedError`. Check
  `db.capabilities.transactions` before relying on transactions in code that
  targets Cloudflare D1 or HTTP edge dialects.

### PostgreSQL nuance: locking a hot parent row without blocking child inserts

On PostgreSQL, `SELECT ... FOR UPDATE` conflicts with `FOR KEY SHARE` — the
lock PostgreSQL takes on a parent row every time a child row with a foreign
key is inserted (e.g. inserting `Clicks` or `Links` referencing
`Organisations(Code)`).

If you need to serialize concurrent limit checks on a parent row **without**
blocking concurrent child `INSERT`s, an OQL `UPDATE` on a **non-key** column
acquires PostgreSQL's weaker `FOR NO KEY UPDATE` lock (serializing against
other `UPDATE`s while allowing `FOR KEY SHARE` child inserts to proceed):

```ts
import type { NormDb } from '@tundralibs/norm';

async function lockParentNonKey(
  tx: Pick<NormDb<never>, 'query'>,
  code: string,
): Promise<void> {
  await tx.query({
    type: 'UPDATE',
    table: 'organisations',
    columns: ['code', 'updated_at'],
    data: { updated_at: { $$_expression: 'ADD', args: ['@updated_at'] } },
    where: { '@code': code },
  } as never);
}
```

Using `tx.query(...)` instead of `tx.repo(...).update(...)` also avoids
pruning read caches for the untouched parent table.

---

## 4. Cloudflare Workers & cross-runtime portability

On Cloudflare Workers and browser builds, import `@tundralibs/norm/core` plus
only the single engine you deploy against (never register `@tundralibs/norm/engines/sqlite`
in a Worker bundle), and set `keyDerivation: 'HKDF'` for fast WebCrypto key
derivation:

```ts
import '@tundralibs/norm/engines/d1';
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  Schema,
} from '@tundralibs/norm/core';

type D1Binding = NonNullable<
  Extract<DatabaseConfig, { dialect: 'd1' }>['binding']
>;

const Items = Entity('items', {
  id: Column.ulid(),
  title: Column.varchar(200),
}, { pk: ['id'] });

const App = Schema('App', { Items });

export function createWorkerDb(binding: D1Binding, secret: string) {
  const norm = new Norm({
    database: { dialect: 'd1', binding },
    secret,
    keyDerivation: 'HKDF',
  });
  return norm.use(App);
}
```

## Related guides

- [Querying](./NORM-Querying.md)
- [Design files](./NORM-Design.md)
- [Migrations](./NORM-Migrations.md)
- [OQL](../../oql/README.md)
- [Modulator](../../modulator/README.md)
