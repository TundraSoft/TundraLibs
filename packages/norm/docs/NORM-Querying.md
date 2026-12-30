# Querying

Read and write data with norm's typed repositories: filters, typed
projections, relations, aggregates, and pagination. Every method on a
repository resolves off your entity declaration, so column names,
operators, projection shapes, and return types are checked at compile
time. A typo is a TypeScript error rather than a runtime surprise.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Table of Contents

- [Setup](#setup)
- [The result envelope](#the-result-envelope)
- [Reading: find, findOne, getByPK, count](#reading-find-findone-getbypk-count)
- [Filters](#filters)
- [Projections](#projections)
- [Relations](#relations)
- [Aggregates](#aggregates)
- [Pagination and totals](#pagination-and-totals)
- [Writes](#writes)
- [Escape hatches](#escape-hatches)
- [Related documentation](#related-documentation)

## Setup

Every example below operates on a composed database handle `db`. You
obtain one by constructing a `Norm` from a `database` config and
composing one or more schemas with `use`:

```typescript ignore
import '@tundralibs/norm/engines/sqlite';
import { Norm } from '@tundralibs/norm';
import { Identity, Shortener } from './models/mod.ts';

const norm = new Norm({
  database: { dialect: 'sqlite', path: './data' },
  secret: process.env.SECRET,
});
const db = norm.use(Identity, Shortener);

// db.repo(key) returns a typed repository for a registered entity.
const users = db.repo('Users');
const links = db.repo('Links');
```

`db.repo(key)` returns one of three accessor shapes, chosen by the
entity's kind:

- `TABLE` entities return a full `Repo`, with reads and writes.
- `VIEW` entities return a `ReadRepo`, the read surface only.
- `QUERY` entities (stored SELECTs) return a `QueryAccessor`, a single
  `find({ limit?, offset? })` that re-issues the stored query.

The read methods (`find`, `findOne`, `getByPK`, `count`) live on every
`Repo` and `ReadRepo`. The write methods (`insert`, `update`, `delete`,
`upsert`, `truncate`) live on `Repo` only.

## The result envelope

Every operation resolves to a single `NormResult` envelope. It rides on
the engine's result and adds correlation metadata:

| Field     | Type                     | Meaning                                                                                                 |
| --------- | ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `id`      | `string`                 | A ULID minted per operation; the same id is stamped on the `call` event.                                |
| `op`      | `string`                 | The executed operation: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `COUNT`, `UPSERT`, `TRUNCATE`, `RAW`.   |
| `count`   | `number`                 | Rows in this result for reads (pagination applies), affected rows for writes, the answer for `count()`. |
| `time`    | `number`                 | Engine-reported duration in milliseconds.                                                               |
| `isSlow`  | `boolean`                | Whether the engine flagged the call as slow.                                                            |
| `data?`   | `P`                      | Present on data-bearing ops; absent on count-only ops.                                                  |
| `total?`  | `number`                 | Only on `find(filter, { total: true })`: matching rows regardless of paging.                            |
| `scoped?` | `Record<string,unknown>` | The equality scope filter that was applied (keyed by `@column`), for auditing.                          |
| `txId?`   | `string`                 | Present only when the op ran on a transaction-scoped handle.                                            |

`data` is typed per method: `Row[]` for `find`, `insert`, and `upsert`;
`Row | null` for `findOne` and `getByPK`; and absent for `count`,
`update`, `delete`, and `truncate`, where the answer rides `count`. For
reads, `count` is the size of this page. Use `total: true` when you
need the full match count under pagination.

```typescript ignore
const r = await db.repo('Users').find({ '@role': 'admin' });
r.id; // '01J...' — correlate with the `call` event
r.op; // 'SELECT'
r.count; // rows in this page
r.data; // typed row array
r.isSlow; // engine slow-query flag
```

## Reading: find, findOne, getByPK, count

### find(filter?, options?)

The filter is the first positional argument, not an option. The second
argument is `FindOptions`:

```typescript ignore
type FindOptions = {
  orderBy?: Record<string, 'ASC' | 'DESC'>;
  project?: ProjectionInput; // typed projection (see Projections)
  aggregates?: AggregateInput; // grouped report queries (see Aggregates)
  limit?: number;
  offset?: number;
  decrypt?: boolean; // default true; false leaves ciphertext
  total?: boolean; // also run a matching COUNT → result.total
  nullSafe?: boolean | Record<string, boolean>; // see NULL-safe relation keys
};
```

```typescript ignore
const admins = await db.repo('Users').find({ '@role': 'admin' }, {
  orderBy: { '@displayName': 'ASC' },
  limit: 20,
  project: { '@id': true, '@displayName': true },
  total: true,
});
admins.data; // ProjectedRowOf<...>[] — { id, displayName }[]
admins.total; // total matching admins, ignoring the limit
```

A limit-less read pages at the entity's `defaultPageSize` (10 unless
the entity declares otherwise). A `limit` of `0`, passed or declared,
means unbounded and emits a `warning` event on every such read.

`decrypt: false` leaves encrypted columns as their stored ciphertext,
touches no secret, and skips `afterRead` transforms on those columns.
Use it for bulk exports that never need plaintext. A row read this way
cannot be written back: `insert` and `update` refuse ciphertext in an
encrypted column.

### findOne(filter?, options?)

Returns the first matching row, even when several match, or `null`. It
takes the same options as `find` except `limit`, which is forced to 1:

```typescript ignore
const one = await db.repo('Users').findOne({ '@email': 'ada@shortly.dev' });
one.count; // 0 or 1
one.data?.role; // string | undefined

const withProfile = await db.repo('Users').findOne({ '@id': someId }, {
  project: { '@id': true, '@Profile': { '@bio': true } },
});
withProfile.data?.Profile; // { bio: string } | null
```

### getByPK(pk, options?)

Fetch one row by primary key, supplying every key column for a
composite key. Options are `{ project?, decrypt?, nullSafe? }`:

```typescript ignore
const user = await db.repo('Users').getByPK({ id: someId });
user.data; // DefaultRowOf<...> | null

// Composite primary key — every key column is required:
const tag = await db.repo('PostTags').getByPK({ postId: 1, tagId: 2 });
```

### count(filter?, options?)

Counts matching rows. The answer rides `count` and the envelope has no
`data`. An empty `{}` filter counts all rows. Options are
`{ noCache?, nullSafe? }`.

```typescript ignore
const n = await db.repo('Users').count({ '@role': 'viewer' });
n.count; // number

// Joined filter on a COUNT — a real SQL join under the hood:
const c = await db.repo('Visits').count({ '@Link.@slug': 'link-00' });
```

### findAndLock(filter, options?)

Tables only, inside `db.transaction()`. Reads the matching rows and holds
them until the transaction ends. The filter is required and takes own
columns only. Options are `{ project?, orderBy?, limit?, decrypt? }`:

```typescript ignore
await db.transaction(async (tx) => {
  const { data } = await tx.repo('Users').findAndLock({ '@id': someId });
});
```

What it holds on each engine, and when to use it, is in
[Holding rows](NORM-Guide.md#holding-rows).

## Filters

Filters are the [OQL filter language](../../oql/README.md#comprehensive-filter-system)
typed to your columns. norm's `FilterOf` type is OQL's own
`QueryFilter` derived over your entity's column shape. A bare `@column`
key is equality shorthand, an operator bag applies one of the operators
below, and `$and` / `$or` compose sub-filters.

> **WARNING: a bare list never means "equals this list".** `['a', 'b']`
> always means "any of these values". On a column that holds a list, write
> `{ $eq: ['a', 'b'] }`. See [A column that holds a list](#a-column-that-holds-a-list).

### Equality shorthand

```typescript ignore
await db.repo('Users').find({ '@role': 'admin' }); // role = 'admin'
await db.repo('Links').find({ '@isActive': true }); // isActive = true
```

### Operators

| Operator   | Meaning                                  |
| ---------- | ---------------------------------------- |
| `$eq`      | Equal (the shorthand's long form).       |
| `$ne`      | Not equal.                               |
| `$in`      | Value in a list.                         |
| `$nin`     | Value not in a list.                     |
| `$like`    | Pattern match (`%`, `_`).                |
| `$ilike`   | Case-insensitive pattern match.          |
| `$between` | Inclusive range `[low, high]`.           |
| `$null`    | `$null: true` / `false` — IS (NOT) NULL. |
| `$or`      | Any sub-filter matches.                  |
| `$and`     | All sub-filters match.                   |

This guide's examples use the subset above. Because `FilterOf` rides
OQL's own operator typing, every OQL operator type-checks and runs on
the matching column kind: `$gt`, `$gte`, `$lt`, and `$lte` on number,
bigint, and date columns, and `$nlike`, `$nilike`, `$startsWith`,
`$endsWith`, and `$contains` on string columns. See OQL's
[Comprehensive Filter System](../../oql/README.md#comprehensive-filter-system)
for the complete operator grammar per column type.

```typescript ignore
// $in over a hashed column — plaintext equality, rewritten to digests:
await db.repo('Users').find({
  '@email': { $in: ['bob@shortly.dev', 'eve@shortly.dev'] },
});

// $like / $between / $null on plain columns:
await db.repo('Links').count({ '@slug': { $like: 'link-1%' } });
await db.repo('Links').count({ '@id': { $between: [5, 8] } });
await db.repo('Links').count({ '@expiresAt': { $null: true } });

// $or composition:
await db.repo('Users').find({
  $or: [{ '@email': 'ada@shortly.dev' }, { '@role': 'admin' }],
});
```

### A column that holds a list

A [`Column.json(Guardian.array(...))`](NORM-Schema.md#lists) column is
compared as one value, and the list always goes under an operator:

```typescript ignore
const pages = db.repo('Pages');
await pages.find({ '@tags': { $eq: ['a', 'b'] } }); // exactly ["a","b"], in this order
await pages.find({ '@tags': { $eq: [] } }); // the empty list
await pages.find({ '@tags': { $in: [['a'], ['a', 'b']] } }); // one of these two lists

await pages.find({ '@tags': ['a', 'b'] }); // WRONG: does not compile
```

The last line asks for `tags = 'a' OR tags = 'b'`. TypeScript refuses it. If
it runs anyway, from a computed key or untyped code, it does not match the
list: Postgres fails with `invalid input syntax for type json`, MariaDB and
SQLite find nothing, and MongoDB finds every list that contains `'a'` or
`'b'`.

**There is no "contains this item" filter.** Neither a filter operator nor a
JSON path looks inside a list. To find rows by one item, keep the items in a
table of their own and filter through the relation.

### A string value that names a column

A filter value `'@name'` reads the column `name` when the entity has
one, so `{ '@token': '@token' }` matches every row. Put a value that
comes from outside the program in a `LITERAL`, which is always data:

```typescript ignore
await db.repo('Tokens').find({
  '@token': { $eq: { $$_expression: 'LITERAL', args: input } },
});
```

The key passed to `getByPK`, `updateByPK` and `deleteByPK`, and a
`db.scope` value, are data already and need no wrapper.

### Date and time values

A filter value on a date or time column is converted the way a write
converts it, so the same filter matches the same rows on every engine:

| Column                                       | The value compared                                                |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `date()`                                     | The UTC day of a `Date`, or of a date or date-time string.        |
| `time()`                                     | `'HH:MM:SS'`, from a time string or from a `Date`'s UTC clock.    |
| `datetime()`, `timestamp()`, `timestamptz()` | A `Date`. A date-time string that names no offset is read as UTC. |

This applies to the equality shorthand, a list of values, `$eq`, `$ne`,
`$in`, `$nin`, `$gt`, `$gte`, `$lt`, `$lte`, and `$between`, on the
entity's own columns and through `'@Alias.@col'`. `null`, a column
reference, an expression, and on `time()` a string that is not a time
reach the engine unchanged. Nothing inside a
[hand-written `$exists`](#hand-written-exists--nexists-advanced) is
converted.

On a date column, a string that is not an ISO 8601 date or date-time,
such as `'Feb 30 2026'` or `'tomorrow'`, or that names a day or time no
calendar has, such as `'2026-02-30'`, `'2026-13-45'` or
`'2026-01-15T24:00:00'`, throws a `NormQueryError` with code
`INVALID_DATE`, as a write of it fails validation.

On a `date()` column a value stands for its UTC day, whatever its time:

```typescript ignore
const afternoon = new Date('2026-11-14T15:00:00Z');
await db.repo('Invoices').find({ '@dueOn': afternoon }); // due on Nov 14
await db.repo('Invoices').find({ '@dueOn': { $gt: afternoon } }); // after Nov 14
await db.repo('Invoices').find({ '@dueOn': { $gte: afternoon } }); // Nov 14 or later
```

`FilterOf` types a date column's value as `Date` and a `time()`
column's as `string`. The other forms are for a filter that arrives as
JSON, where a date is a string.

### Relation references

A `'@Alias.@col'` key filters through a foreign-key alias or a reverse
relation. The relation name comes from your FK declaration:

```typescript ignore
// belongsTo: Links → Owner (a Users FK):
await db.repo('Links').find({ '@Owner.@role': 'viewer' });

// Cross-schema belongsTo on a COUNT:
await db.repo('Visits').count({ '@Link.@slug': 'link-00' });
```

Filtering through a to-many relation that is not projected is lifted
into a correlated `$exists` subquery, so it never fans out. A base row
matching N related rows still comes back once, and `count()` does not
over-count. The same holds for a belongsTo or hasOne whose key can
match several rows: one matched
[NULL-safe](#null-safe-relation-keys), or joined on columns that are
neither the related entity's primary key nor one of its `unique` groups:

```typescript ignore
// Every link with at least one visit from 'IN' — each link ONCE:
const inLinks = await db.repo('Links').find({ '@Visits.@country': 'IN' });
inLinks.count; // distinct links, no join fan-out

// count() agrees; total:true rides the same EXISTS plan:
await db.repo('Links').count({ '@Visits.@country': 'IN' });
await db.repo('Links').find({ '@Visits.@country': 'IN' }, {
  orderBy: { '@slug': 'ASC' },
  limit: 10,
  total: true,
});
```

A foreign key joined on such columns gets no database constraint; see
[Referential actions](NORM-Schema.md#referential-actions).

To ask for the rows with no related row, test a primary-key column of
the related entity for NULL. `{ $null: true }` on it returns the rows
with no related row and `{ $null: false }` the rows with at least one.
`$null` on any other related column stays a condition on the related
rows. On the SQL engines a relation the read joins instead (a to-one
that matches one row at most, or a relation the same read projects)
answers the same way, as the missing row reads as NULL. On MongoDB only
a lifted relation does: through a joined one, `{ $null: true }` matches
no row.

```typescript ignore
// Links nobody visited:
await db.repo('Links').find({ '@Visits.@id': { $null: true } });

// Links with a visit that recorded no referrer:
await db.repo('Links').find({ '@Visits.@referrer': { $null: true } });
```

A [value that names a column](#a-string-value-that-names-a-column) of
the row itself compares the related column with that column. Through a
lifted relation only equality can, since the pair becomes part of the
subquery's correlation; any other operator throws `NormQueryError`
(`INVALID_PROJECTION`) before the query is built. Project the relation,
which then joins, to use one:

```typescript ignore
// Owners with an item labelled with the owner's own name:
await db.repo('Owners').find({ '@Items.@label': '@name' });
```

A relation column may also appear in value position, as the right-hand
side of an operator, for a cross-column comparison. That plans the join
for a belongsTo or hasOne alias. An unprojected to-many cannot supply a
comparison value, because it runs as an `EXISTS` subquery with nothing
to compare an outer column against, so that spelling throws rather than
comparing against the literal text. On MongoDB a joined relation is an
array on the document, so any relation column in value position throws
`DialectUnsupportedError` there:

```typescript ignore
// belongsTo in value position — joins, compares column to column:
await db.repo('Links').find({ '@createdAt': { $gt: '@Owner.@createdAt' } });

// Unprojected to-many in value position — NormQueryError. Project the
// relation (it then joins), or write the condition key-position.
await db.repo('Owners').find({ '@name': { $gt: '@Items.@label' } });
```

The operand of a pattern operator (`$like`, `$nlike`, `$ilike`,
`$nilike`, `$startsWith`, `$endsWith`, `$contains`) is read this way only
when it names a column of a relation. One that names none is matched as
that text:

```typescript ignore
// No relation 'Team': names that contain the text '@Team.@lead'.
await db.repo('Owners').find({ '@name': { $contains: '@Team.@lead' } });
```

`update()` and `delete()` join nothing: a relation column as a filter
key throws `NormQueryError` `INVALID_FILTER` there, and a key whose
alias is no relation throws `UNKNOWN_RELATION` as on `find()`. As a filter value it
names no column of the statement, so it is compared as that text. A
column of the entity itself in value position (`{ '@a': '@b' }`) works
in both.

When the to-one relation can match several rows, the read groups by the
row's primary key, so each row comes back once, kept when at least one
matched row passes the comparison. `count()` and `total: true` count
distinct primary keys: in the database for a one-column key, and for a
composite key by reading one row per matching key and counting them in
the application, since no portable SQL counts distinct column pairs. On
a large table with a composite key, such a count moves every matching
key. Key-position conditions on the same relation
then join with it, so one related row has to meet them all. Three reads
throw instead: an entity with no primary key, a view, raises
`INVALID_PROJECTION`, as it has nothing to tell its rows apart by; so
does a projected to-many relation in the same read, whose list would
hold each row once per match; and `aggregates` raise
`AGGREGATE_MISUSE`, as each match would be aggregated as a row.

```typescript ignore
// Grants.Org is nullSafe — each grant comes back, and is counted, once:
await db.repo('Grants').find({ '@tenant': '@Org.@tenant' });
await db.repo('Grants').count({ '@tenant': '@Org.@tenant' });
```

### Hand-written `$exists` / `$nexists` (advanced)

The lift above is norm generating an `$exists` node from an
`'@Alias.@col'` ref. Because `FilterOf` is OQL's own `QueryFilter`,
OQL's raw top-level
[`$exists` / `$nexists`](../../oql/README.md#correlated-exists-filters)
correlated-subquery operators are part of the type too, and they reach
the SQL translator unchanged:

```typescript ignore
// Physical table name ('items'), NOT the entity registry key ('Items') —
// this bypasses norm's alias/entity abstraction entirely.
await db.repo('Owners').find({
  $exists: {
    table: 'items',
    on: { '@ownerId': '@id' }, // subquery-local column : outer column
    where: { '@label': 'x' },
  },
});
```

This is a raw escape hatch rather than a typed norm feature. `table` is
the physical table name. The subquery's own columns, which are the keys
of `on` and everything in `where`, are not validated against any entity,
and none of norm's rewrites (hashed column to digest, scope filters)
apply to them. The outer column of an `on` pair belongs to the entity
being read, and one that is not filterable throws
`NON_FILTERABLE_COLUMN`. Prefer the
`'@Alias.@col'` auto-lift, which is typed and validated and needs no
physical names. Reach for a hand-written `$exists` only for a
correlation OQL can express but norm's relation graph cannot, such as
correlating on a column that is not part of any declared foreign key.

### Hashed columns (encrypted, filterable by plaintext)

A column declared `.encrypt().hash()` stores ciphertext but stays
filterable: equality-class operators against the plaintext are
rewritten to digest equality on the synthesized `<col>_hash` sibling,
with the same `beforeWrite` normalization the write path applies.
Digests support equality only: `$eq`, `$ne`, `$in`, `$nin`, `$null`.

```typescript ignore
// Filter by plaintext — rewritten to email_hash = sha256('ada@...').
// A `.beforeWrite()` that trims + lowercases runs on the value here too,
// so this matches regardless of case. A transform in `.guard()` does not:
const one = await db.repo('Users').findOne({
  '@email': '  Ada@Shortly.Dev  ',
});
```

A standalone `Column.hash(algo)` digest column (a PIN, say) works the
same way: store and filter by the plaintext, and never see it again:

```typescript ignore
const byPin = await db.repo('Users').findOne({ '@pin': '4471' });
```

### Non-filterable columns

References that cannot be filtered throw a `NormQueryError` before any
SQL runs:

- An encrypted column without `.hash()`. Ciphertext is IV-randomized,
  so equality is meaningless; declare `.hash()` to enable plaintext
  equality.
- A column marked `.unfilterable()`.
- Ordering or aggregating an encrypted column. Randomized ciphertext
  neither sorts nor groups.

**JSON columns cannot be filtered by path.** OQL supports `@col.@key`
[JSON path filtering](../../oql/README.md#json-column-filtering); norm
does not implement it. norm's relation resolver reads any two-segment
`'@Alias.@col'` key as a foreign-key or reverse-relation reference, JSON
columns included. So `'@payload.@kind'` on a `Column.json<Shape>()`
column type-checks, because the typed path key is inherited from OQL,
but throws `NormQueryError` (`UNKNOWN_RELATION`) at runtime, reporting
`payload` as an unknown relation alias. Filter a JSON column only as a
whole value (`$eq`, `$ne`, `$in`, `$nin`, `$null`). For path-level
filtering, model a VIEW with the extraction baked into its stored
`SELECT`, or drop to `db.query()` with a hand-built IR (see
[Escape hatches](#escape-hatches)), where OQL's
`'@payload.@kind': { $eq: 'invoice' }` runs on every engine. A path names
the keys of an object; it does not reach the items of a list.

**A JSON column is filtered as a whole value.** An object given for a
JSON column is the value to compare with, under `$eq`, `$ne`, `$in`,
`$nin`, or on its own:

```ts ignore
await db.repo('Accounts').find({ '@settings': { plan: 'pro', seats: 3 } });
await db.repo('Accounts').find({
  '@settings': { $in: [{ plan: 'pro' }, { plan: 'team' }] },
});
```

An object whose every key starts with `$` is read as operators; to
match such a value, put it under `$eq`. `$in` and `$nin` run as one
`$eq` or `$ne` per value. The value is sent the way a write sends it,
and each engine compares in its own way:

| Engine     | Stored as | Two values match when                                      |
| ---------- | --------- | ---------------------------------------------------------- |
| PostgreSQL | `jsonb`   | they are the same JSON value, whatever the key order       |
| MariaDB    | text      | the text is the same, so the keys are in the written order |
| SQLite     | text      | the text is the same, so the keys are in the written order |
| MongoDB    | document  | the documents are the same, key order included             |

On a column declared with a shape, `Column.json<Shape>()` or
`Column.json(schema)`, the filter type checks each value against that
shape. A bare list is not a value here: see
[A column that holds a list](#a-column-that-holds-a-list).

### A column picked at run time

A filter key computed from a variable, such as
``{ [`@${col}`]: { $in: values } }``, is not type-checked: TypeScript
widens a computed key to an index signature before norm's types see it.
An unknown column still throws a `TypeError` before any SQL runs, but an
operator the column cannot take, such as `$gt: 5` on a text column,
compiles and runs.

`repo.filterOn(key, ops)` builds the same filter with the check kept,
and `repo.projectOn(key, as?)` builds a `project` entry:

```ts
import { Column, Entity, type Norm, Schema } from '@tundralibs/norm';

const Stats = Entity('stats', {
  id: Column.integer(),
  day: Column.date(),
  utmSource: Column.text(),
  utmMedium: Column.text(),
  utmCampaign: Column.text().nullable(),
  clicks: Column.integer(),
}, { pk: ['id'] });
declare const norm: Norm;
const stats = norm.use(Schema('App', { Stats })).repo('Stats');

declare const col: 'utmSource' | 'utmMedium' | 'utmCampaign';
const report = await stats.find(
  {
    ...stats.filterOn(`@${col}`, { $in: ['google', 'bing'] }),
    '@day': { $gte: new Date('2026-01-01') },
  },
  {
    project: { ...stats.projectOn(`@${col}`, 'utm'), '@clicks': true },
    aggregates: { visits: { fn: 'COUNT', column: '@id' } },
  },
);
report.data[0]?.utm; // string | null
```

- `key` must name a column: one the filter accepts for `filterOn`,
  including `'@Alias.@col'`, and one of the entity's own for
  `projectOn`.
- `ops` is anything a literal filter takes for the column: a value, a
  list, or an operator object. The result spreads into a filter or goes
  in an `$or` / `$and` list.
- The result is a union of one-key objects, one per column `key` can
  name, so the filter checks `ops` against each column. Over
  `'@utmSource' | '@clicks'`, `{ $in: ['google'] }` fails to compile and
  `{ $null: false }` compiles.
- `as` renames the output key, so the row holds the value under one name
  whichever column was picked, typed by the union of those columns'
  types. Leave it out to keep the column's own name.

## Projections

`project` reshapes result rows. Every key is a `@`-prefixed name: a
local column, a rename, or a relation. The return type is derived from
the projection literal (`ProjectedRowOf`), and an invalid key is a
compile error at that key (`ValidProjection`) rather than a runtime
throw.

### Local columns and renames

```typescript ignore
// Pick columns:
const slim = await db.repo('Users').find(undefined, {
  project: { '@id': true, '@displayName': true },
});
slim.data[0]; // { id: string; displayName: string }

// Rename with a string value ('@title' → headline):
const renamed = await db.repo('Links').find(undefined, {
  project: { '@slug': true, '@targetUrl': 'url' },
});
renamed.data[0]; // { slug: string; url: string }
```

Each output key holds one value. A rename onto a key another projected
column, mask or relation already returns, in a relation sub-projection
too, throws `NormQueryError` (`INVALID_PROJECTION`) before the query is
built; an aggregate alias that is also a projected key throws
`AGGREGATE_MISUSE`.

Columns marked `hidden()` are excluded from default reads but remain
projectable: name one explicitly to include it.

A projection whose keys are computed at run time, typed
`Record<string, true>`, is accepted by `find` and `findOne` too. Its
rows come back as `Record<string, unknown>`, and an unknown key throws
`NormQueryError` when the query is built instead of failing to compile:

```typescript ignore
const project: Record<string, true> = Object.fromEntries(
  columns.map((c) => [`@${c}`, true as const]),
);
const rows = await db.repo('Users').find(undefined, { project });
rows.data[0]; // Record<string, unknown>
```

When the column comes from a known set, `repo.projectOn` keeps the
projection and its rows typed; see
[A column picked at run time](#a-column-picked-at-run-time).

### Relation sub-projections

A relation key takes `true` (the whole relation in the target's
default-read shape), a string (the whole relation, renamed), or a
nested `{ '@col': true | 'rename' }` sub-projection. Projections are
depth-1 by construction: a whole-relation target expands to its own
local default shape and never recurses further.

```typescript ignore
// belongsTo → object | null; sub-projection with a rename:
const links = await db.repo('Links').find({ '@Owner.@role': 'viewer' }, {
  project: {
    '@slug': true,
    '@Owner': { '@displayName': 'owner' },
  },
});
links.data[0]!.Owner; // { owner: string } | null

// hasMany reverse relation → array:
const adaView = await db.repo('Users').findOne({ '@id': adaId }, {
  project: {
    '@id': true,
    '@Links': { '@slug': true }, // owns these
    '@CreatedLinks': { '@slug': true }, // created these
  },
});
adaView.data?.Links; // { slug: string }[]
adaView.data?.CreatedLinks; // { slug: string }[]
```

A projection that names only relations is rejected, because the
JSON-aggregate SELECT needs at least one local grouping key. Include a
local column such as `'@id': true` alongside the relations. Each row
comes back once even when the projection leaves its primary key out and
two rows hold the same projected values: norm groups by the key too and
does not return it.

## Relations

Relations are declared as foreign keys that reference the target's
registry key (see [Schema definition](NORM-Schema.md)). norm plans the
joins through OQL's [JOIN Support](../../oql/README.md#join-support) and
resolves three cardinalities in query results:

- **belongsTo**, the FK side: always `object | null` (LEFT join).
- **hasOne**, a reverse relation where the FK columns equal the source's
  primary key: `object | null`.
- **hasMany**, any other reverse relation: an array (`[]` when none).

Project a relation by naming its alias. A belongsTo is named by the FK
key; a reverse relation by the FK's `reverseAs` or the derived name:

```typescript ignore
// hasOne reverse, sub-projected:
const withProfile = await db.repo('Users').findOne({ '@id': adaId }, {
  project: { '@id': true, '@Profile': { '@bio': true } },
});
withProfile.data?.Profile; // { bio: string } | null
```

### Eager relations

A FK declared `project: true` (belongsTo) or `reverseProject: true`
(hasOne reverse) is eager: a projection-less read carries it as the
target's local default row. Eager never recurses:

```typescript ignore
// Users.Profile is an eager hasOne; a default read carries it:
const adaFull = await db.repo('Users').getByPK({ id: adaId });
adaFull.data?.Profile; // the profile row, or null when absent
```

### NULL-safe relation keys

A relation joins on plain equality, so a NULL key matches nothing. A FK
declared [`nullSafe: true`](NORM-Schema.md#null-safe-keys) matches NULL
to NULL instead, and the `nullSafe` option of `find`, `findOne`,
`getByPK`, and `count` overrides that for one read:

```typescript ignore
// Every relation this read touches:
await db.repo('Grants').find({}, {
  project: { '@id': true, '@Org': true },
  nullSafe: true,
});

// One relation, by alias; the others keep their FK's setting:
await db.repo('Orgs').find({}, {
  project: { '@id': true, '@Grants': true },
  nullSafe: { Grants: false },
});

await db.repo('Orgs').count({ '@Grants.@id': { $gt: 0 } }, {
  nullSafe: true,
});
```

Only key pairs nullable on both sides can match NULL to NULL. A blanket
`true` skips the relations that have no such pair; naming one of them
`true` in the per-alias form raises `INVALID_PROJECTION`, and an alias
that is not a relation of the entity raises `UNKNOWN_RELATION`.

oql spells the same switch as a list of key names on a join or an
`$exists`; see
[NULL in a join condition](../../oql/docs/OQL-Compatibility.md#null-in-a-join-condition).
norm writes that list from the FK's setting and this option, so the
list form appears in norm only inside a
[hand-written `$exists`](#hand-written-exists--nexists-advanced).

### Many-to-many through a junction VIEW

Model a many-to-many as a `VIEW` that joins the junction to the far
table and declares a logical foreign key back to the near entity. The
relation then reads like any other, in one call and one SELECT, with no
junction pivoting:

```typescript ignore
// A tags_of_posts VIEW carries a logical fk to Posts (reverseAs 'Tags'):
const posts = await db.repo('Posts').find(undefined, {
  project: { '@id': true, '@title': true, '@Tags': { '@name': true } },
  orderBy: { '@id': 'ASC' },
});
posts.data[0]!.Tags; // { name: string }[]

// Filtering THROUGH the M2M rides the EXISTS lift (relation not projected):
const denoPosts = await db.repo('Posts').find({ '@Tags.@name': 'deno' });
```

## Aggregates

`find`'s `aggregates` option runs grouped report queries on the typed
surface, with no raw IR and no hand-written `GROUP BY`. Each entry
names a function and a local `@column`:

```typescript
type AggregateInput = Record<
  string,
  { fn: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX'; column: `@${string}` }
>;
```

The projection keys become the `GROUP BY`; OQL groups every
non-aggregated projection key. Aggregate outputs land as the driver
returns them, numbers on SQLite and BIGINT/NUMERIC strings on Postgres
and MariaDB, so coerce with `Number(...)` at the call site.

```typescript ignore
// Grouped: visits per country.
const perCountry = await db.repo('Visits').find(undefined, {
  project: { '@country': true }, // the GROUP BY key
  aggregates: { visits: { fn: 'COUNT', column: '@id' } },
  orderBy: { '@country': 'ASC' },
});
perCountry.data[0]; // { country: string; visits: number | string | bigint | null }
Number(perCountry.data[0]!.visits);

// Aggregate-only (no projection keys): a plain SELECT COUNT/MAX, one row.
const summary = await db.repo('Visits').find(undefined, {
  aggregates: {
    total: { fn: 'COUNT', column: '@id' },
    latest: { fn: 'MAX', column: '@id' },
  },
});
Number(summary.data[0]!.total);
```

Aggregates are validated before any SQL and rejected when they would be
meaningless or ambiguous:

- combined with `total: true` (the total of a grouped query is its row
  count);
- combined with relation projections (relation reads are separate
  queries; group over local columns);
- combined with mask columns (masks compute per row, not per group);
- targeting an encrypted column (randomized ciphertext never groups) or
  a non-physical or unfilterable column;
- an unknown function, a non-`@column` target, or an alias that
  collides with a projected key.

### Grouped reports are paged like any other read

A grouped `find()` is not exempt from the default page size. With no
explicit `limit` it is capped at the entity's `defaultPageSize` (10
unless declared), which for a report means the first ten groups, and a
truncated report looks exactly like a complete one. Ask for the page
you want:

```typescript ignore
// Every group. Know your cardinality first — this is an unbounded read.
const all = await db.repo('Visits').find(undefined, {
  project: { '@country': true },
  aggregates: { visits: { fn: 'COUNT', column: '@id' } },
  limit: 0,
});

// Or page the report explicitly.
const top = await db.repo('Visits').find(undefined, {
  project: { '@country': true },
  aggregates: { visits: { fn: 'COUNT', column: '@id' } },
  orderBy: { '@country': 'ASC' },
  limit: 100,
});
```

When a grouped read fills the default page exactly, norm emits a
`warning` event with the code `grouped-page-cap`:

```typescript ignore
norm.on('warning', (entity, op, code, message) => {
  if (code === 'grouped-page-cap') logger.warn({ entity, op }, message);
});
```

`limit: 0` emits the usual `unbounded-read` warning instead, and an
explicit `limit` emits neither, because the page size was your
decision.

## Pagination and totals

Page with `limit` and `offset`, and set `total: true` to also receive
the full match count. The total is a second `COUNT` sharing the same
rewritten filter and joins:

```typescript ignore
const page = await db.repo('Links').find(undefined, {
  orderBy: { '@slug': 'ASC' },
  limit: 10,
  offset: 10,
  total: true,
});
page.count; // 10 — rows on THIS page
page.total; // 25 — all matching rows
page.data[0]!.slug; // 'link-10'
```

`count` reflects the current page and `total` every matching row.
Order by a stable key when paging so successive windows do not overlap.
Ordering by a to-many relation requires projecting it: an unprojected
to-many runs as an `EXISTS` subquery, which has no ordering scope.
Ordering by a belongsTo or hasOne that can match several rows returns
each row once, placed by its smallest related value for `ASC` and its
largest for `DESC`. On an entity with no primary key, or beside a
projected to-many relation, it throws `INVALID_PROJECTION`, and with
`aggregates` `AGGREGATE_MISUSE`, as a comparison value from such a
relation does.

## Writes

Write methods live on `Repo` (TABLE entities). Validation, hooks,
encryption, and defaults are covered in
[Schema definition](NORM-Schema.md); this section has the query-side
essentials.

### insert

Accepts a single row or an array (batch). Returns the inserted rows
(`RETURNING`), decrypted, with `hidden()` columns stripped and virtual
masks computed. `count` is the number of returned rows.

```typescript ignore
const created = await db.repo('Users').insert({
  email: 'Ada@Shortly.dev',
  apiKey: 'ak-ada-0001',
  displayName: 'Ada',
  passwordHash: 'bcrypt$ada',
});
created.data[0].email; // 'ada@shortly.dev' (decrypted, normalized)

const batch = await db.repo('Links').insert([
  {
    id: 1,
    slug: 'link-01',
    targetUrl: 'https://x.dev/1',
    ownerId,
    createdById,
  },
  {
    id: 2,
    slug: 'link-02',
    targetUrl: 'https://x.dev/2',
    ownerId,
    createdById,
  },
]);
batch.count; // 2
```

### update / updateByPK

`update(data, filter?)` updates matching rows and returns a count-only
envelope (`count` is the affected rows; no `data`). Omitting the filter
updates all rows and emits a warning event; pass an explicit `{}` to
silence it when you mean all rows. Hashed columns filter by plaintext
equality here too.

```typescript ignore
await db.repo('Users').update({ loginCount: 1 }, {
  '@email': 'ada@shortly.dev',
});
await db.repo('Users').updateByPK({ displayName: 'Ada L.' }, { id: adaId });

await db.repo('Links').update({ isActive: false }, {}); // ALL rows, no warning
```

A column also takes a database-evaluated expression in place of a value,
which reads the row as it is when the statement runs:

```typescript ignore
await db.repo('Links').update(
  { clicks: { $$_expression: 'ADD', args: ['@clicks', 1] } },
  { '@id': linkId },
);
```

`UpdateInputOf<typeof Links>` is the type of that payload; `UpdateOf` is
the same without the expressions.

A numeric expression written to a text column (`char`, `varchar`, `text`)
is stored as text on every engine.

### delete / deleteByPK

Symmetric with update: `delete(filter?)` returns a count-only envelope,
a missing filter deletes all rows with a warning, and `{}` silences it.

```typescript ignore
await db.repo('PostTags').deleteByPK({ postId: 1, tagId: 2 });
await db.repo('PostTags').delete({}); // explicit all-rows, no warning
```

### upsert

`upsert(data, { conflictKeys, updateOnConflict?, update?, decrypt? })`
inserts each row or, when a row conflicts on `conflictKeys`, updates the
existing one, and returns the resulting rows. What a conflict writes
depends on the options:

| Options                  | On conflict                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| neither                  | The columns you passed, copied from the incoming row, plus the `defaultOnUpdate` columns                                 |
| `updateOnConflict: [..]` | Exactly those columns, copied, plus the `defaultOnUpdate` columns                                                        |
| `update: {..}`           | That payload, prepared like `update()` (validation, `beforeUpdate`, `defaultOnUpdate`); expressions see the existing row |
| `updateOnConflict: []`   | Nothing: the existing row is left as it is and returned                                                                  |

A conflict never changes the primary key, the conflict keys, an
`.insertOnly()` or norm-owned column, or a column whose value came only
from an insert default (a generated id, `CreatedOn`, `Status: 'ACTIVE'`).
Naming one of them in `updateOnConflict` or `update` throws
`UPSERT_CONFLICT_KEY`, so every row must pass each column named in
`updateOnConflict`. A `defaultOnUpdate` column the rows leave out is the
exception: it takes its update default.

When a conflict has nothing to write (you passed only keys and insert-only
columns, or `updateOnConflict: []`), the row is untouched: no
`defaultOnUpdate` stamp and no audit version. `count` includes only the
rows actually written.

With `updateOnConflict: []`, norm reads the rows that already exist
before the statement and matches them to the rows you passed by their
conflict key values. A `json()` conflict key is read the way a
[filter on a JSON column](#non-filterable-columns) compares it, so each
engine decides which values are the same. An engine may hold a key in
another form than you passed it in: Postgres pads a `char()`, Postgres
and MariaDB store a `uuid()` in lower case, a MariaDB collation may
ignore case, Postgres `jsonb` reorders an object's keys. Such rows are
returned too, at the cost of one more read for every 200 of them.
A conflict key that a default expression fills is compared as the
database evaluates it: `CURRENT_DATE` matches today's row, and a `UUID`
matches none, so that row comes back as the one written. MongoDB takes
no expression in a conflict key, so there such an upsert fails.

An `update` payload suits counters, since its expressions read the
existing row:

```typescript ignore
await db.repo('LinkStats').upsert({ linkId, day, clicks: 1 }, {
  conflictKeys: ['linkId', 'day'],
  update: { clicks: { $$_expression: 'ADD', args: ['@clicks', 1] } },
});
```

Further rules:

- Every row of a batch must pass the same columns, or the upsert throws
  `UPSERT_BATCH_SHAPE`. Pass `null` where you mean null, or upsert rows one
  at a time.
- An entity with a `beforeUpdate` hook cannot copy columns on conflict,
  because the hook cannot see them. Pass `update: {..}`, which the hook
  runs on.
- `update` applies the same payload to every conflicting row of a batch,
  and a `defaultOnUpdate` function runs once per statement, as in
  `update()`.
- Copied values come from the prepared insert row, after `beforeInsert`.

An encrypted column can never be a conflict key, since its ciphertext is
nondeterministic; use its `<col>_hash` sibling. Updating an encrypted and
hashed column re-syncs its digest sibling so plaintext lookups keep
working.

On a `db.scope(...)` handle, `upsert` enforces the scope like `insert`
and `update`: the scope column is filled in, a contradicting payload is
rejected, and the write can never adopt or overwrite another scope's
row. See
[Scoping](NORM-Scoping.md#how-the-cross-scope-guarantee-is-enforced)
for the pre-flight probe that enforces this on every dialect and the
`unique` shape that turns it into a schema invariant.

### truncate

Removes every row. Count-only envelope (`op: 'TRUNCATE'`, `count: 0`).

```typescript ignore
await db.repo('Visits').truncate();
await db.repo('Links').truncate({ cascade: true });
```

`{ cascade: true }` also empties the tables that reference this one,
through every level. Without it, PostgreSQL and MariaDB refuse a table
that another table references. SQLite empties the table with `DELETE`,
so each referencing row's foreign key acts as it does on `delete`:
`onDelete: 'CASCADE'` removes the row, `'SET_NULL'` clears its key, and
any other action makes the call fail while a referencing row exists. A
table whose foreign key has
[no database constraint](NORM-Schema.md#referential-actions) does not
reference this one: it is left as it is.

- **PostgreSQL** runs `TRUNCATE … CASCADE`, which reaches every
  referencing table in the database.
- **MariaDB, SQLite, MongoDB** have no such statement, so norm deletes
  from the referencing tables declared in this schema, children first,
  in one transaction on MariaDB and SQLite. A table outside the schema
  that still references a row makes the call fail with nothing removed.
  MongoDB has no transaction here: a failure part-way leaves the tables
  already emptied empty.
- A `temporal` table among the referencing tables makes norm refuse
  with `NormUnsupportedError` on every engine, before anything is
  removed: a temporal table's history is never bulk-erased.

The audit versions of every table emptied are closed, on every engine.
An audited row that a SQLite foreign key removes or changes is
[mirrored](NORM-Audit.md#writing-mirrored-automatically) as on
`delete`: a removed row's version is closed, and a changed row gets a
new version.

On MariaDB, where `TRUNCATE` commits on its own, norm empties an
audited table with `DELETE` in one transaction with that audit write,
so the table and its replica change together or not at all. That is
slower on a large table and logs every row. Without `cascade`, an
audited table that a table of this schema references still gets
`TRUNCATE`, which MariaDB refuses; a reference from outside the schema
is not seen, so its foreign key's `ON DELETE` action applies to the
`DELETE`. A table that is not
audited still gets `TRUNCATE`, so on MariaDB its `truncate()` inside
`db.transaction()` commits the writes made before it in that
transaction, and the writes after it are not rolled back when the
callback throws.

`truncate` refuses on a `db.scope(...)` handle: `TRUNCATE` carries no
`WHERE`, so it would empty every scope's rows. Use `delete({})` to
clear only the current scope. See [Scoping](NORM-Scoping.md#writes).

## Escape hatches

When the typed surface cannot express a query, drop to one of two
escape hatches. Both bypass the typed pipeline (no scope, no
validation, no hashed-filter rewrite), and `raw` also skips
decryption.

### db.query(ir, { entity? })

Runs a hand-built OQL IR through the dialect translator. Rows come back
raw by default; bind to an entity to ride the read pipeline's decrypt,
decode, and `afterRead` column transforms:

```typescript ignore
// Entity-bound: email comes back decrypted.
const bound = await db.query({
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email'],
  projection: { '@id': true, '@email': true },
  where: { '@id': adaId },
}, { entity: 'Users' });
bound.data[0]!.email; // 'ada@shortly.dev'

// Unbound: ciphertext stays ciphertext.
const raw = await db.query({
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email'],
  projection: { '@id': true, '@email': true },
  where: { '@id': adaId },
});
```

Binding does not apply hashed-filter rewrites (the IR already ran),
masks, or the `afterRead` row hook.

### db.raw(sql, params)

Runs a hand-written SQL string with named `:param:` placeholders, bound
to the connection or transaction. Rows come back exactly as the driver
returns them (no decrypt, no `afterRead`), and the call emits a
`warning` event so audits can see the escape hatch in use. SQL engines
only; MongoDB throws `NormUnsupportedError`.

Always pass values through `params` and never interpolate into the
string. Parameterized values are the injection-safe path.

```typescript ignore
const r = await db.raw<{ n: number | bigint }>(
  'SELECT count(*) AS n FROM users WHERE role = :role:',
  { role: 'viewer' },
);
Number(r.data[0]!.n);

// Encrypted columns stay ciphertext through raw — decrypt by hand:
const rows = await db.raw<{ email: string }>(
  'SELECT email FROM users WHERE id = :id:',
  { id: adaId },
);
const plain = await db.decrypt(rows.data[0]!.email);
```

## Related documentation

- [Schema definition](NORM-Schema.md): columns, entities, relations,
  hooks, validators, encryption markers.
- [Security](NORM-Security.md): encryption, digest columns, masks, and
  the crypto override hooks.
- [Scoping](NORM-Scoping.md): tenant scoping and always-on default
  filters that ride every read and write.
- [Migrations](NORM-Migrations.md): the `Migrator` workflow.

---

[← Back to NORM](../README.md)
