# Migrations

Schema migrations for norm, derived from your entity definitions with
no hand-written SQL. The `Migrator` snapshots your schema, diffs it
into reviewable per-dialect DDL, and applies it under a lock, with
drift detection, a table-rebuild engine, and drop guards.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Table of Contents

- [The model](#the-model)
- [Importing the Migrator](#importing-the-migrator)
- [The workflow](#the-workflow)
  - [`snapshot()`](#snapshot)
  - [`status()`](#status)
  - [`verify()`](#verify)
  - [`plan()`](#plan)
  - [`apply()`](#apply)
  - [`rollback()`](#rollback)
  - [`history()`](#history)
  - [`renderPlans()`](#renderplans)
- [Migration sources](#migration-sources)
- [Reviewable stored plans](#reviewable-stored-plans)
- [Safety gates](#safety-gates)
- [Renames](#renames)
- [The rebuild engine](#the-rebuild-engine)
- [Foreign key referential actions](#foreign-key-referential-actions)
- [Dialect notes](#dialect-notes)
  - [MariaDB: a foreign key into the default schema](#mariadb-a-foreign-key-into-the-default-schema)
  - [MySQL](#mysql)
  - [SQLite `dbSchema` is a physical name prefix](#sqlite-dbschema-is-a-physical-name-prefix)
- [API reference](#api-reference)
- [Related documentation](#related-documentation)

## The model

Migrations are state-based. You never write a migration. Each version
is a full physical snapshot of your schema, a numbered JSON file
(`0001.json`, `0002.json`, …). The migration is the diff between two
consecutive snapshots, and "down" is the reverse diff.

```
migrations/
├── 0001.json            ← full schema state at v1
├── 0001.sqlite.sql      ← reviewable DDL for SQLite
├── 0001.postgres.sql    ← reviewable DDL for PostgreSQL
├── 0001.maria.sql       ← reviewable DDL for MariaDB/MySQL
├── 0002.json            ← full schema state at v2
├── 0002.sqlite.sql
├── …
└── migrator.lock        ← single-host mutex (gitignore this)
```

A snapshot records only physical facts: table and column names, types,
primary keys, foreign keys, indexes, uniques, and the crypto markers
(`encrypt`, `hash`, `hashed`). Logical concerns (validators, hooks,
defaults, scopes, masks, and terminal `QUERY` entities) never appear,
because they generate no DDL. Encrypted columns snapshot as their
at-rest shape (`TEXT`), since that is what lands in the table.

Filenames are zero-padded sequence numbers, not timestamps. Two
branches that both mint `0003.json` collide on the filename in git,
which is the alarm you want rather than two "latest" migrations
silently coexisting.

### The tracking table and drift hash

Applied migrations are recorded in a reserved table,
`_norm_migrations`, whose own schema is fixed and never itself
migrates. Do not register a model under that name. Each row carries the
version, the snapshot's hash, when it was applied, by whom, and how
long it took.

A second reserved table, `_norm_migration_progress`, appears only on
engines without transactional DDL (MariaDB, MongoDB, and the fetch-only
dialects) and holds the resume checkpoint for a version that failed
halfway. It is emptied as soon as the version is recorded; see
[What happens when a statement fails halfway](#what-happens-when-a-statement-fails-halfway).
A third, `_norm_migration_lock`, appears on engines without a
server-side advisory lock and holds the lock row described in
[The two locks](#the-two-locks). Do not register a model under either
name.

A snapshot lists an entity's columns in the order it declares them, and a
new table is created in that order. The order is not part of the hash, so
changing it alone makes no migration: a table that exists keeps its own
order, and columns added to it go last. Only a
[rebuild](#the-rebuild-engine), when another change
needs one, creates the table again in the declared order.

Every snapshot carries a 64-bit FNV-1a rollup hash (16 hex chars) over
its canonical, key-sorted JSON. `rename` hints are excluded from the
hash, so a hinted snapshot and its steady-state equivalent hash
identically. The file stores it in its `hash` field, and on apply it is
recorded alongside the version. On every later run the hash of the
applied head is recomputed from the file's content and compared with
both: with the file's own `hash` field (a mismatch means the file was
edited) and with the recorded one (a mismatch means the file was
replaced). Either is drift, as is a deleted file, and the Migrator
refuses to proceed rather than diff against a version that no longer
means what the database recorded. The error message names which of the
three it found.

A pending snapshot has no recorded hash yet, so `apply()` checks each
one against its own `hash` field and refuses with `DRIFT` before any
statement runs; `status()` lists such versions in `editedPending`.
Restore the file from version control.

## Importing the Migrator

The Migrator lives on its own subpath and is not re-exported from the
package root. Migrations are an operational concern, kept out of the
request path and out of your app bundle.

```typescript
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '@tundralibs/norm';
import { Migrator } from '@tundralibs/norm/migrations';

const Users = Entity('users', {
  id: Column.integer(),
  email: Column.varchar(255).encrypt().hash(),
  displayName: Column.varchar(120).nullable(),
}, {
  pk: ['id'],
  unique: { email: ['email_hash'] },
});

const norm = new Norm({
  database: { dialect: 'sqlite', path: './data' },
  secret: process.env.SECRET,
});
const db = norm.use(Schema('App', { Users }));

// The Migrator binds to the handle returned by norm.use(...).
const mig = new Migrator(db, { dir: './migrations' });
```

## The workflow

The everyday loop is snapshot, review, apply:

```typescript ignore
await mig.snapshot(); // write 0001.json (.sql is opt-in — see below)
await mig.plan(); // inspect the DDL each pending version would run
await mig.apply(); // execute it + record in _norm_migrations
```

### `snapshot()`

Writes the next versioned snapshot, unless the current schema is
hash-identical to the head snapshot, in which case it is a no-op. It
writes the `000N.json` file only. The reviewable `000N.<dialect>.sql`
plan artifacts are opt-in: construct the Migrator with
`{ renderSql: true }` to have `snapshot()` emit them too, or generate
them on demand with [`renderPlans()`](#renderplans); see
[Reviewable stored plans](#reviewable-stored-plans).

```typescript ignore
const s = await mig.snapshot();
// { version: 1, path: './migrations/0001.json', written: true }

// Nothing changed since the last snapshot → no new files.
const again = await mig.snapshot();
// { version: 1, path: './migrations/0001.json', written: false }
```

`written: false` tells you the schema is unchanged; commit your
definitions and move on.

### `status()`

Compares the filesystem against the database: what is applied, what is
pending, whether the applied head still matches its recorded hash,
which pending snapshots were edited, and which version a failed run
left partway.

```typescript ignore
const st = await mig.status();
// { dbVersion: 1, fsVersion: 3, pending: [2, 3], hashOk: true,
//   editedPending: [] }
```

- `dbVersion`: highest applied version (`0` = fresh database).
- `fsVersion`: highest snapshot on disk (`0` = none yet).
- `pending`: versions on disk but not yet applied, ascending.
- `hashOk`: `false` signals drift. The applied head snapshot's content,
  hashed again on every call, no longer matches the file's own `hash`
  field or the hash recorded when it was applied (edited, replaced or
  deleted).
- `editedPending`: pending versions whose content, hashed again on every
  call, no longer matches the file's own `hash` field, ascending.
  `apply()` refuses while it is not empty.
- `halfApplied`: present only when a failed `apply()` or `rollback()`
  left a version partway, on an engine whose DDL does not roll back
  (see [What happens when a statement fails halfway](#what-happens-when-a-statement-fails-halfway)).
  Each entry has the `version`, the statements that ran (`completed`)
  and, while the snapshots still produce that plan, the plan's `total`
  and the `direction` (`apply` or `rollback`) of the run. Without
  `total`, the next run refuses with `PLAN_CHANGED`.

```typescript ignore
// { …, halfApplied: [{ version: 3, completed: 2, total: 5, direction: 'apply' }] }
```

### `verify()`

Compares the live database with the applied head snapshot and reports
every difference. It changes nothing: it reads the catalog and the
history only, takes no lock, and creates no history table where none
exists. Run it after an upgrade, or when a database may have been
changed by hand.

```typescript ignore
const { version, findings, notChecked } = await mig.verify();
// findings: [{ kind: 'missing', object: 'foreignKey', entity: 'Folks',
//   name: 'fk_people_Parent', actual: 'fk_folks_Parent',
//   leftover: 'RENAMED_TABLE_FK' }, …]
```

- `version`: the applied version compared with; `0` when nothing is
  applied, and then `findings` is empty.
- `findings`: each has a `kind` (`missing`, `extra` or `differs`), the
  `object` (`table`, `view`, `column`, `primaryKey`, `foreignKey` or
  `index`), the `entity` key, the physical `name`, and for `differs` the
  `expected` and `actual` values. On MariaDB and SQLite, which compare names
  without case, names the database supplies are shown in lower case.
- `leftover`: set when the finding is what a migration by norm 1.15 or
  earlier left, which a later version does not repair:
  `MATERIALIZED_FLIP`, `VIEW_RENAME`, `RENAMED_TABLE_FK`, `FK_TO_VIEW`,
  `FK_NOT_UNIQUE`, `PRE_MIGRATE_FK`, `FK_WRONG_DATABASE`,
  `UNPREFIXED_COLLECTION` or `NULLABLE_UNIQUE`. Each is described on the
  `VerifyFinding` type.
- `notChecked`: what the engine's check leaves out.

What it checks:

| Check                                         | PostgreSQL | MariaDB | SQLite        | MongoDB |
| --------------------------------------------- | ---------- | ------- | ------------- | ------- |
| Each table and view exists, and is that kind  | ✅         | ✅      | ✅            | ✅      |
| A view is materialized or plain               | ✅         | —¹      | —¹            | —¹      |
| Columns missing or extra, and nullability     | ✅         | ✅      | ✅            | —       |
| Primary key columns, in key order             | ✅         | ✅      | ✅            | ✅⁴     |
| Foreign keys by name, and what they reference | ✅         | ✅      | by reference² | —       |
| Foreign-key `ON DELETE` and `ON UPDATE`       | ✅⁵        | ✅⁵     | ✅⁵           | —       |
| Indexes by name, and uniqueness               | ✅         | ✅      | ✅            | ✅      |
| A unique's partial filter and lookup index    | —          | —       | —             | ✅³     |

¹ Only Postgres creates a materialized view; elsewhere either flag is a
plain view. ² SQLite keeps no constraint names, so its foreign keys are
matched by the table and columns they reference. ³ The filter norm
builds for a unique index over a `.nullable()` column, compared
exactly, and the `ul_` lookup index beside it
([TABLE](NORM-Schema.md#table)). ⁴ The keys of the `_pk` index, when it
exists; a missing one is reported as a missing index. ⁵ An action the
snapshot leaves out is compared as the engine's own default: `RESTRICT`
or `NO ACTION` on MariaDB and MySQL, `NO ACTION` elsewhere.

Never checked: column types and defaults, the columns of a view or an
index, and view queries. Tables and views the snapshot does not name are
never reported, nor is an index the engine adds itself, such as for a
primary key. A column an audit replica retired is not reported as extra. Neon
runs the Postgres queries, and Turso and D1 the SQLite ones.

### `plan()`

Returns the DDL each pending version would run, oldest first. Inspect
this before you apply. It has no side effects and nothing touches the
database.

```typescript ignore
const steps = await mig.plan();
for (const step of steps) {
  console.log(`v${step.version}`);
  console.log('  actions:', step.queries.length);
  console.log('  blocked drops:', step.blockedDrops);
  console.log('  warnings:', step.warnings);
}
```

Each `PlannedStep` carries the ordered `queries` (DDL actions, plus any
table rebuilds), the `blockedDrops` an `allowDrop: false` run would
refuse, and `warnings` for apply-time hazards (see
[Safety gates](#safety-gates)). Pass `{ allowDrop: true }` to see the
plan with drops emitted rather than blocked.

`plan()` throws if the applied head snapshot is missing from the
directory, since pending diffs would baseline against the wrong
version, or if a step needs an `ALTER` the dialect cannot express.

### `apply()`

Executes the pending plan and records each version in
`_norm_migrations`. Status and plan are computed inside the lock, so a
plan can never go stale while waiting on a concurrent run.

```typescript ignore
const r = await mig.apply();
// { applied: [2, 3], durationMs: 41, warnings: [] }
```

`warnings` is always populated (a real apply, not only `dryRun`) — the
same apply-time hazards `plan()`'s `PlannedStep.warnings` surfaces (see
above), plus anything only known once DDL actually runs (e.g. a table
`REBUILD_TABLE` needed on SQLite). One concrete case: a foreign key that
gets no constraint, which is any on MongoDB and, on every dialect, the
kinds listed under [Referential actions](NORM-Schema.md#referential-actions).
The constraint is skipped and named here, never thrown. A constraint an
earlier norm created for such a key stays; see the
[upgrade notes](NORM-Upgrading.md#a-foreign-key-to-a-view-or-to-columns-that-are-not-unique).

`apply()` refuses, before running anything, when:

- the applied head has drifted (`hashOk: false`),
- a pending snapshot's content no longer matches its own `hash` field
  (edited after `snapshot()` wrote it; listed in `editedPending`),
- a step contains blocked drops (`allowDrop` is `false`; see below),
- a stored plan artifact's hash no longer matches the plan this apply
  would execute (see
  [Reviewable stored plans](#reviewable-stored-plans)).

Options:

```typescript ignore
await mig.apply({
  allowDrop: true, // emit DROP TABLE/COLUMN (default false)
  appliedBy: 'ci-runner', // audit column; defaults to $USER/$USERNAME
  lockTimeoutMs: 60_000, // lock acquire timeout (default 30_000)
});
```

> `apply()` and `rollback()` run DDL only; neither touches norm's
> [read cache](NORM-Caching.md). If the `Norm` instance you migrate
> against also has `cache` configured, call `db.clearCache()` after
> applying so rows cached under the old shape do not linger, especially
> on an external engine (Redis/Memcached) that outlives the process.

#### What happens when a statement fails halfway

A version's plan is many statements. What a mid-plan failure leaves
behind depends on whether the engine's DDL participates in
transactions, which is not the same question as whether it supports
transactions at all:

| Dialect               | DDL in a transaction? | Guarantee on mid-plan failure                                                                 |
| --------------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| **Postgres**          | yes                   | **Atomic rollback.** Nothing is applied; retry freely.                                        |
| **SQLite**            | yes                   | **Atomic rollback.** Nothing is applied; retry freely.                                        |
| **MariaDB**           | no, DDL auto-commits  | **Safe retry.** Completed statements stay; the retry resumes after the last one checkpointed. |
| **Mongo**             | no transactions       | **Safe retry.** Same resume mechanism.                                                        |
| **Neon / Turso / D1** | no transactions       | **Safe retry.** Same resume mechanism.                                                        |

MariaDB/MySQL report `transactions: true` and mean it, for DML. Every
DDL statement issues an implicit commit, so a `BEGIN` around a
migration there buys nothing. norm therefore exposes a separate
`transactionalDdl` capability and picks per engine.

**On Postgres and SQLite** the version's DDL and its `_norm_migrations`
row commit as one transaction. Statement _k_ failing rolls back
statements 1 to _k_−1 with it, the version is never recorded, and the
database is byte-identical to where it started. `CREATE_SCHEMA` — which
never appears in a SQLite plan at all; see
[SQLite `dbSchema`](#sqlite-dbschema-is-a-physical-name-prefix) — is the
one exception on Postgres: it runs before the transaction, idempotent
(`IF NOT EXISTS`), so a retry is unaffected.

**On MariaDB, MongoDB, and the fetch-only dialects** atomicity is
impossible, so the retry is made safe instead. After each statement
lands, norm records how far the version got in
`_norm_migration_progress`; the next `apply()` resumes at the statement
that failed rather than re-emitting the ones that already succeeded.
This matters because `ADD COLUMN` and `ADD CONSTRAINT` are emitted
without `IF NOT EXISTS`, so re-running them fails with "already
exists"; before the checkpoint existed the only recovery was dropping
objects by hand. One `ALTER TABLE` action that carries several changes
(an added column and an added foreign key, say) is several statements,
and each is checkpointed on its own.

The checkpoint is a write of its own, after its statement. A process
that dies between the two leaves the statement run but not counted, and
the retry runs it again. On MariaDB a repeated `ADD COLUMN` then fails,
for example with `Duplicate column name`; undo that one statement by
hand and apply again.

The checkpoint is fingerprinted with a hash of the statement list. If the
snapshots change while a version sits half-applied, the resume would
skip the wrong statements, so `apply()` refuses with `PLAN_CHANGED`
instead of guessing. Reconcile the schema by hand, call
`clearProgress(version)` to delete the checkpoint, and re-run. Checkpoint rows are deleted the
moment a version is recorded, so the table is empty on a healthy
database and is never created at all on Postgres and SQLite.

> **Not covered:** a table rebuild (see
> [The rebuild engine](#the-rebuild-engine)) that dies mid-flight on a
> non-transactional dialect. Its `__pre_migrate` table survives and the
> next apply fails on it. That recovery is manual, by design.

**Dry run.** Compute and return the full plan without executing or
recording anything; drift is still checked:

```typescript ignore
const dry = await mig.apply({ dryRun: true });
// { applied: [], durationMs: 2, warnings: [], plannedQueries: [ …PlannedStep… ] }
console.log(dry.plannedQueries![0].blockedDrops);
```

#### Per-version transaction timeout

On the transactional-DDL engines (PostgreSQL, SQLite) a version's DDL
and its `_norm_migrations` row commit as one transaction (see above).
That transaction would otherwise inherit the driver's request-scale
auto-rollback timer, 120s by default, which is far too short for a
large chunked crypto rebuild and would force-roll it back mid-copy. The
Migrator therefore disarms that timer by default, so a version may run
as long as it needs. Set `transactionTimeoutMs` on the constructor to
re-impose a ceiling:

```typescript ignore
const mig = new Migrator(db, {
  dir: './migrations',
  transactionTimeoutMs: 0, // default — disarmed, no per-version cap
  // transactionTimeoutMs: 600_000, // re-impose a 10-minute ceiling
});
```

- **Default `0`** disarms the cap entirely, the correct setting for a
  multi-minute rebuild that must not be interrupted. Passing `0`
  explicitly means the same as omitting the option (as does any
  non-positive value); it is never clamped up to a 1-second cap.
- **A positive value** re-imposes a ceiling, rounded up to whole
  seconds (the driver's unit), never below 1s. Raise it above the
  driver's 120s default only to bound a legitimately long version, or
  set a low value to fail a runaway migration fast.
- It has no effect on MariaDB/MySQL, MongoDB, or the fetch-only
  dialects, whose DDL cannot be wrapped in a transaction; they use the
  checkpoint-resume path instead.

### `rollback()`

Replays the reverse diff back down to a target version, deleting the
reverted rows from `_norm_migrations`. Rolling back a `CREATE` is a
`DROP`, so drops are implied and always allowed here; that is the point
of a rollback.
A rename made with `renamedFrom` is rolled back as a rename, for a
column and for a table, so the data moves back with the name.

```typescript ignore
await mig.rollback({ to: 2 }); // revert down to v2
// { reverted: [4, 3], durationMs: 18 }

await mig.rollback(); // default: one version back (dbVersion − 1)
```

The target must be below the applied head. `rollback({ to: 5 })` when
the head is `3` throws a `NormMigrationError`, as does a rollback whose
target or intermediate snapshot file has gone missing.

Like `apply()`, `rollback()` reads the applied head inside its locks, so
a version another migrator applied while it waited is the one reverted.
Before any statement runs it checks every snapshot its reverse diffs
read, and refuses with `DRIFT` when one no longer hashes to its own
`hash` field or to the hash recorded when it was applied.

Each reverted version runs under the same per-dialect atomicity rules
as [`apply()`](#what-happens-when-a-statement-fails-halfway): atomic on
Postgres and SQLite, checkpoint-resumable elsewhere.

### `history()`

Returns the applied migrations, newest first.

```typescript ignore
const hist = await mig.history();
for (const h of hist) {
  console.log(h.version, h.appliedAt, h.appliedBy, `${h.durationMs}ms`);
}
// [{ version: 3, hash: '…', appliedAt: '2026-…', appliedBy: 'ci', durationMs: 12 }, …]
```

### `renderPlans()`

Regenerates the `000N.<dialect>.sql` artifacts for every snapshot on
disk. Use it after hand-editing definitions, or to repair an artifact
that went missing or was tampered with.

```typescript ignore
const out = await mig.renderPlans();
// [{ version: 1, files: ['…/0001.sqlite.sql', '…/0001.postgres.sql', '…/0001.maria.sql'] }, …]
```

## Migration sources

`{ dir }` reads snapshots from a directory. Pass `source` instead to
read them from anywhere — `memorySource` serves snapshots a bundler
inlined, for a runtime with no filesystem (an embedded engine, a
worker). Nothing on that path touches `@tundralibs/compat/file`.

```typescript ignore
import { memorySource, Migrator } from '@tundralibs/norm/migrations';
import v1 from './migrations/0001.json' with { type: 'json' };
import v2 from './migrations/0002.json' with { type: 'json' };

const mig = new Migrator(db, {
  source: memorySource({ snapshots: { 1: v1, 2: v2 } }),
});
await mig.apply();
```

A source is `{ location, versions(), snapshot(v), plan?(v, dialect) }`;
`plan()` returns a reviewed `.sql` artifact or `undefined` (no review
gate). `memorySource` takes those as `plans: { 1: { sqlite: '…' } }`.
It is read-only: `snapshot()` and `renderPlans()` throw
`READ_ONLY_SOURCE` — author snapshots with `{ dir }`, ship them inlined.

Without a directory there is no `migrator.lock`, so `source` takes a
`lock` (`{ acquire(timeoutMs?), touch(txId?), release() }`). `touch`
receives the open migration transaction's id, if any; a lock stored in
the database writes inside it. The Migrator also calls `touch()` on a
timer with no id (see [Stale lock reclaim](#stale-lock-reclaim)). When
`touch` resolves `false` the lock is gone and the run stops with
`LOCK_LOST`; any other value counts as still held. On every engine
without a server-side advisory lock (SQLite, Turso, D1, Neon, MongoDB)
the lock defaults to the `TableLock` described in
[The two locks](#the-two-locks). On PostgreSQL and MariaDB the default
is none: they take their server-side advisory lock.

## Reviewable stored plans

With `renderSql: true`, every `snapshot()` writes one
`000N.<dialect>.sql` artifact per SQL dialect (`sqlite`, `postgres`,
`maria`) next to the JSON; `renderPlans()` writes them on demand
otherwise. These are review material: they go through your PR process
exactly as hand-written migrations would, and once they exist they are
enforced.

Each artifact opens with a `plan-hash` header:

```sql
-- norm migration plan v0001 — dialect: postgres
-- plan-hash: 6f3a1c9d2b47e058
-- REVIEW ARTIFACT. apply() recomputes this dialect's plan and
-- REFUSES when its hash differs from the line above. Regenerate
-- with Migrator.renderPlans() after editing definitions.

CREATE TABLE "users" ( … );
CREATE UNIQUE INDEX "ux_users_email" ON "users" ("email_hash");
```

At apply time, the Migrator recomputes its own dialect's plan for the
version, hashes the executable statements (FNV-1a over the statement
list, comments excluded), and compares it to the stored header. If the
hashes differ, apply refuses:

> Plan artifact 0001.postgres.sql does not match the plan this apply
> would execute … the snapshot or artifact changed after review.

The guarantee: what runs in production is exactly what was reviewed,
regardless of who regenerated what in between. MariaDB has one
difference between the file and the statement, by design: see
[a foreign key into the default schema](#mariadb-a-foreign-key-into-the-default-schema).
MySQL has [a few more](#mysql). The gate is active only
once an artifact is on disk. With no stored artifact, `apply()`
executes the freshly computed plan, since SQL plans are opt-in (see the
[`MISSING_ARTIFACT` caveat](NORM-Errors.md#guarantees-and-caveats)).

Artifacts always render with `allowDrop: true` so reviewers see every
drop a version implies; this is independent of the apply-time
`allowDrop` gate. Rebuild steps render their real DDL bracket (rename
aside, create, drop aside) with the copy and verification steps shown
as comments, because those run through per-row JS rather than SQL.
MongoDB has no SQL surface, so it produces no artifacts and skips the
check.

## Safety gates

Every destructive or risky change is surfaced, never skipped.

### Blocked drops

`allowDrop` defaults to `false`. Any `DROP TABLE` or `DROP COLUMN` the
plan would emit is instead collected into `blockedDrops`, as `entity`
or `entity.column`, and `apply()` refuses rather than recording the
version with the drop quietly skipped, which would permanently desync
the database from the snapshot chain:

```typescript ignore
const dry = await mig.apply({ dryRun: true });
// dry.plannedQueries[0].blockedDrops → ['Users.fullName']

await mig.apply();
// throws: "apply refused: drops are blocked (allowDrop: false) —
//          v3: Users.fullName. Pass allowDrop: true, or add
//          renamedFrom hints if these are renames."

await mig.apply({ allowDrop: true }); // explicit opt-in runs the drops
```

A dropped column is very often a forgotten rename, hence the hint in
the message (see [Renames](#renames)).

### Audit replicas never drop a column

Dropping a column from a table with an
[audit replica](NORM-Audit.md) drops it from the source as normal,
still gated by `allowDrop` and still blocked by default. The replica
never loses it. Instead the column is retired: renamed to `_<column>_`,
and relaxed to nullable if it was `NOT NULL`, since the source will
never supply a value for it again and a `NOT NULL` retired column would
fail every future write. This happens automatically and
unconditionally, not gated by `allowDrop`, since nothing is destroyed:

```typescript ignore
// Users.legacyNote is NOT NULL and is being removed from the source.
const [step] = await mig.plan();
// step.blockedDrops → ['Users.legacyNote']            (the SOURCE drop)
// step.warnings → ["UserAudit.legacyNote: removed from the source —
//   retired (not dropped) in the audit replica as '_legacyNote_' so
//   its history survives; it will read as null on every version
//   from here on."]

await mig.apply({ allowDrop: true }); // drops Users.legacyNote;
// UserAudit's copy survives as `_legacyNote_`, nullable, with every
// historical value intact.
```

This preserves the data. It does not keep it queryable through norm:
`db.repo('UserAudit').find(...)` never mentions `_legacyNote_`. The
replica's type is rebuilt from the source's current columns every time
your app starts, the same mechanism that makes add, rename, and
type-change propagate to the replica for free, so a name that no longer
exists on the source is invisible to it too. The values are real,
physical, and intact in the database; reaching them means `db.raw()`
or `db.query()`, not `find()`:

```ts ignore
await db.raw('SELECT "_legacyNote_" FROM user_audit WHERE "id" = :id:', { id });
```

A retired name is reusable exactly once: if a column named `legacyNote`
is re-added to the source later, it mirrors normally under its own name
while the frozen `_legacyNote_` keeps the old history untouched.
Retiring the same name a second time collides with the still-frozen
column from the first retirement, so plan and apply fall back to an
ordinary, blocked-by-default drop in that case rather than overwriting
it.

### NOT NULL warnings

norm never emits DDL column defaults (defaults are system-generated at
write time), so adding a `NOT NULL` column fails on a populated table.
The diff cannot know the row count, so it always warns:

```typescript ignore
const [step] = await mig.plan();
// step.warnings → ["Users.age: adding a NOT NULL column will fail if
//   'users' has rows — make it nullable() and backfill, then tighten…"]
```

The fix: add the column as `.nullable()`, backfill it, then tighten in
a later migration. Nullability changes need PostgreSQL or MariaDB, or a
rebuild on SQLite.

MongoDB has no NOT NULL, so there the add cannot fail and the warning
says what happens instead: documents already in the collection have no
such field and read it as `null` until a write sets it. norm's
validation refuses an insert that leaves the column without a value and
a write that sets it to `null`, on MongoDB as on every other engine.

### The two locks

`apply()` and `rollback()` take two locks so migrations can never run
concurrently:

1. A file lock, `migrator.lock` in the migrations directory (gitignore
   it), serializes two processes on the same host. A Migrator built
   from a [`source`](#migration-sources) has no directory and takes
   only the second lock, or its own `lock` in its place.
2. A lock in the database serializes across machines, so two CI runners
   deploying from different replicas cannot migrate at once. PostgreSQL
   and MariaDB/MySQL take a server-side advisory lock,
   `pg_advisory_lock` and `GET_LOCK`. Every other engine (SQLite, Turso,
   D1, Neon and MongoDB) takes a `TableLock`: one row of
   `_norm_migration_lock`, claimed by inserting its primary key, which
   only one migrator's insert can do. It carries an owner token and a
   stamp, as the file does.

The plan is computed inside both locks: a plan computed before waiting
on a concurrent apply would be stale by the time it ran. If the
advisory lock is already held elsewhere, apply throws rather than
blocking forever:

> Another process holds the migration advisory lock ('norm:migrator') —
> is a deploy running elsewhere?

Lock acquisition honors `lockTimeoutMs` (default 30s), for each lock.
Both locks are released on every exit path, including that one: a host
whose advisory lock times out does not leave its `migrator.lock` behind.

An advisory lock belongs to one connection. When `pool.max` is above 1,
norm reserves one connection for the lock (an open transaction that
runs only the lock and unlock statements) until apply or rollback
returns, and the migration runs on the remaining `max - 1`. With
`pool.max: 1` the server lets that one connection take the lock again,
so a second migrator on the same connection waits in this process for
the first, within its `lockTimeoutMs`.

#### Losing the advisory lock

An advisory lock ends when its connection does, and the server can
close the reserved connection while the migration is still running on
the others. Another migrator can then take the lock. The reserved
connection is idle for as long as one statement of the migration runs,
so the usual causes are idle timeouts:

- `idle_in_transaction_session_timeout` on PostgreSQL.
- `wait_timeout` on MariaDB.
- An administrator ending the session, or a dropped network connection.

With a `pool.max` of 1 the lock is on the migration's own connection,
which is idle only while the process itself pauses. If the server closes
it then (`idle_session_timeout` on PostgreSQL, `wait_timeout` on
MariaDB), the pool replaces it, and the check below finds that the new
connection does not hold the lock.

`apply()` and `rollback()` ask the lock's connection whether it still
holds the lock before each version starts, before each statement, after
each rebuild chunk, and before the version is recorded (or, on
rollback, un-recorded). If it does not, they throw a `NormMigrationError` with
code `LOCK_LOST`; its `cause` is the server's error when the check itself
failed. Each check also uses the connection, which restarts the
server's idle timer, so the lock is lost only when one statement runs
longer than the timeout.

What the check cannot undo:

- A statement that outlasts the timeout runs to its end without the
  lock. The next check comes after it, so a second migrator can overlap
  that one statement but not the rest of the run.
- On PostgreSQL the version in flight rolls back with its transaction.
  Versions recorded before the loss stay applied.
- On MariaDB the statements already run stay, as does their checkpoint,
  and the next apply resumes after them.

After `LOCK_LOST`, confirm no other migration is running and that
`status()` shows what you expect, then apply again. To prevent it, raise
the timeout for the migrating role above the longest statement, for
example `ALTER ROLE deploy SET idle_in_transaction_session_timeout = 0`.

The file lock and `TableLock` are not connection-bound. They rely on
the stamp described next.

#### Stale lock reclaim

`migrator.lock`, like the `TableLock` row, carries its owner and the
time it was last stamped. While `apply()` or `rollback()` holds it, a
timer re-stamps it every `lockStaleMs / 3`, and so does each check
described below. A lock that has gone unstamped for `lockStaleMs`
(default 15 minutes) is treated as abandoned, after a killed pod, an
OOM, or a `kill -9`, and the next contender reclaims it instead of
waiting forever:

```typescript ignore
const mig = new Migrator(db, {
  dir: './migrations',
  lockStaleMs: 60 * 60_000, // an hour, for very long rebuilds
  // lockStaleMs: Infinity   // never reclaim; delete by hand
});
```

The timer keeps running while a statement waits on the server, so a
long statement does not make the lock look abandoned. A process that
stops running for `lockStaleMs` does: one that is suspended, paused in
a debugger, or starved of CPU. Local SQLite runs a statement inside the
process and blocks it until the statement returns, so the timer cannot
fire during it; there a single statement longer than `lockStaleMs`,
such as a structural rebuild's `INSERT … SELECT` copy of a huge table,
still needs a larger value. A re-stamp that fails, on a file that cannot
be written or an `UPDATE` that errors, does not count as a loss; the
next one tries again. A lock file written by an older norm (bare token,
no stamp) falls back to the file's mtime.

A migrator whose lock was reclaimed finds out at its next check: before
each version, before each statement, after each rebuild chunk, and
before it records the version. The check re-stamps the lock only while
it still carries the migrator's own token, so it never takes the lock
back. When the lock is gone, `apply()` and `rollback()` throw a
`NormMigrationError` with code `LOCK_LOST` and run nothing more. The
version in flight is left as described for the advisory lock above.
Limits:

- A statement already running when the lock is reclaimed runs to its
  end, and can overlap the other migrator.
- Taking a free `migrator.lock` writes the file and reads it back. It
  is not an exclusive create, which the portable file API lacks, so two
  processes that both find no lock file can both believe they took it.
  The token left in the file decides, and the other process stops with
  `LOCK_LOST` at its first check. Reclaiming and releasing move the
  file aside to `migrator.lock.<token>` before deleting it, so only one
  process removes a given file, and a file that changed after it was
  read is put back. A holder that finds no file at a check looks again
  100ms later before it counts the lock as lost.

## Renames

Renames are hint-driven only. The diff engine runs no heuristics, so it
never guesses that a dropped-plus-added pair is a rename.

### Column renames

Add `renamedFrom` to the new column. The diff pairs it to the old
column and emits a `RENAME COLUMN`, so data survives, instead of a
drop-plus-add. On MongoDB the field is renamed in every document, which
is slow on a large collection and not transactional (see
[Dialect notes](#dialect-notes)):

```typescript
import { Column, Entity } from '@tundralibs/norm';

const Users = Entity('users', {
  id: Column.integer(),
  fullName: Column.varchar(120).nullable().renamedFrom('displayName'),
}, { pk: ['id'] });
```

```typescript ignore
const [step] = await mig.plan();
// the ALTER carries: renameColumns: { displayName: 'fullName' }
```

### Table renames

An entity's registry key is its identity. Change only the physical
table name under a stable key and the diff recognizes a rename with no
hint required: it emits `RENAME TO` and re-creates any indexes whose
names embed the table name:

```typescript
import { Column, Entity } from '@tundralibs/norm';

// key stays 'Folks'; physical name folks → people
const Folks = Entity('people', {
  id: Column.integer(),
  tag: Column.varchar(20).nullable(),
}, { pk: ['id'], index: { byTag: ['tag'] } });
// plan: ALTER TABLE folks RENAME TO people;
//       DROP INDEX ix_folks_byTag; CREATE INDEX ix_people_byTag …
```

Foreign-key constraint names embed the table name too. On Postgres and
MariaDB the renamed table's own foreign keys are dropped before the
rename and added back under the new name, so a later version that
changes or drops one finds it. Adding a constraint back makes the
database check the existing rows again.

If instead you rename the entity key but keep the same physical table,
the Migrator matches the two by physical identity and it costs zero
DDL, a pure registry re-key. Use `renamedFrom` on the entity when the
physical table name changes and you cannot rely on a stable key.

Changing a table's `dbSchema` moves it in place: one statement, no copy
of the rows. The namespace is created first if no table used it before.
Indexes and foreign keys stay with the table, and a foreign key in
another table follows it, so nothing is planned for them. SQLite is the
one exception for indexes: the `dbSchema` is part of an index's physical
name there, so the table's indexes are dropped and created again under
the new prefix. A rename in the same version is planned together with
the move. Rolling back moves the table back.

Two moves are still a [rebuild](#the-rebuild-engine) with a full copy: a
move out of every namespace (a `dbSchema` removed, which is also the
rollback of a `dbSchema` added), and a move in a version that rebuilds
the table for another reason.

A view whose name or `dbSchema` changes is dropped and created again. A
view that reads a moved table names the table's `dbSchema` in its
`query`; change it in the same version, which recreates the view.

## The rebuild engine

Some changes cannot be expressed as an in-place `ALTER`. For those, the
Migrator emits a composite `REBUILD_TABLE` action. Three categories
trigger it:

1. On every dialect, a crypto-marker flip (`encrypt` or `hash` turned
   on or off), because the data itself must be rewritten: decrypt,
   re-encrypt, or backfill digest siblings.
2. On dialects without in-place ALTER (SQLite, Turso, D1): type,
   nullability, primary-key, or foreign-key changes. Primary-key changes
   force a rebuild on all dialects. The exception is a renamed key
   column of an audit replica, which no foreign key can reference: on
   PostgreSQL, MariaDB and SQLite it is a `RENAME COLUMN`. On MongoDB it
   is a rebuild that copies each value under the new name.
3. On every dialect, a table whose `dbSchema` is removed.

The rebuild runs as an ordered sequence, keeping the original data safe
until the very end:

```
drop the table's own foreign keys  (MariaDB: all; Postgres: to its own unique columns)
  → drop old indexes
  → rename table aside  (<name>__pre_migrate)
  → create the new shape (+ its indexes)
  → copy rows
  → verify row counts   (copied === original, else throw)
  → add the table's foreign keys to itself  (Postgres, MariaDB)
  → drop the aside table
```

On Postgres and MariaDB, a foreign key from the table to itself is
added once the rows are copied. A key to a unique column needs that
column's unique index, which is created after the table. And the copy
can write a child row before its parent: MariaDB checks each row as it
is inserted, Postgres each statement, and a crypto-transforming copy is
one `INSERT` per page. Added after the copy, the key checks every row
at once. That costs one more pass over the table: MariaDB copies the
table again to add a foreign key, and Postgres scans it.

The copy step has two forms:

- **Structural** (no crypto change): one `INSERT … SELECT` copies every
  column pair in a single statement.
- **Crypto-transforming**: rows are streamed through JS in pages,
  decrypting what was encrypted, encrypting what is, and backfilling
  `<col>_hash` digest siblings from the recovered plaintext. This is
  chunked by `rebuildChunkSize` (default 500) and paged in primary-key
  order, so a multi-million-row table never materializes in memory:

```typescript ignore
const mig = new Migrator(db, {
  dir: './migrations',
  rebuildChunkSize: 1000, // rows per page/INSERT during a crypto rebuild
});
```

A non-positive `rebuildChunkSize` is floored to 1, since a zero-row
page would never advance the copy, and a non-finite value (`NaN`,
`Infinity`) falls back to the default 500.

Turso and D1 check a foreign key at the end of each `INSERT` and keep no
session in which the check could be suspended. There, a table with a
foreign key to itself is copied parent first: norm reads the key
columns of every row, then copies no row in a page before the page of
the row it references. Rows in a cycle, and the rows that reference
them, go in one last `INSERT`, however many there are. Holding every
row's keys costs memory in proportion to the table.

A crypto-transforming rebuild rewrites encrypted data, so a `secret`
must be configured on the `Norm` instance; the rebuild throws if it is
absent or empty.

The row-count verification runs before the aside table is dropped. If
the counts disagree, the rebuild throws and leaves the original in
place as `<name>__pre_migrate` for recovery.

A rebuild renames its table aside and drops it, which would carry
other tables' foreign keys along with it. Each engine family avoids
that differently:

- **Postgres, MariaDB:** every foreign key that points at a rebuilt
  table is dropped before the rebuilds and added back after them. The
  statements are part of the plan.
- **MariaDB:** the rebuilt table's own foreign keys are dropped as the
  first step of its rebuild, before the old indexes. MariaDB refuses to
  drop an index a foreign key needs, and an older server (11.4 does,
  13.1 does not) refuses the new table's constraints while the aside
  table still holds their names. The new table gets them back under the
  same names.
- **Postgres:** a foreign key from the rebuilt table to a unique column
  of its own is dropped as the first step of its rebuild. Postgres
  refuses to drop the column's unique index while the key references
  it. The new table gets the key back under the same name.
- **SQLite:** the Migrator switches foreign-key enforcement off for the
  version's transaction and back on afterwards. Before the commit it
  runs `PRAGMA foreign_key_check`; a broken reference refuses the
  version with `FOREIGN_KEY_VIOLATION` and nothing is applied.
- **Turso, D1:** they keep no session between statements, so
  enforcement cannot be suspended. A rebuild of a table that other
  tables reference is refused with `REBUILD_REFERENCED` before any
  statement runs.

Two more rules keep a rebuild from breaking what depends on the table:

- A view that reads a rebuilt table is dropped before the rebuild and
  created again after it. The same happens when a column the view's
  table holds changes type. On Postgres a dropped view loses its
  grants; grant them again after the migration.
- When a version drops a table that a rebuilt table still references,
  the drop runs after the rebuild, so the old foreign key cannot delete
  the rebuilt table's rows or block the drop.
- On SQLite, Turso and D1 the rebuilds run after the version's changes
  to other tables, so a rebuilt table's new foreign key finds the
  column and unique index it references.

### Caveats

- **MariaDB is not crash-safe here.** MariaDB/MySQL implicitly commit on
  DDL, so a crash mid-rebuild leaves `<name>__pre_migrate` behind,
  without the foreign keys the rebuild dropped first. That is
  deliberate: the next apply fails loudly rather than guessing, and you
  recover the aside table manually.
- **Turso and D1 are not crash-safe here either.** They run no
  transaction around a rebuild, so one that fails mid-copy leaves
  `<name>__pre_migrate` with every row and the new table with the pages
  copied before the failure. The version stays pending, and the next
  apply fails on the aside table's name, as on MariaDB.
- **Digest-algorithm changes are rejected.** Changing a one-way digest's
  algorithm (`Column.hash('SHA-256')` to `Column.hash('SHA-512')`, say)
  throws at diff time, since a one-way digest has no plaintext to
  re-digest from. Add a new column and backfill from source data
  instead.

## Foreign key referential actions

`onDelete` and `onUpdate` declared on a foreign key are physical facts:
they participate in the drift hash and are emitted into the generated
DDL, inline in `CREATE TABLE` on a fresh table or as an
`ADD CONSTRAINT` when added to an existing one.

```typescript
import { Column, Entity } from '@tundralibs/norm';

const Profiles = Entity('profiles', {
  userId: Column.integer(),
}, {
  pk: ['userId'],
  fk: {
    User: {
      model: 'Users', // the registry key, never a table name
      on: { userId: 'id' },
      onDelete: 'CASCADE',
      onUpdate: 'NO_ACTION',
    },
  },
});
// Generated DDL (all three SQL dialects) includes:
//   … REFERENCES users (id) ON DELETE CASCADE ON UPDATE NO ACTION
```

Because the actions are hashed, changing only an action (`CASCADE` to
`RESTRICT`, say) still moves the drift hash and produces a new
migration.

## Dialect notes

| Concern              | PostgreSQL | MariaDB/MySQL | SQLite | MongoDB |
| -------------------- | ---------- | ------------- | ------ | ------- |
| In-place ALTER       | ✅         | ✅            | ❌¹    | —       |
| Table rebuild engine | crypto²    | crypto²       | ✅     | —       |
| Advisory lock        | ✅         | ✅            | ❌³    | ❌³     |
| Transactional DDL    | ✅         | ❌⁷           | ✅     | ❌⁷     |
| Plan artifacts       | ✅         | ✅            | ✅     | ❌⁴     |
| Named `dbSchema`     | ✅⁶        | ✅⁶           | ✅⁶    | ✅⁸     |
| Migrator used at all | ✅         | ✅            | ✅     | ⚠️⁵     |

¹ SQLite cannot alter column types, nullability, primary keys, or
foreign keys in place, so those changes go through the rebuild engine.
² PostgreSQL and MariaDB alter structural changes in place; they only
rebuild for crypto-marker flips (a data rewrite). ³ A row in
`_norm_migration_lock` takes its place; see
[The two locks](#the-two-locks). ⁴ MongoDB has no
SQL surface, so no reviewable `.sql` is rendered and the artifact check
is skipped. ⁵ The Migrator runs on MongoDB, with history, checkpoints
and the drift check as on any engine. It manages collections, indexes
and views, and touches the fields of a document only to rename a
column or to rebuild the collection. A new table is a
collection with a unique `_pk` index on its primary key; `index` and
`unique` entries are created and dropped as indexes; a table rename
renames the collection; a view is a MongoDB view, a plain one even
when declared `materialized`; a dropped table drops the collection,
behind `allowDrop`. Adding, dropping or retyping a column changes no
document: `NOT NULL` is not enforced and a dropped column's field
stays. Renaming a column that is not in the primary key runs `updateMany({}, { $rename: { <old>:
<new> } })` on the collection, one per renamed column, after the
indexes on the old name are dropped and before they are created under
the new one. It rewrites every document, so it takes time on a large
collection, and it is not transactional: a failure midway leaves some
documents renamed and the version pending, with a checkpoint at the
rename. Run `apply()` again: it resumes at the rename, which skips the
documents that no longer have the old field, then creates the indexes
and records the version. `rollback()` renames the field back the same
way. Renaming a primary-key column rebuilds the collection instead. A document that already has a field under the new name loses its
value to the renamed one. A unique index counts a missing field as
`null`, so building one over a field two or more documents lack fails
with `DUPLICATE_KEY`. A rebuild, for a crypto change, a primary-key
change or a removed `dbSchema`, rewrites each document with the declared
columns only, so any other field is discarded. Foreign keys are skipped and named in
`warnings`. `rollback()` reverses the same subset. ⁶ An entity's `dbSchema` names a real
namespace the Migrator provisions before any table placed in it on
PostgreSQL (`CREATE SCHEMA`) and MariaDB/MySQL (`CREATE DATABASE`,
where a schema is a database); SQLite has no such namespace to
provision — see [SQLite `dbSchema`](#sqlite-dbschema-is-a-physical-name-prefix)
below. On MariaDB a foreign key from a table with a `dbSchema`
to a table without one is executed with the connection's database
named — see [MariaDB](#mariadb-a-foreign-key-into-the-default-schema). ⁷ MariaDB/MySQL implicitly COMMIT on every DDL statement and
Mongo has no transaction surface, so a version's plan cannot be atomic
there; `apply()` checkpoints per statement and resumes on retry instead.
See [What happens when a statement fails halfway](#what-happens-when-a-statement-fails-halfway).
⁸ MongoDB has no schema object: a `dbSchema` is a prefix on the
collection name, as on SQLite, and the Migrator provisions nothing for
it — see [SQLite `dbSchema`](#sqlite-dbschema-is-a-physical-name-prefix)
below.

The fetch-only dialects follow their base column: Neon behaves as
PostgreSQL for in-place ALTER, the rebuild engine, and plan artifacts,
and Turso and D1 behave as SQLite, `dbSchema` included — the same
translator, with no engine-specific file handling to differ. All three
lack the advisory lock and transactional DDL, so they take the
checkpoint-resume path⁷.

### MariaDB: a foreign key into the default schema

On MariaDB a `dbSchema` is a database, and a table without one is in
the database the connection was configured with. MariaDB looks up a
bare table name after `REFERENCES` in the database of the table that
holds the foreign key, not in the connection's. Every other bare name
norm sends (a join, a view's query, an index, a rename) is looked up in
the connection's database.

So when a table with a `dbSchema` has a foreign key to a table without
one, norm names the connection's database in the statement it executes:

```sql
-- 0001.maria.sql, as reviewed
CREATE TABLE IF NOT EXISTS `sales`.`Orders` ( … REFERENCES `Users` (`Id`));
-- executed on a connection to the database `app`
CREATE TABLE IF NOT EXISTS `sales`.`Orders` ( … REFERENCES `app`.`Users` (`Id`));
```

On MariaDB this is the only place where the executed statement differs
from the plan artifact. The artifact and its `plan-hash` keep the bare name, so
one reviewed file is valid for every environment, whatever each one
calls its database. The name comes from the `database` of the
connection config or URL, not from the server: a session moved to
another database with a raw `USE` is not followed.

### MySQL

The `maria` dialect also runs on MySQL 8.0 and later. The engine reads
which server it reached when it connects and writes MySQL's spelling of
the statements that differ: a `uuid()` column is `CHAR(36)`, an index is
created without `IF NOT EXISTS` and skipped when it exists, and an insert
or upsert reads its rows back by key, as MySQL has no `RETURNING`. The
`000N.maria.sql` artifact and its `plan-hash` keep MariaDB's spelling, so
one reviewed file serves both servers.

MySQL refuses two structures MariaDB accepts: a unique index on a
`json()` column, so a JSON conflict key, and, from 8.4, a foreign key to
columns with no unique index.

### SQLite `dbSchema` is a physical name prefix

SQLite (and Turso/D1, which speak its SQL) has no schema object at
all: `CREATE_SCHEMA` / `DROP_SCHEMA` never appear in a SQLite plan,
because there is nothing to provision. Instead, an entity's `dbSchema`
is folded into its physical table (and index) name as a
`<dbSchema>_<name>` prefix — `Entity('Account', {...}, { dbSchema:
'UserGroup' })` becomes the physical table `UserGroup_Account` — so
every "schema" lives in the same physical file as everything else. A FK
crossing a `dbSchema` boundary is therefore an ordinary, physically
enforced constraint on SQLite, not something the Migrator has to skip
(contrast [Referential actions](NORM-Schema.md#referential-actions),
where MongoDB — the one dialect that really can't enforce a FK — still
does).

MongoDB follows the same rule for collections: `Entity('Account',
{...}, { dbSchema: 'UserGroup' })` reads and writes the collection
`UserGroup_Account`, and no `CREATE_SCHEMA` is planned. Index names take
no prefix there, because MongoDB scopes an index name to its collection,
so adding or changing a `dbSchema` is one collection rename that keeps
the documents and the indexes. Removing one rebuilds the collection
(see footnote 5 of [Dialect notes](#dialect-notes)).

## API reference

```typescript ignore
new Migrator(db: object, options: (
  | { dir: string }         // migrations directory (snapshots + lock)
  | { source: MigrationSource; lock?: MigrationLock } // see Migration sources
) & {
  rebuildChunkSize?: number; // rows per page in a crypto rebuild (500)
  renderSql?: boolean;      // write reviewable .sql artifacts (false)
  lockStaleMs?: number;     // abandoned lock reclaim age, file or
                            // default TableLock (900_000)
  transactionTimeoutMs?: number; // per-version tx cap, Postgres/SQLite
                                 // (0 = disarmed, the default)
});

snapshot(): Promise<{ version: number; path: string; written: boolean }>;

status(): Promise<{
  dbVersion: number;
  fsVersion: number;
  pending: ReadonlyArray<number>;
  hashOk: boolean;
  editedPending: ReadonlyArray<number>;
  halfApplied?: ReadonlyArray<{
    version: number;
    completed: number;
    total?: number;
    direction?: 'apply' | 'rollback';
  }>;
}>;

verify(): Promise<VerifyResult>; // { version, findings, notChecked }

plan(opts?: { allowDrop?: boolean }): Promise<Array<{
  version: number;
  queries: ReadonlyArray<MigrationAction>;
  blockedDrops: ReadonlyArray<string>;
  warnings: ReadonlyArray<string>;
}>>;

apply(opts?: {
  allowDrop?: boolean;   // default false
  appliedBy?: string;    // default $USER / $USERNAME
  lockTimeoutMs?: number; // default 30_000
  dryRun?: boolean;
}): Promise<{
  applied: ReadonlyArray<number>;
  durationMs: number;
  warnings: ReadonlyArray<string>; // always populated, not just dryRun
  plannedQueries?: ReadonlyArray<PlannedStep>; // dryRun only
}>;

rollback(opts?: { to?: number; lockTimeoutMs?: number }): Promise<{
  reverted: ReadonlyArray<number>;
  durationMs: number;
}>;

// Delete a failed run's checkpoint; true when there was one.
clearProgress(version: number, opts?: { lockTimeoutMs?: number }): Promise<boolean>;

history(): Promise<Array<{
  version: number;
  hash: string;
  appliedAt: string;
  appliedBy: string | null;
  durationMs: number | null;
}>>;

renderPlans(): Promise<ReadonlyArray<{
  version: number;
  files: ReadonlyArray<string>;
}>>;
```

Every failure surfaces as a `NormMigrationError` (from
`@tundralibs/norm/errors`), carrying the directory and version in
context.

## Related documentation

- [Schema definition](NORM-Schema.md): columns, entities, relations,
  `renamedFrom`, and the crypto markers migrations diff on.
- [Audit tables](NORM-Audit.md): the generated replica whose dropped
  columns this migrator retires instead of dropping.
- [Temporal tables](NORM-Temporal.md): migrates as an ordinary TABLE;
  `EffectiveFrom`/`EffectiveTo` are physical columns diffed like any
  other, with no migration-specific handling.
- [Read caching](NORM-Caching.md): why `db.clearCache()` is a manual
  step after `apply()`/`rollback()`.
- [Security](NORM-Security.md): encryption and digest siblings, whose
  flips drive the rebuild engine.
- [Querying](NORM-Querying.md): the typed read/write surface the
  migrated schema serves.

---

[← Back to NORM](../README.md)
