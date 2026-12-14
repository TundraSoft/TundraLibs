# Temporal (effective-dated) tables

A temporal table keeps every version of each logical record in one
table, effective-dated. Instead of an update overwriting a row, norm
closes the current version and opens a new one, so the full history is
retained and you can read the data as it was at any instant. It is the
data-warehouse Slowly-Changing-Dimension Type 2 pattern, built in.

There is no "who changed it" here; this is data time-travel, not an
audit log with an actor. Reach for it when the history of the values
matters: prices and fee schedules, tax rates, feature flags, contract
terms, config that must be reconstructable at a past date, anything
with "what was in force on 〈date〉?" questions or a "restore a previous
version" need.

## Table of Contents

- [Defining one](#defining-one)
- [How the data looks](#how-the-data-looks)
- [Writing: insert = supersede](#writing-insert--supersede)
- [Scheduling with `EffectiveFrom`](#scheduling-with-effectivefrom)
- [Replacing a scheduled version](#replacing-a-scheduled-version)
- [Reading: the query hooks](#reading-the-query-hooks)
- [Options](#options)
- [Cross-engine notes](#cross-engine-notes)
- [Common issues](#common-issues)
- [Related documentation](#related-documentation)

## Defining one

Add `temporal` with a temporal key: the column(s) that identify a
logical record across its versions. It is not the primary key. The pk
stays per version (a fresh value each insert), while the temporal key
threads the versions together.

```typescript
import { Column, Entity } from '@tundralibs/norm';

const FeeTemplates = Entity('fee_templates', {
  Id: Column.uuid().default({ $$_expression: 'UUID' }), // pk — one per VERSION
  Name: Column.varchar(30), // ← temporal key (the logical record)
  Fees: Column.integer(),
}, {
  pk: ['Id'],
  temporal: { key: ['Name'] },
});
```

norm injects and manages two columns, `EffectiveFrom` and `EffectiveTo`
(names configurable), and emits a `UNIQUE(Name, EffectiveTo)`
constraint so exactly one version per key is ever "current".

A `unique` of your own must include `EffectiveTo`. Every version of a
record is a row, so a unique without it would reject the record's second
version. With it, the unique holds one current version per value: a
record's closed versions each end at a different instant, and every
current version ends at the sentinel. `UNIQUE(Email, EffectiveTo)`
lets no two records be current with the same `Email`. `Entity()`
refuses a `unique` without `EffectiveTo` with `INVALID_INDEX`. Use
`index` for lookups.

```typescript
import { Column, Entity } from '@tundralibs/norm';

const Members = Entity('members', {
  Id: Column.uuid().default({ $$_expression: 'UUID' }),
  Name: Column.varchar(30),
  Email: Column.varchar(120),
}, {
  pk: ['Id'],
  temporal: { key: ['Name'] },
  unique: { members_email: ['Email', 'EffectiveTo'] },
});
```

`index` and `unique` accept `EffectiveFrom` and `EffectiveTo` under
their default names or the `EffectiveFromColumn` / `EffectiveToColumn`
you declare.

## How the data looks

After inserting the "Gold" template three times (100, then 120, then
150), the table holds three rows for that one logical record:

| Id     | Name | Fees | EffectiveFrom       | EffectiveTo         |
| ------ | ---- | ---- | ------------------- | ------------------- |
| uuid-a | Gold | 100  | 2026-01-01 09:00:00 | 2026-03-01 14:30:00 |
| uuid-b | Gold | 120  | 2026-03-01 14:30:00 | 2026-06-15 11:05:00 |
| uuid-c | Gold | 150  | 2026-06-15 11:05:00 | 2099-12-31 23:59:59 |

The current version is the one whose `EffectiveTo` is the far-future
sentinel (`2099-12-31 23:59:59.999`). The periods are contiguous and
non-overlapping: each version's `EffectiveTo` is the next one's
`EffectiveFrom`.

## Writing: insert = supersede

On a temporal table, `insert` is the only write verb that runs. Every
other one throws `NormUnsupportedError`:

- **`insert`** supersedes: it closes the current version and opens a
  new one with your values. This is the only way to add a version.
- **`update`** and **`upsert`** are disabled, not routed to `insert`. A
  partial `update()` payload would otherwise validate against the wrong
  (non-partial) guardian and silently drop every column the caller did
  not repeat, so norm rejects the call outright instead.
- **`delete`** and **`truncate`** are likewise disabled. History is
  never removed or bulk-erased.

A batch `insert([...])` applies its rows in order: two rows for one key
make two versions, the second superseding the first.

```ts ignore
await repo.insert({ Name: 'Gold', Fees: 150 }); // supersedes the current Gold
await repo.insert({ Name: 'Gold', Fees: 180 }); // a new version — the only way to change one
await repo.update({ Fees: 180 }, { '@Name': 'Gold' }); // throws: temporal is insert-only
await repo.delete({ '@Name': 'Gold' }); // throws: delete is disabled
```

## Scheduling with `EffectiveFrom`

A caller may supply `EffectiveFrom` to date the new version, most
usefully to schedule a future change. norm splits the version in force
at that instant, so the change takes effect exactly then:

```ts ignore
const july1 = new Date('2026-07-01T00:00:00Z');
await repo.insert({ Name: 'Gold', Fees: 200, EffectiveFrom: july1 });
// Today's reads still see 150; from July 1 onward they see 200.
```

Two rules keep the timeline consistent:

- `EffectiveFrom` cannot be in the past, since history is immutable. A
  past value throws `NormQueryError` with code `TEMPORAL_PAST`; a ~1s
  skew tolerance covers clock drift.
- It must fall in the currently open period. A value before the active
  version's own start throws `TEMPORAL_OVERLAP`.

A key's first version may itself be scheduled. Until it starts, a write
for that key that starts earlier (with no `EffectiveFrom`, or with an
earlier one) runs up to the scheduled start, and the scheduled version
stays in place. A write at the scheduled version's own start throws
`TEMPORAL_OVERLAP`, unless the entity sets `replaceScheduled`.

`EffectiveTo` is always norm-managed; you never set it.

## Replacing a scheduled version

A scheduled version that turns out wrong can be corrected before it
starts. Set `replaceScheduled` on the entity (it is off by default):

```typescript
import { Column, Entity } from '@tundralibs/norm';

const FeeTemplates = Entity('fee_templates', {
  Id: Column.uuid().default({ $$_expression: 'UUID' }),
  Name: Column.varchar(30),
  Fees: Column.integer(),
}, {
  pk: ['Id'],
  temporal: { key: ['Name'], replaceScheduled: true },
});
```

An insert whose `EffectiveFrom` equals the start of a version of the
same key that has not started then replaces that version:

```ts ignore
const july1 = new Date('2026-07-01T00:00:00Z');
await repo.insert({ Name: 'Gold', Fees: 200, EffectiveFrom: july1 });
await repo.insert({ Name: 'Gold', Fees: 210, EffectiveFrom: july1 }); // replaces 200
```

- The version can sit anywhere in the key's history: after the current
  version, between two scheduled ones, or last. The new version takes
  its start and its end, so the versions before and after it do not
  change.
- The version is matched by its key and start. `insert()` refuses an
  `EffectiveTo`, so there is no end to match.
- "Not started" is read from the clock of the host running norm, not
  the database's. The start must be more than the 1 s skew tolerance
  after that clock, or after norm's latest "now" stamp when a burst of
  writes has run it ahead (see [Common issues](#common-issues)). A
  version starting sooner counts as started.
- norm updates the scheduled row in place. It keeps its primary key,
  key, start and end; every other column is stored as an `insert()` of
  the new row would store it, so a column the new row leaves out takes
  its default or NULL. Rows of other tables that reference it are
  untouched. The call is an `insert()`: `beforeInsert` runs,
  `beforeUpdate` does not, and it returns the stored row. A primary key
  in the new row that differs from the stored one throws
  `TEMPORAL_OVERLAP`.

This does not rewrite history. A temporal table keeps every version
that was in force, and a version that has not started never was: no
`@AsOf` read of a past or present instant returned it.

Every other write at an existing version's start still throws
`TEMPORAL_OVERLAP`: at a version that has started, with no
`EffectiveFrom` (a "now" stamp has always started), and for the
second of two rows of one `insert()` with the same key and start.

With `replaceScheduled` off, the same write throws `TEMPORAL_OVERLAP`,
and the message names the option. The way to correct a scheduled
version then is a new version that starts just after it:

```ts ignore
const july1 = new Date('2026-07-01T00:00:00Z');
const corrected = new Date(july1.getTime() + 1000); // one second later
await repo.insert({ Name: 'Gold', Fees: 210, EffectiveFrom: corrected });
// 200 is in force from July 1 for one second, then 210.
```

Any later instant works. The smallest step is 1 ms, the resolution of a
JavaScript `Date` and of SQLite and MongoDB storage. The incorrect
version stays in the history for that step.

## Reading: the query hooks

`EffectiveFrom` and `EffectiveTo` are ordinary filterable, readable
columns. Reads apply no implicit "current only" filter, so
`find({ '@Name': 'Gold' })` returns every version. That keeps things
explicit, and adds three fluent hooks:

```ts ignore
// The current version — filter the open end:
const sentinel = new Date('2099-12-31T23:59:59.999Z'); // the default
await repo.find({ '@Name': 'Gold', '@EffectiveTo': sentinel });

// The version in force at an instant — the virtual @AsOf column rewrites
// to `EffectiveFrom <= T AND EffectiveTo > T`:
await repo.find({ '@Name': 'Gold', '@AsOf': new Date('2026-04-01') });
await repo.find({ '@Name': 'Gold', '@AsOf': new Date() }); // in force now

// The full history, oldest first:
await repo.find({ '@Name': 'Gold' }, { orderBy: { '@EffectiveFrom': 'ASC' } });
```

`@AsOf` is a virtual, filter-only column. It is never stored or
returned in rows; it exists purely to express point-in-time reads
fluently. Its name, and the `EffectiveFrom` / `EffectiveTo` names, are
configurable; see below.

## Options

```ts ignore
temporal: {
  key: ['Name'], // required — the temporal key column(s), NOT the pk
  EffectiveFromColumn: 'EffectiveFrom', // optional (this is the default)
  EffectiveToColumn: 'EffectiveTo', // optional (this is the default)
  asOfColumn: 'AsOf', // optional — the virtual @AsOf filter name
  sentinel: '2099-12-31T23:59:59.999Z', // optional — the open-end marker
  replaceScheduled: false, // optional — see "Replacing a scheduled version"
}
```

A key column is matched by value, so it cannot be `.encrypt()` or a
salted `Column.hash('PBKDF2')`: `Entity()` refuses both with
`INVALID_INDEX`. A deterministic
`Column.hash()` works; the versions are matched by digest. With
`{ keyed: true }` and `legacyHashes: true`, a new version also closes
the one stored under the plain digest.

Give `sentinel` an offset, as the default has. A string without one is
read in the host's time zone, so hosts in different zones store
different open-end instants. Off UTC, the same string passed as a
filter value matches no row, because a filter reads it as UTC.

## Cross-engine notes

- **PostgreSQL / MariaDB / SQLite**: the supersede runs in one
  transaction (atomic), and the `UNIQUE(key, EffectiveTo)` constraint
  enforces one-current-per-key even under concurrency. norm
  injects the period columns as `DATETIME` so the far-future sentinel fits
  (MariaDB's `TIMESTAMP` ends in 2038 on servers before 11.5).
- **MongoDB** and the fetch-only dialects (Neon, Turso, D1) have no
  transactions, so the supersede is best-effort: a crash between the
  close and the insert can leave an inconsistent version state, and on
  MongoDB the unique index that guards concurrent writers exists only
  once the Migrator has applied the schema. Use
  temporal on a transaction-capable engine when the one-current
  guarantee matters.
- On every engine, two writers that replace the same scheduled version
  at once leave one row, holding the values of the last write.

## Common issues

- **"`find` returns duplicates."** Expected: a bare
  `find({ '@Name': x })` returns all versions. Add
  `'@EffectiveTo': sentinel` for the current one, or `'@AsOf': someDate`
  for a point in time.
- **`'@AsOf': new Date()` misses a version just written.** Every write
  is stamped at least 1 ms after the one before it, so that two
  versions of a key never share an instant. A burst of writes therefore
  runs the stamp ahead of the wall clock by about 1 ms per write, and
  until the clock catches up `'@AsOf': new Date()` returns the version
  before the newest. For the latest version filter on
  `'@EffectiveTo': sentinel`.
- **The pk is not the identity.** `Id` identifies a version (a fresh
  value per insert); the record is identified by the temporal key. FKs
  from other tables point at a specific version's pk, which is
  immutable and therefore safe.
- **`update`/`upsert`/`truncate`/`delete` all throw.** By design; only
  `insert()` writes. To "remove" a record, supersede it with a
  tombstone value your app recognizes, or query only current rows.
- **Backdating is rejected.** `EffectiveFrom` can only be "now" or the
  future (`TEMPORAL_PAST`). History is immutable on purpose.
- **MongoDB is best-effort.** No transaction, and the unique index
  exists only once the Migrator has applied the schema; do not rely on
  the one-current guarantee there under concurrency.
- **Caching + `@AsOf` rarely hits.** A temporal table may also declare
  `cache` (see [Caching](NORM-Caching.md)), and writes still invalidate
  it correctly. But `'@AsOf': new Date()` bakes the exact millisecond
  into the cache key, so consecutive calls almost never hit; filter on
  `'@EffectiveTo': sentinel` instead for a cacheable "current" read.

## Related documentation

- [Audit tables](NORM-Audit.md): the alternative history strategy;
  shares the same `EffectiveFrom`/`EffectiveTo`/`@AsOf` mechanics but
  keeps the source table's normal write semantics.
- [Read caching](NORM-Caching.md): `cache` on a temporal table, and the
  `@AsOf` cache-key caveat above.
- [Migrations](NORM-Migrations.md): a temporal table migrates as an
  ordinary TABLE; `EffectiveFrom`/`EffectiveTo` are physical columns
  diffed like any other.
- [Schema definition](NORM-Schema.md): columns, entities, and the
  `temporal` option in context.
- [Dates and time zones](NORM-Dates.md): how the period columns and
  every other date are stored.

---

[← Back to NORM](../README.md)
