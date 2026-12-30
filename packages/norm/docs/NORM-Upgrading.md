# Upgrade notes

Changes that alter what an existing app stores, reads or matches when it
moves to a newer norm. A change that only adds an API is not listed; the
changelog has those.

## Table of Contents

- [1.21.0](#1210)
  - [An encrypted column refuses its own ciphertext](#an-encrypted-column-refuses-its-own-ciphertext)
  - [An error on an encrypted column does not quote the value](#an-error-on-an-encrypted-column-does-not-quote-the-value)
- [1.19.0](#1190)
  - [The audit replica's version key is `_auditId`](#the-audit-replicas-version-key-is-_auditid)
- [1.17.0](#1170)
  - [A `rotateKey` dry run with `skipUndecryptable` decrypts](#a-rotatekey-dry-run-with-skipundecryptable-decrypts)
  - [`verify()` checks primary keys and foreign-key actions](#verify-checks-primary-keys-and-foreign-key-actions)
  - [An upsert's foreign-key action reaches the audit replica](#an-upserts-foreign-key-action-reaches-the-audit-replica)
  - [A MariaDB binary column reads as a plain `Uint8Array`](#a-mariadb-binary-column-reads-as-a-plain-uint8array)
  - [PostgreSQL refuses a cascading truncate that reaches a temporal table](#postgresql-refuses-a-cascading-truncate-that-reaches-a-temporal-table)
  - [A SQLite truncate mirrors the audited rows its foreign keys change](#a-sqlite-truncate-mirrors-the-audited-rows-its-foreign-keys-change)
  - [A bare `null` on a related primary key matches the rows with no related row](#a-bare-null-on-a-related-primary-key-matches-the-rows-with-no-related-row)
  - [A migrator without an advisory lock also locks a row in the database](#a-migrator-without-an-advisory-lock-also-locks-a-row-in-the-database)
  - [`rollback()` reads the applied head inside its locks and refuses drift](#rollback-reads-the-applied-head-inside-its-locks-and-refuses-drift)
  - [`advisoryLockHeld()` answers for each holder of a key](#advisorylockheld-answers-for-each-holder-of-a-key)
  - [A `cuid2()` or `objectId()` column loads on Workers](#a-cuid2-or-objectid-column-loads-on-workers)
  - [A temporal `unique` with `EffectiveTo` is accepted again](#a-temporal-unique-with-effectiveto-is-accepted-again)
  - [An `insertOnly()` column is not stamped by `defaultOnUpdate()`](#an-insertonly-column-is-not-stamped-by-defaultonupdate)
  - [A definition mistake throws `NormDefinitionError`](#a-definition-mistake-throws-normdefinitionerror)
  - [A JSON list through a to-many relation is met by one related row](#a-json-list-through-a-to-many-relation-is-met-by-one-related-row)
  - [Audit tells timestamp keys apart to the millisecond](#audit-tells-timestamp-keys-apart-to-the-millisecond)
  - [An audited update that sets the key from an expression is refused](#an-audited-update-that-sets-the-key-from-an-expression-is-refused)
  - [A SQLite rebuild runs after the version's other table changes](#a-sqlite-rebuild-runs-after-the-versions-other-table-changes)
  - [`status()` and `plan()` create no history table](#status-and-plan-create-no-history-table)
  - [On a one-connection pool a second advisory-lock caller waits](#on-a-one-connection-pool-a-second-advisory-lock-caller-waits)
  - [The JSON-text repair query runs on MySQL](#the-json-text-repair-query-runs-on-mysql)
- [1.16.0](#1160)
  - [A database migrated by 1.15 or earlier is not repaired](#a-database-migrated-by-115-or-earlier-is-not-repaired)
  - [A number enum with a fraction is stored as DOUBLE](#a-number-enum-with-a-fraction-is-stored-as-double)
  - [A Postgres decimal column keeps every digit and reads as a number](#a-postgres-decimal-column-keeps-every-digit-and-reads-as-a-number)
  - [A NOT NULL column with no value fails before the insert](#a-not-null-column-with-no-value-fails-before-the-insert)
  - [Bytes written to MariaDB as JSON text](#bytes-written-to-mariadb-as-json-text)
  - [A MongoDB binary column reads as a `Uint8Array`](#a-mongodb-binary-column-reads-as-a-uint8array)
  - [A binary column in a relation reads as a `Uint8Array`](#a-binary-column-in-a-relation-reads-as-a-uint8array)
  - [A MariaDB `bit()` column reads as a number](#a-mariadb-bit-column-reads-as-a-number)
  - [A Postgres bit column is a SMALLINT](#a-postgres-bit-column-is-a-smallint)
  - [A default takes `beforeWrite` before its guard](#a-default-takes-beforewrite-before-its-guard)
- [1.13.0](#1130)
  - [A Postgres session runs in UTC](#a-postgres-session-runs-in-utc)
  - [MariaDB dates are written and read in UTC](#mariadb-dates-are-written-and-read-in-utc)
  - [`date()` holds the UTC day on SQLite and MongoDB](#date-holds-the-utc-day-on-sqlite-and-mongodb)
  - [`time()` reads a string](#time-reads-a-string)
  - [A date-time string with no offset is UTC](#a-date-time-string-with-no-offset-is-utc)
  - [A date no calendar has is refused](#a-date-no-calendar-has-is-refused)
  - [An insert default that reads a column is refused](#an-insert-default-that-reads-a-column-is-refused)
  - [An `updateOnConflict` column a row does not pass is refused](#an-updateonconflict-column-a-row-does-not-pass-is-refused)
  - [Date text that is not ISO 8601 is refused](#date-text-that-is-not-iso-8601-is-refused)
  - [A MongoDB comparison never matches NULL](#a-mongodb-comparison-never-matches-null)
  - [A MongoDB row reads `null` for a field its document lacks](#a-mongodb-row-reads-null-for-a-field-its-document-lacks)
  - [`DATE_DIFF` counts complete units and returns a number](#date_diff-counts-complete-units-and-returns-a-number)
  - [A MongoDB filter through a NULL-safe relation is met by one row](#a-mongodb-filter-through-a-null-safe-relation-is-met-by-one-row)
  - [A relation projection without the primary key keeps rows apart](#a-relation-projection-without-the-primary-key-keeps-rows-apart)
  - [A to-one relation that can match several rows returns each row once](#a-to-one-relation-that-can-match-several-rows-returns-each-row-once)
  - [A matched relation row whose projected columns are all NULL is kept](#a-matched-relation-row-whose-projected-columns-are-all-null-is-kept)

## 1.21.0

### An encrypted column refuses its own ciphertext

Writing back a row that was read with `decrypt: false` used to encrypt the
ciphertext a second time, and the column then read back as ciphertext.
`insert`, `update` and `upsert` now throw a `NormValidationError` when the
text carries the key-id of the instance's `secret`. Read the row decrypted
before you write it back. Rows stored this way earlier are not changed.

### An error on an encrypted column does not quote the value

A `NormValidationError` on an encrypted column used to repeat text of the
wrong type, as in `Cannot coerce "4111..." to number`. It now reads
`Cannot coerce "[redacted string, length 16]" to number`, and `error.cause`
is `undefined`. Code that reads the `GuardianError` from `cause` keeps it
for a payload whose failures are all on other columns.

## 1.19.0

### The audit replica's version key is `_auditId`

An [audit replica](NORM-Audit.md)'s primary key column was `auditId`
and is now `_auditId`, so a source column named `auditId` is mirrored
like any other column. A source column named `_auditId` is refused with
`INVALID_COLUMN`.

The next `snapshot()` writes a new version. On PostgreSQL, MariaDB,
MySQL and SQLite its plan renames the column on each audit replica, and
the primary key moves with it. No row is copied or dropped:

```sql ignore
ALTER TABLE "user_audit" RENAME COLUMN "auditId" TO "_auditId";
```

Rows read from `db.repo('UserAudit')` carry `_auditId` instead of
`auditId`. TypeScript reports `row.auditId` and a filter on `@auditId`
as errors. Raw SQL that names the replica's `auditId` must name
`_auditId`.

On MongoDB the plan rebuilds each audit collection instead, as for any
primary-key change there. The rebuild copies every document with its
`auditId` value under `_auditId`, so every version is kept. Each copied
document gets a new `_id`.

A source table that declares its own `auditId` column needs care. The
previous release wrote that column's value into the replica's version
key, so the replica's `auditId` column holds the source's values, and
an update that kept the value failed with a duplicate key. norm keeps
that column as the replica's `auditId` and adds `_auditId` as a new
primary key. That is a primary-key change, so the replica is rebuilt on
every dialect. The rebuild has no value for `_auditId` on existing
rows, so on a populated replica it fails, and the plan's warnings say
so. The version stays unapplied, and what the failed run leaves depends
on the engine:

- PostgreSQL and SQLite roll it back. The replica is unchanged.
- MariaDB and MySQL keep the original table, with every row, as
  `<table>__pre_migrate`, next to an empty new `<table>`. The original
  has lost its unique index on the source key and `EffectiveTo`.
- MongoDB keeps the original collection as `<table>__pre_migrate`, next
  to a new `<table>` holding one document.

To undo a failed run on MariaDB or MySQL, drop the new table, rename
`<table>__pre_migrate` back, and recreate the unique index, here for an
entity `owned` keyed on `Id`:

```sql ignore
DROP TABLE owned_audit;
RENAME TABLE owned_audit__pre_migrate TO owned_audit;
CREATE UNIQUE INDEX ux_owned_audit_owned_audit_current
  ON owned_audit (Id, EffectiveTo);
```

On MongoDB, drop the new collection and rename
`<table>__pre_migrate` back.

To keep such a replica's rows, copy them aside, let norm drop the
replica and create it again, and copy them back with each row's old key
as its `_auditId`. Start with no unapplied version: delete the snapshot
file of a version that was written but not applied, or that a failed
run left.

1. Copy the replica aside:
   `CREATE TABLE owned_audit_hold AS SELECT * FROM owned_audit;`
2. Remove `audit` from the entity, then `snapshot()` and
   `apply({ allowDrop: true })` with no other change pending. This drops
   the replica.
3. Put `audit` back, then `snapshot()` and `apply()`. This creates the
   replica with `_auditId`.
4. Copy the rows back, listing every column of the replica, and drop
   the copy:

```sql ignore
INSERT INTO owned_audit (_auditId, auditId, Id, Name, EffectiveFrom, EffectiveTo)
  SELECT auditId, auditId, Id, Name, EffectiveFrom, EffectiveTo FROM owned_audit_hold;
DROP TABLE owned_audit_hold;
```

On MongoDB, copy the collection aside with an `$out` stage in step 1,
and in step 4 copy it back with a `$project` that sets `_auditId` to
`'$auditId'` and drops `_id`, followed by a `$merge` into the replica.

## 1.17.0

### A `rotateKey` dry run with `skipUndecryptable` decrypts

In 1.16 a `rotateKey()` dry run decrypted nothing, so with
`skipUndecryptable: true` it reported no undecryptable cells and counted
every cell as one to rotate. It now decrypts each cell the real run
would, still writing nothing, and reports the same `undecryptable`
entries and counts as the real run. Such a preview takes as long as the
real run's decrypts. A dry run without `skipUndecryptable` is unchanged.

### `verify()` checks primary keys and foreign-key actions

`verify()` now compares each table's primary key, in key order, and the
`ON DELETE` and `ON UPDATE` actions of each foreign key, on PostgreSQL,
MariaDB and SQLite. On MongoDB it compares the keys of the `_pk` index.
A database that reported nothing can now report a `primaryKey` finding,
or a `foreignKey` finding whose `expected` and `actual` name the
actions. An action the snapshot leaves out is compared as the engine's
own default: `RESTRICT` or `NO ACTION` on MariaDB and MySQL, `NO ACTION`
elsewhere. `notChecked` no longer lists either. Code that switches over a finding's `object`
meets a new value, `primaryKey`.

### An upsert's foreign-key action reaches the audit replica

An `upsert()` whose conflict update sets a column that a foreign key
with `onUpdate: 'CASCADE'` or `'SET_NULL'` references now mirrors each
audited row the database changes through that key, as `update()` does:
the row's open version closes and a version with its new state opens.
Before, those rows kept their old version open. Such an upsert reads
the affected rows before and after the write, and on a
transaction-capable engine runs in one transaction.

### A MariaDB binary column reads as a plain `Uint8Array`

A `blob()`, `binary()` or `varbinary()` column on MariaDB read as the
connector's Node `Buffer` in a row and in a write's returned rows, but as
a plain `Uint8Array` through a relation. It now reads as a plain
`Uint8Array` everywhere, as on every other engine. The bytes are the
same. A `Buffer` method such as `.toString('hex')` is gone, `toString()`
returns the bytes as numbers, such as `'1,2,3'`, and `JSON.stringify` writes
`{"0":1,"1":2,"2":3}` instead of `{"type":"Buffer","data":[1,2,3]}`.
Decode text with a `TextDecoder`.

### PostgreSQL refuses a cascading truncate that reaches a temporal table

On PostgreSQL, `truncate({ cascade: true })` ran `TRUNCATE … CASCADE`
when a `temporal` table of the schema referenced the table, and so
erased that table's history. It now fails with `NormUnsupportedError`
before anything is removed, as on every other engine, since a temporal
table's history is never bulk-erased. To empty the tables anyway, run
`TRUNCATE … CASCADE` through `db.raw()`.

### A SQLite truncate mirrors the audited rows its foreign keys change

Without `cascade`, SQLite empties the table with `DELETE`, which runs
the referencing tables' `ON DELETE` actions. An audited row that such an
action removed kept its version open in the replica, and a row whose
key was set to NULL kept its old version. Each is now mirrored as
`delete()` mirrors it: the removed row's version is closed, and the
changed row gets a new version. Versions an earlier truncate left open
stay open.

### A bare `null` on a related primary key matches the rows with no related row

Through a relation that runs as an `EXISTS` subquery, a filter such as
`{ '@Items.@id': null }` asked for a related row whose primary key is
NULL and returned no rows. It now reads as `{ $null: true }` and returns
the rows with no related row, as a joined relation does. Typed filters
take no bare `null`, so only untyped callers see the change.

### A migrator without an advisory lock also locks a row in the database

On SQLite, Turso, D1, Neon and MongoDB, `apply()` and `rollback()` of a
Migrator built with `dir` now take the row in `_norm_migration_lock`
beside `migrator.lock`, and a Migrator built with `source` on MongoDB
takes it by default. Migrators on different hosts, or with their own
migrations folders, wait for each other instead of running at once. The
table, a collection on MongoDB, is created by the first run. A row left
by a process that was killed is reclaimed once it is older than
`lockStaleMs` (15 minutes by default); until then another run fails
with `LOCK_TIMEOUT`, where before a host with no `migrator.lock` of its
own went ahead. `new TableLock(db)` no longer throws on MongoDB.

### `rollback()` reads the applied head inside its locks and refuses drift

`rollback()` read the applied head before it took its locks, and never
checked the snapshots it diffs against. It now reads the head once the
locks are held, so it reverts a version another migrator applied while
it waited. Before running anything it refuses with `DRIFT` when one of
those snapshots no longer hashes to its own `hash` field or to its
recorded hash, and with `MISSING_SNAPSHOT` when one is gone, where
before it reverted the versions above the missing one first. A missing
target snapshot is refused too: before, the last version was reverted
against an earlier snapshot, or none, which dropped tables the target
has while the history said the target was applied.

### `advisoryLockHeld()` answers for each holder of a key

For a direct caller of `executor.withAdvisoryLock`: when a second
caller holds the same key, the first one's exit no longer makes
`advisoryLockHeld()` report the second one's lock gone. `fn` now
receives the lock's connection id; pass it to `advisoryLockHeld()` to
ask about that call's own lock, which the Migrator does.

### A `cuid2()` or `objectId()` column loads on Workers

1.16.0 drew a cuid2 id when a `Column.cuid2()` column was defined, to
check its length, and `Column.objectId()` drew its machine id there.
Cloudflare Workers refuse random values at global scope, so a schema
module with either column failed to load on Workers. `cuid2()` now
checks the length without drawing, and `objectId()` makes its generator
on the first insert.

### A temporal `unique` with `EffectiveTo` is accepted again

1.16.0 refused every `unique` on a temporal table. A unique that
includes the table's `EffectiveTo` column holds one current version per
value, as it did in 1.15, and `Entity()` accepts it again. A unique
without it is still refused with `INVALID_INDEX`; see
[Temporal](NORM-Temporal.md#defining-one).

### An `insertOnly()` column is not stamped by `defaultOnUpdate()`

1.15 stamped an `.insertOnly()` column that also declared
`.defaultOnUpdate()` on every update, and 1.16.0 refused the pair with
`INVALID_COLUMN`. `Entity()` now accepts it and drops the update
default, so an update leaves the column as it is. `norm.use()` emits a
`warning` event with the code `update-default-ignored` for each such
column.

To keep a column out of update payloads and still stamp it on every
update, drop `.insertOnly()` and leave the column out of the entity's
`update` pick-list:

```typescript
import { Column, Entity } from '@tundralibs/norm';

const Posts = Entity('posts', {
  id: Column.integer(),
  title: Column.varchar(80),
  touchedAt: Column.timestamp().defaultOnUpdate(() => new Date()),
}, { pk: ['id'], update: ['title'] });
```

### A definition mistake throws `NormDefinitionError`

A builder call the column kind refuses, such as `.guard()` twice,
`.encrypt().encrypt()` or `.default()` on a `mask`, threw a plain
`Error`, and so did an `Entity()` or `Schema()` option that cannot work,
such as an empty name, an encrypted `temporal.key` or `temporal`
together with `audit`. Each now throws `NormDefinitionError` with the
code `INVALID_COLUMN`, `INVALID_INDEX`, `INVALID_ENTITY` or
`DUPLICATE_ENTITY`; see
[Definition and registry codes](NORM-Errors.md#definition-and-registry-codes).
The old text is the issue's message, so `error.message` reads
`Invalid model definition (1 issue):` and then
`<model>.<path>: <old text>`. A check that the message contains the old
text still matches.

`memorySource()` threw a `TypeError` for a snapshot key that is not a
positive integer. It now throws `NormMigrationError` with the code
`INVALID_SOURCE` and the same message, so a `catch` that tests for
`TypeError` no longer matches it.

### A JSON list through a to-many relation is met by one related row

A filter through a relation the read does not project runs as an EXISTS
subquery. A `$in`, `$nin` or list of JSON objects in it, such as
`{ '@Items.@id': 2, '@Items.@meta': { $in: [{ a: 1 }] } }`, became a
subquery of its own, so two different related rows could meet the
filter. One related row must now meet the list and the relation's other
conditions together, and such a filter returns fewer rows than before.
A filter on a keyed digest in the `legacyHashes` window changes the same
way.

### Audit tells timestamp keys apart to the millisecond

When a foreign-key action deleted or changed rows of an audited table,
norm matched those rows by their primary key as text, which drops a
timestamp's milliseconds. Two rows whose keys were less than a second
apart were taken for one, so a cascading delete on Postgres or MariaDB
left one of their replica versions open. Each row's version is now
closed. A version an earlier release left open stays open.

### An audited update that sets the key from an expression is refused

An `update()` on an audited entity that sets a primary-key column from
an expression, such as `{ id: { $$_expression: 'ADD', args: ['@id', 100] } }`,
ran, but the replica did not follow the key change: the old key's
version stayed open. It now throws a `NormQueryError` with code
`AUDIT_KEY_EXPRESSION` before any write. A key set to bytes or to a
`LITERAL` had the same gap; it is now mirrored like any other value, so
the old key's version closes and the new key's opens.

### A SQLite rebuild runs after the version's other table changes

On SQLite, Turso and D1, a version that rebuilds one table and changes
another now runs the rebuild after the other table's statements, such
as an added column or an index change. Before, a rebuild could run
first. On Turso and D1 that failed with `foreign key mismatch` when the
rebuilt table gained a foreign key to a column made `unique` in the
same version. It failed after the table was renamed aside, so
`<name>__pre_migrate` holds every row. Before applying again, put the
table back and drop the version's checkpoint, if it has one. `orders`
and version `2` are placeholders:

```sql
DROP TABLE "orders";
ALTER TABLE "orders__pre_migrate" RENAME TO "orders";
DELETE FROM _norm_migration_progress WHERE version = 2;
```

Versions already applied are not affected. A pending version with such
a plan has a new plan hash:

- A `.sqlite.sql` plan artifact stored for it fails with
  `PLAN_HASH_MISMATCH`. Run `renderPlans()` and review the new file.
- On Turso and D1, a version that failed partway under the old plan
  refuses with `PLAN_CHANGED`. Reconcile the schema by hand, then
  delete its row from `_norm_migration_progress`.

### `status()` and `plan()` create no history table

`status()`, `plan()` and `apply({ dryRun: true })` created
`_norm_migrations` when it was missing. They now read a missing table
as version 0, as `verify()` does. `apply()` still creates it.

### On a one-connection pool a second advisory-lock caller waits

On PostgreSQL and MariaDB with `pool.max: 1`, the server lets the one
connection take an advisory lock it already holds, so two
`withAdvisoryLock` calls on that connection with the same key both ran,
even from two `Norm` instances given one engine. Two
`apply()` or `rollback()` calls of Migrators built with `source` and no
`lock` could therefore migrate at once. The second caller now waits
for the first to leave and fails with `NormAdvisoryLockError`, which
the Migrator reports as `LOCK_TIMEOUT`, when `timeoutMs` runs out.

### The JSON-text repair query runs on MySQL

The queries in
[Bytes written to MariaDB as JSON text](#bytes-written-to-mariadb-as-json-text)
failed on MySQL with `ERROR 3995`, which refuses to match stored bytes
against a text pattern. They now read the bytes as `latin1` and run on
MySQL 8.0 and later as well as on MariaDB.

## 1.16.0

### A database migrated by 1.15 or earlier is not repaired

Several migration fixes in 1.16 change the statements a migration runs.
None of them changes a database that 1.15 or earlier already migrated:
its applied snapshots are the same, so nothing is planned for it. Check
each such database once for the cases below. The table, view and
constraint names in the examples are placeholders.

[`Migrator.verify()`](NORM-Migrations.md#verify) reports the leftover
views, foreign keys, MongoDB collections and MongoDB unique indexes
below, each tagged with its case in `leftover`. It changes nothing, and
it does not find rounded rows, binary values stored as JSON text, `BIT`
columns, checkpoints, plan files or MongoDB document fields.

#### A view whose `materialized` flag changed is still its old kind

PostgreSQL only; every other engine creates a plain view for either
value. 1.15 recorded the version that changed the flag and ran nothing,
so the view is the kind it was first created as. The next version that
changes the view fails, for example with
`"daily" is not a materialized view`, and stays pending.

```sql
-- 'v' is a plain view, 'm' a materialized one
SELECT relname, relkind FROM pg_class WHERE relkind IN ('v', 'm');
```

Run the two statements 1.16 plans for the version that changed the
flag. `renderPlans()` writes them to that version's `.postgres.sql`:

```sql
DROP VIEW IF EXISTS "daily";
CREATE MATERIALIZED VIEW IF NOT EXISTS "daily" AS SELECT …;
```

Where a later version has already failed on the view, the drop alone is
enough: applying that version creates the view.

#### A view whose name or `dbSchema` changed is still under its old name

Every engine. 1.15 recorded the version and ran nothing, so the view the
entity names does not exist. A read of it fails with `TABLE_NOT_FOUND`,
and on MongoDB finds nothing. The next version that changes the view creates it
under the new name and leaves the old one in place. Drop the old view
and create the new one with the statements 1.16 plans for the version
that renamed or moved it, which `renderPlans()` writes to that version's
`.sql` file. On MongoDB, drop the old view and create the new one with
`db.createView()`.

#### A renamed table's foreign keys carry the old table's name

PostgreSQL and MariaDB. A constraint is named `fk_<table>_<alias>`, and
both engines keep that name when the table is renamed. After a rename
from `folks` to `people` under 1.15, the table `people` holds
`fk_folks_Parent`. A later version that drops or changes that key looks
for `fk_people_Parent`, fails with "constraint does not exist"
(PostgreSQL) or "Can't DROP FOREIGN KEY" (MariaDB), and stays pending.
SQLite never addresses a constraint by name and needs nothing.

```sql
-- PostgreSQL
SELECT conrelid::regclass, conname FROM pg_constraint WHERE contype = 'f';
-- MariaDB
SELECT TABLE_NAME, CONSTRAINT_NAME FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE();
```

Rename each constraint whose name does not start with `fk_<its table>_`.
MariaDB has no rename, so drop and add it in one statement, with the
key's `ON DELETE` and `ON UPDATE` if it declares them:

```sql
-- PostgreSQL
ALTER TABLE people RENAME CONSTRAINT "fk_folks_Parent" TO "fk_people_Parent";
-- MariaDB
ALTER TABLE people DROP FOREIGN KEY fk_folks_Parent,
  ADD CONSTRAINT fk_people_Parent FOREIGN KEY (baseId) REFERENCES base (id);
```

#### A foreign key to a view, or to columns that are not unique

Such a key is a relation only: no engine can hold it as a constraint,
and a migration now creates none (see
[Referential actions](NORM-Schema.md#referential-actions)).
What 1.15 left depends on the engine:

| Engine     | What 1.15 left                                                                                                                                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite     | The constraint. Every insert or delete in the table, and every update of the key's columns, fails with `foreign key mismatch`. For a key to columns that are not unique, so does every delete in the target table and every update of the target columns. Other updates, and inserts into the target, pass. |
| MariaDB    | For a key to columns that are not unique but carry an index: the constraint, still enforced. Removing the relation plans no statement, and dropping the target table fails.                                                                                                                                 |
| MariaDB    | For any other such key: the version failed at that statement. See [a checkpoint](#a-checkpoint-of-a-version-that-failed-halfway).                                                                                                                                                                           |
| PostgreSQL | Nothing. The version was refused and rolled back, and now applies.                                                                                                                                                                                                                                          |

On MariaDB, drop the constraint:

```sql
ALTER TABLE books DROP FOREIGN KEY fk_books_Shelf;
```

SQLite cannot drop a constraint, so rebuild the table without it. A
version that changes the type or the nullability of any of its columns
does that. By hand, follow SQLite's
[procedure for other schema changes](https://www.sqlite.org/lang_altertable.html#otheralter):
with `PRAGMA foreign_keys = OFF`, create the table again under a new name
without the constraint, copy the rows, drop the old table, rename the
new one, and create its indexes again.

#### SQLite: a rebuilt table left foreign keys pointing at `__pre_migrate`

When 1.15 rebuilt a table that other tables reference, SQLite re-pointed
their foreign keys at the copy it set aside, `<table>__pre_migrate`, and
the copy was then dropped. Every insert into such a referencing table
fails with `no such table: main.<table>__pre_migrate`. Rows the drop
removed through `ON DELETE CASCADE` are gone.

```sql
SELECT name FROM sqlite_master WHERE instr(sql, '__pre_migrate') > 0;
```

Rebuild each table listed, as above: the rebuilt table references the
real table again.

#### MariaDB: a foreign key into the default schema may point at another database

A table with a `dbSchema` that references a table without one. Where
the `dbSchema` database also held a table of the referenced name, 1.15
bound the constraint to that table instead of the one in the
connection's database. Where it did not, the version failed, and
applying it again now completes it.

```sql
SELECT CONSTRAINT_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, UNIQUE_CONSTRAINT_SCHEMA
FROM information_schema.REFERENTIAL_CONSTRAINTS;
```

Where `UNIQUE_CONSTRAINT_SCHEMA` is not the connection's database for a
key whose target has no `dbSchema`, drop the constraint and add it again
with that database named, as norm now does
([MariaDB: a foreign key into the default schema](NORM-Migrations.md#mariadb-a-foreign-key-into-the-default-schema)):

```sql
ALTER TABLE sales.orders DROP FOREIGN KEY fk_orders_User,
  ADD CONSTRAINT fk_orders_User FOREIGN KEY (userId) REFERENCES app.users (id);
```

#### MongoDB: a unique index over a nullable column counts a missing value

A `unique` group with a `.nullable()` column was created as a plain
unique index, which counts a missing or `null` field as a value: a
second document without one fails with `DUPLICATE_KEY`, and a version
that adds the group to a collection holding two such documents fails on
every retry. 1.16 creates it as a partial index over the documents that
hold a value, as a SQL engine lets in any number of rows with NULL, and
beside it a plain `ul_` index on the same columns for lookups by value.
An index 1.15 created keeps its shape and gets no lookup index. A
version that failed adding one is planned again with both; where it
left a checkpoint, see
[below](#a-checkpoint-of-a-version-that-failed-halfway).
`Migrator.verify()` reports each index left plain as `differs`, and
each lookup index missing as `missing`, both tagged `NULLABLE_UNIQUE`.

Drop the unique index and create it again in `mongosh`, with a `$type`
condition on each nullable column of the group only, then create the
lookup index, unless the entity declares an `index` on exactly those
columns. Uniqueness is not checked between the first two commands:

```js
db.people.dropIndex('ux_people_email');
db.people.createIndex({ email: 1 }, {
  unique: true,
  name: 'ux_people_email',
  partialFilterExpression: {
    email: {
      $type: [
        'double',
        'string',
        'object',
        'array',
        'binData',
        'objectId',
        'bool',
        'date',
        'regex',
        'dbPointer',
        'javascript',
        'symbol',
        'javascriptWithScope',
        'int',
        'timestamp',
        'long',
        'decimal',
        'minKey',
        'maxKey',
      ],
    },
  },
});
db.people.createIndex({ email: 1 }, { name: 'ul_people_email' });
```

The list is every BSON type but `null` and `undefined`, in this order:
`verify()` compares the filter exactly.

#### A checkpoint of a version that failed halfway

MariaDB, MongoDB, Neon, Turso and D1 keep a checkpoint in
`_norm_migration_progress` for a version that failed partway. Several of
the fixes make 1.16 plan such a version differently, so `apply()`
refuses it with `PLAN_CHANGED`. The statements of that version that ran
before the failure stay applied. Its creates are written with
`IF NOT EXISTS` and pass a second time; compare every other statement of
the plan, which `apply({ dryRun: true })` lists, with the database, then
delete the row and apply:

```sql
DELETE FROM _norm_migration_progress WHERE version = 1;
```

Where 1.16 plans the version the same way, the checkpoint is honoured.
1.15 counted whole actions, where 1.16 counts statements, so the retry
starts at the first statement of the action that was interrupted. If
that action had several statements and some of them had already run,
the database refuses the repeated one; undo those statements by hand
and apply again.

#### MongoDB: a renamed column's values are still under the old field

Up to 1.15 a column rename changed no document on MongoDB: every
document kept the value under the old field, so the column reads
`null`. Where the column has a unique index and the collection two or
more documents, the version failed with `DUPLICATE_KEY` and is still
pending, with a checkpoint past the rename, so applying it again fails
the same way. `verify()` does not report either case: on MongoDB it
checks collection and index names, not document fields.

```js
// mongosh: documents that still have the old field
db.users.countDocuments({ displayName: { $exists: true } });
```

Rename the field in every document, then apply again where the version
is pending:

```js
db.users.updateMany({}, { $rename: { displayName: 'fullName' } });
```

A later rebuild of the collection copies only the declared columns, so
after one the values left under the old field are gone for good.

#### A stored plan artifact of a pending version

A `.sql` artifact rendered by 1.15 for a version not yet applied is
refused with `PLAN_HASH_MISMATCH` where 1.16 plans that version
differently. Run `renderPlans()`, review the new statements, then apply.

One such version rebuilds a table with a foreign key to its own primary
key. On Postgres and MariaDB, 1.16 adds that key after the copy, with
`ALTER TABLE … ADD CONSTRAINT` before the aside table is dropped, where
1.15 put it inside the `CREATE TABLE`.

#### A view snapshot with a `Date`

The drift hash is now taken over the snapshot's JSON form, so what is
written always verifies. Versions up to 1.15 hashed the snapshot in
memory instead. The two agree except for a VIEW whose `query` holds a
`Date` (the file stores its ISO string) or a key whose value is
`undefined` (the file drops it). A snapshot written by those versions
with such a view reports `DRIFT` once: nobody edited it, but its content
never hashed to the stored value. Check with version control that the
file is unchanged, then repair the stored hash in its two places. First
the file:

```typescript
import { dirSource, snapshotHash } from '@tundralibs/norm/migrations';

const version = 3; // the version the DRIFT error names
const source = dirSource('./migrations');
const snap = await source.snapshot(version);
const hash = snapshotHash(snap.entities);
await source.writeSnapshot(version, { ...snap, hash });
console.log(hash);
```

Then, if that version is applied, set the same value in the `hash`
column of its `_norm_migrations` row (on MongoDB, the `hash` field of
the document with that `version`):

```sql
UPDATE _norm_migrations SET hash = '<printed hash>' WHERE version = 3;
```

A pending snapshot of that kind is refused the same way, and the
file step alone repairs it.

There is no Migrator command for this. Do it only for this case: for
any other drift, restore the file from version control.

#### Other changes that need a manual step

- MongoDB: an entity with a `dbSchema` now reads and writes the
  collection `<dbSchema>_<name>`, so a read finds none of the documents
  an earlier version wrote. Rename the collection once, for example
  `db.Account.renameCollection('UserGroup_Account')`; see
  [SQLite `dbSchema` is a physical name prefix](NORM-Migrations.md#sqlite-dbschema-is-a-physical-name-prefix).
- A number enum with a fraction: the next section.
- MariaDB binary values written as JSON text:
  [Bytes written to MariaDB as JSON text](#bytes-written-to-mariadb-as-json-text).

`Entity()` now throws `NormDefinitionError` for a definition that could
never work, where 1.15 accepted it and failed later or did nothing: an
index on an encrypted column, `SET_NULL` on a NOT NULL key column, and
the other cases 1.15 accepted under `INVALID_COLUMN`, `INVALID_FK` and
`INVALID_INDEX` in
[Definition and registry codes](NORM-Errors.md#definition-and-registry-codes).
Fix such a definition before you deploy 1.16. 1.16.0 also refused two
definitions that worked in 1.15: a temporal `unique` that includes
`EffectiveTo`, and `.insertOnly()` with `.defaultOnUpdate()`. 1.17.0
accepts both; see [1.17.0](#1170).

### A number enum with a fraction is stored as DOUBLE

`Column.enum([1.5, 2.5])` created an INTEGER column. It now creates
DOUBLE, so the next snapshot shows a type change and its migration
changes the column's type.

Rows written before the migration were rounded by two engines:

| Engine     | `1.5` was stored as | `2.5` was stored as |
| ---------- | ------------------- | ------------------- |
| PostgreSQL | `2`                 | `2`                 |
| MariaDB    | `2`                 | `3`                 |

SQLite and MongoDB stored the values as written and need nothing.

The migration changes the type and leaves those rows as they are. norm
cannot restore them, because the fraction was never stored. `find()`
returns such a row with the rounded number, which is outside the enum,
and a filter on an enum value does not match it. Rows written after the
migration are exact.

After the migration, list the rows whose value is outside the enum, here
for a table `rates` and its column `Rate` (MariaDB quotes the column
with backticks):

```sql
SELECT * FROM rates WHERE "Rate" NOT IN (1.5, 2.5);
```

Then correct each with an `UPDATE`. On MariaDB the stored number tells
the two apart in this example (`2` was `1.5`, `3` was `2.5`). On
PostgreSQL both are `2`, so the value has to come from another record of
what was written.

### A Postgres decimal column keeps every digit and reads as a number

PostgreSQL only. A `decimal()` or `numeric()` column read as the
driver's decimal text, a string such as `'0.100000'`, though the column
declares `number`. It now reads as a `number` in a row's own columns and
in a write's returned rows, as on every other engine. Code that parsed
the string, or compared it with another string, gets the number instead.
A stored value of more than 15 significant digits reads as the nearest
double.

The driver sent a JS number with more than 15 significant digits so that
PostgreSQL kept only 15 of them: `1234567890.123456` was stored as
`1234567890.123460`, and a filter, update or upsert by the written value
did not match the row. The Postgres driver now sends such a number
whole. Rows written before keep the rounded value. norm cannot restore
it, because the lost digits were never stored.

An expression in a filter or an `update` payload that takes such a
number as a value now receives it as a `numeric`, with the effects in
[Postgres → Numbers as parameters](../../drivers/engines/postgres/Drivers-Postgres.md#numbers-as-parameters).

### A NOT NULL column with no value fails before the insert

A NOT NULL column outside the `insert` pick-list that no value, insert
default or scope fills now fails `insert()` and `upsert()` with a
`NormValidationError` on every engine, before a query is sent. Earlier
versions sent the row and the database refused it. MongoDB has no NOT
NULL and stored the document without the field: there such an insert or
upsert now throws.

A column the database fills itself (a `DEFAULT` the norm definition
does not declare, or a trigger) worked before when it was outside the
pick-list, and now fails, because norm does not read the database's own
defaults or triggers
([supported structures](../README.md#migrations)). Declare the default
on the column, or make it `.nullable()`. A table the Migrator created is
not affected: its database default comes from the definition.

### Bytes written to MariaDB as JSON text

Up to 1.15, a `blob()`, `binary()` or `varbinary()` value reached MariaDB
as the JSON text of the `Uint8Array`, `{"0":1,"1":2,…}`, because the
MariaDB driver sent only a Node `Buffer` as bytes. A column too narrow for
the text refused the write with `QUERY_EXECUTION_FAILED`; a `blob()` or a
wide enough column stored the text. 1.16 writes the bytes, and leaves the
stored text as it is: `find()` returns the text's bytes, and a filter by
the original value does not match the row. `verify()` does not report
these rows: it checks the database's structure, not its values.

This finds them, here in the column `tag` of the table `files`:

```sql
SELECT id FROM files
WHERE CONVERT(TRIM(TRAILING 0x00 FROM tag) USING latin1)
  REGEXP '^[{]"0":[0-9]{1,3}(,"[0-9]+":[0-9]{1,3})*[}]$';
```

and this writes each one back as its bytes. `JSON_TABLE` needs MariaDB
10.6 or later, or MySQL 8.0. `GROUP_CONCAT` writes two characters per
byte and no more than `group_concat_max_len`, 1 MiB by default on MariaDB
and 1024 bytes on MySQL, so raise it for the session first if a value can
exceed half of that:

```sql
UPDATE files SET tag = (
  SELECT UNHEX(GROUP_CONCAT(LPAD(HEX(j.b), 2, '0') ORDER BY j.i SEPARATOR ''))
  FROM JSON_TABLE(
    CONVERT(TRIM(TRAILING 0x00 FROM tag) USING utf8mb4), '$.*'
    COLUMNS (i FOR ORDINALITY, b INT PATH '$')
  ) AS j
)
WHERE CONVERT(TRIM(TRAILING 0x00 FROM tag) USING latin1)
  REGEXP '^[{]"0":[0-9]{1,3}(,"[0-9]+":[0-9]{1,3})*[}]$';
```

Both match the pattern against the stored bytes read as `latin1`, which
has a character for every byte. MySQL refuses to match the bytes
themselves against a text pattern (`ERROR 3995`). Do not convert them to
`utf8mb4` in the `WHERE`: under the default strict SQL mode the `UPDATE`
then fails with `Invalid utf8mb4 character string` as soon as one row
holds bytes that are not UTF-8. `TRIM` drops the zero bytes a `binary(n)`
column pads the text with.

An empty `Uint8Array` was stored as `{}`, the same two bytes as `0x7B7D`,
so neither query touches it: check such values by hand.

### A MongoDB binary column reads as a `Uint8Array`

A `blob()`, `binary()` or `varbinary()` column on MongoDB read as the
driver's BSON `Binary` object. It now reads as a `Uint8Array`, the type
the column declares and every other engine returns, in a row, in a
relation row and in a write's returned rows. Code that called `Binary`
methods such as `.value()` or `.toString('hex')` on it needs the
`Uint8Array` equivalent. A value stored as another BSON binary subtype,
a UUID among them, reads as its bytes too.

### A binary column in a relation reads as a `Uint8Array`

A `blob()`, `binary()` or `varbinary()` column read through a relation
projection now reads as a `Uint8Array`, as it does in the row itself.
Earlier versions returned the text `\x` and its hex digits on Postgres,
failed the read with `QUERY_EXECUTION_FAILED` on SQLite, and returned the
bytes as text on MariaDB, losing every byte that is not UTF-8. Code that
decoded the Postgres text needs the `Uint8Array` instead. A Postgres
server whose `bytea_output` is `escape` rather than the default `hex`
still returns the text.

### A MariaDB `bit()` column reads as a number

A `bit()` column on MariaDB read as `true` or `false`, the MariaDB
connector's reading of `BIT(1)`. It now reads as `0` or `1`, the
`number` the column declares, in a row, in a relation row and in a
write's returned rows. Code that compares it with `true` or `false`
needs `1` or `0`; a truthiness test reads the same. A relation that
projected a `bit()` column could not be read on MariaDB, whose
`JSON_OBJECT` writes the raw bits, which are not JSON; it now reads the
number.

### A Postgres bit column is a SMALLINT

PostgreSQL only. `bit()` created a `BIT` column, a bit string, so every
insert, update or filter that gave it a number failed: column is of type
bit but expression is of type integer, or operator does not exist: bit =
integer. A table created now has a `SMALLINT` column instead, which takes
and returns the number, as the column declares.

A table migrated earlier keeps its `BIT` column, and the migrator plans
no change for it, because the definition did not change. Through norm
only a `NULL` could be written to it, so convert it by hand:

```sql
ALTER TABLE flags ALTER COLUMN on_off TYPE SMALLINT USING on_off::integer;
```

### A default takes `beforeWrite` before its guard

A literal or generated default, on insert or as a `defaultOnUpdate`, now
takes the steps a written value takes: `beforeWrite`, then the column's
`.guard()` and declared width. Earlier versions ran the guard on the
default first and `beforeWrite` on what it returned, so the guard never
saw the value that was stored.

A column with both a `beforeWrite` and a default is affected when the
two steps give a different result in the other order:

| Column                                                                           | Before        | Now                   |
| -------------------------------------------------------------------------------- | ------------- | --------------------- |
| `.guard()` trims, `beforeWrite` turns spaces into `-`, default `' hello world '` | `hello-world` | `-hello-world-`       |
| `.guard()` allows 6 characters, `beforeWrite` adds `SKU-`, default `'ABCDE'`     | `SKU-ABCDE`   | `NormValidationError` |
| `.guard()` allows at most 5, `beforeWrite` doubles, `defaultOnUpdate(4)`         | `8`           | `NormValidationError` |

The first shape stores a different value for new rows, the one a caller
writing the default would get. The other two now fail `insert()`,
`upsert()` or `update()` with a `NormValidationError` naming the column,
where the stored value breaks the column's own rules: the same error a
caller writing that value gets. Rows written earlier keep the value they
hold. A column whose guard and `beforeWrite` give the same result in
either order, such as a trim with a lower-case, is not affected.

## 1.13.0

norm 1.13.0, with drivers 1.9.0 and oql 1.6.0, makes dates, times and
NULL behave the same on every engine and on every host.
[Dates and time zones](NORM-Dates.md) describes the result. The fixes
below change what an app written against an earlier version sees. Where
the app host and the database both run on UTC, the first, second and
fifth change nothing.

### A Postgres session runs in UTC

The Postgres driver now asks for `TimeZone=UTC` when it connects, so a
database or role set to another zone runs norm's sessions in UTC.
Earlier versions ran them in that zone, and stored and filtered the
wrong day and clock time in `date()`, `datetime()` and `timestamp()`
columns. `timestamptz()` columns are unaffected.

Rows those versions wrote keep that zone's day and clock time, and read
back as before, but a filter now compares them in UTC. With the database
in `Asia/Kolkata`, a `datetime()` written as `2026-11-14T20:00:00Z` was
stored as `2026-11-15 01:30:00`, so
`{ '@starts_at': { $lt: '2026-11-15T00:00:00Z' } }` now misses it.
Convert each `datetime()` and `timestamp()` column once, from the old
zone to UTC:

```sql
UPDATE events
SET starts_at = (starts_at AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'UTC';
```

A `date()` column holds the day in the old zone, and has no time to
convert from.

A pooler that rejects a `TimeZone` startup parameter fails the
connection. `allowNonUtcTimeZone: true` keeps the earlier behaviour, and
[The database session](NORM-Dates.md#the-database-session) shows how to
set the zone on the server where the driver cannot ask for it.

### MariaDB dates are written and read in UTC

Each connection now runs in UTC and sends a `Date` as its UTC clock.
Earlier versions used the server's zone for the session and the app
host's clock for the value. Where either was not UTC, rows those versions
wrote read back shifted, and nothing converts them:
[MariaDB → Type round-trips](../../drivers/engines/maria/Drivers-Maria.md#type-round-trips)
has the detail.

A `datetime()` column written from a host off UTC holds that host's
clock. Convert it once, from the old host's zone to UTC.

### `date()` holds the UTC day on SQLite and MongoDB

Earlier versions stored the full instant there, so one day written at two
times compared unequal. A read returns the day at UTC midnight for old
and new rows alike. An equality filter matches an old row only after the
column is written again.

### `time()` reads a string

A `time()` column reads back as `'HH:MM:SS'` on every engine, and its
TypeScript type is `string`. Earlier versions typed it `Date`: Postgres
and MariaDB returned an Invalid Date, and SQLite and MongoDB returned the
full instant. Code that called a `Date` method on the value no longer
compiles; [Factories](NORM-Schema.md#factories) lists what a write takes.

### A date-time string with no offset is UTC

`'2026-01-15T10:00:00'` written to a `date()`, `datetime()`,
`timestamp()` or `timestamptz()` column, or given to one as a literal
`.default()` or `.defaultOnUpdate()`, is now 10:00 UTC. Earlier
versions let the runtime read it in the host's zone, so a host off UTC
stored a different instant. A string that names an offset, and a `Date`,
are unchanged.

### A date no calendar has is refused

`'2026-02-30'`, `'2026-02-29'` and `'2026-01-15T24:00:00'` name a day or
time no calendar has. Earlier versions let the runtime move them to a
later day, so `'2026-02-30'` was stored, and matched by a filter, as
March 2. Such a string now fails:

| Where                                                                   | Error                                         |
| ----------------------------------------------------------------------- | --------------------------------------------- |
| A write to a `date()`, `datetime()`, `timestamp()` or `timestamptz()`   | `NormValidationError`, with the column's path |
| A filter value on one of those columns, or `@AsOf` on a temporal entity | `NormQueryError` with code `INVALID_DATE`     |
| A supplied `EffectiveFrom` on a temporal entity                         | `NormQueryError` with code `TEMPORAL_PAST`    |
| A literal `.default()` or `.defaultOnUpdate()` on one of those columns  | `NormDefinitionError` from `Entity()`         |

A `Date` is never refused, and a row an earlier version stored keeps the
shifted day. Validate a date that arrives as text before it reaches norm,
or catch the error. A literal default that is not a date at all also
fails `Entity()` now; earlier versions failed each insert that used it.

### An insert default that reads a column is refused

A `.default()` expression that reads a column of the row, such as
`DATE_ADD` of `'@startsOn'`, now fails `Entity()` with
`NormDefinitionError`. Earlier versions accepted the definition, and
every insert that left the column out threw a plain `TypeError`. Compute
the value in a `beforeInsert` hook instead.

### An `updateOnConflict` column a row does not pass is refused

An `upsert()` whose `updateOnConflict` names a column that a row does not
pass now throws `NormQueryError` with code `UPSERT_CONFLICT_KEY`, before
anything is written. On a conflict, earlier versions copied the column's
insert default over the stored value on every engine, or threw a plain
`TypeError` from oql when the column had no default. A `defaultOnUpdate`
column the rows leave out now takes its update default, where earlier
versions wrote its insert default. Pass the column in every row, or leave
it out of `updateOnConflict`.

### Date text that is not ISO 8601 is refused

A write to a `date()`, `datetime()`, `timestamp()` or `timestamptz()`
column now fails validation, with the column's path, for text that is
not an ISO 8601 date or date-time, such as `'Feb 30 2026'`,
`'Jan 15 2026 10:00'` or `'01/15/2026'`. A supplied `EffectiveFrom` in
that form throws a `NormQueryError` with code `TEMPORAL_PAST`. Earlier
versions handed the text to the runtime's `Date` parser, which read it
in the host's zone and moved `'Feb 30 2026'` to March, so the stored
value depended on the host. A column with its own `.guard()` refuses it
before the guard runs, and a literal default in that form fails
`Entity()` with `NormDefinitionError`. A filter value in that form on
one of those columns, or an `@AsOf` in it, throws a `NormQueryError`
with code `INVALID_DATE`, and so does text in the ISO 8601 shape that is
no date, such as `'2026-13-45'`. Earlier versions sent both to the
engine, and the engines disagreed: `'Feb 30 2026'` with `$gte` matched
no rows on SQLite and MongoDB, every row on MariaDB, and failed on
Postgres. A `Date` and `time()` columns are unchanged. Send
`YYYY-MM-DD`, or that with a time and an optional offset, or a `Date`.

### A MongoDB comparison never matches NULL

`$ne` and `$nin` no longer return a document whose field is null or
missing, and two null fields are no longer equal, as on the SQL engines.
To keep those rows, ask for them:
`{ $or: [{ '@status': { $ne: 'BANNED' } }, { '@status': null }] }`.
[NULL in a filter](../../oql/docs/OQL-Compatibility.md#null-in-a-filter)
has the full rule.

### A MongoDB row reads `null` for a field its document lacks

An insert or upsert that leaves out a nullable column still writes no
field for it. A document without a field now reads back with `null` for
that column, top-level and inside relation rows, as does a row an insert
or upsert returns. Earlier versions returned the row without the key. A
filter for `null` matches the document either way.

A row no longer carries the document's `_id` unless the read names it,
and a row an insert or upsert returns carries the declared columns only,
not a field another writer added. Earlier versions returned the
ObjectId `_id` beside the columns.

### `DATE_DIFF` counts complete units and returns a number

Every engine now returns the same whole `number` for the same two dates:
complete units, with a partial unit dropped, and calendar months and
years. What an earlier version returned depended on the engine:

| Engine   | Earlier versions                                                                               |
| -------- | ---------------------------------------------------------------------------------------------- |
| Postgres | Rounded to the nearest unit, counted 30-day months and 365-day years, and returned a `bigint`. |
| MariaDB  | Every `DATE_DIFF` and `DATE_ADD` failed with a syntax error.                                   |
| SQLite   | Counted 30-day months and 365-day years, and could read an exact gap one unit short.           |
| MongoDB  | Counted unit boundaries crossed: 00:59 to 01:01 was one hour.                                  |

Recheck any threshold compared against a `DATE_DIFF`, and drop code that
handles a `bigint` result.
[DATE_DIFF units](../../oql/docs/OQL-Compatibility.md#date_diff-units)
has worked examples.

### A MongoDB filter through a NULL-safe relation is met by one row

A [NULL-safe](NORM-Schema.md#null-safe-keys) to-one relation can match
several rows. When the read filters through one without projecting it,
MongoDB now returns a row only when one related row meets every
condition on that relation, as the SQL engines do. Earlier versions
tested each condition against any matched row there, so
`{ '@Org.@name': 'x', '@Org.@tier': { $gt: 5 } }` returned a row whose
two orgs each met one condition, and `$ne` held only when no matched row
had the value. A relation whose key matches one row at most reads as
before.

### A relation projection without the primary key keeps rows apart

A read that projects a relation but not the entity's primary key, such
as `project: { '@tenant': true, '@Seats': true }`, merged rows whose
projected columns were equal into one row holding all their related
rows. Each row now comes back once with its own related rows, so such a
read can return more rows, and `total` already counted them. An entity
with no primary key, a view, still merges them.

### A to-one relation that can match several rows returns each row once

A belongsTo or hasOne whose join columns on the related entity are
neither its primary key nor one of its `unique` groups, a declared
`reverseCardinality: 'hasOne'` for example, can match several rows. A
filter through such a relation that the read did not project, as in
`{ '@Org.@cap': { $lt: 8 } }`, was joined, so a row came back once for
each related row that passed, and `count()` and `total` counted it as
often. The row now comes back and is counted once, kept when at least
one related row passes. The same holds for such a relation used as a
comparison value, as in `{ '@id': { $lt: '@Seat.@id' } }`: the read
groups by the primary key, and `count()` and `total` count distinct
keys. An `orderBy` through such a relation, as in
`{ '@Org.@cap': 'ASC' }`, repeated rows the same way; each row now comes
back once, placed by its smallest related value for `ASC` and its
largest for `DESC`. On an entity with no primary key the comparison
and the `orderBy` throw `INVALID_PROJECTION`, and with `aggregates`
they throw `AGGREGATE_MISUSE`, where they counted each match as a row.
Beside a projected to-many relation they throw `INVALID_PROJECTION`,
where its list held each related row once per match. On MongoDB a
relation column used as a comparison value throws
`DialectUnsupportedError`, where it compared with the array of related
rows.

### A matched relation row whose projected columns are all NULL is kept

A related row that matched, but held NULL in every column the read
projected from it, was read as no match: a belongsTo or hasOne read
`null`, and a to-many list left the row out. The to-one relation now
reads an object whose values are `null`, and the list keeps the row. No
match still reads `null` and `[]`. Code that took `row.Org === null` to
mean the projected column was NULL must test the column instead.

One case is unchanged: a view, which has no primary key, joined only on
[NULL-safe](NORM-Schema.md#null-safe-keys) pairs, that declares every
column `.nullable()`, when the matched row holds NULL in each column
the read takes from it. A view that declares a column NOT NULL is read
right.

---

[← Back to NORM](../README.md)
