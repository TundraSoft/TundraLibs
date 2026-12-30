# OQL (Object Query Language)

**Object Query Language (OQL)** — a type-safe, database-agnostic query builder: define a query once and translate it to SQL (PostgreSQL, MariaDB, SQLite) or MongoDB.

[![JSR](https://jsr.io/badges/@tundralibs/oql)](https://jsr.io/@tundralibs/oql)
[![JSR Score](https://jsr.io/badges/@tundralibs/oql/score)](https://jsr.io/@tundralibs/oql)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browsers](https://img.shields.io/badge/Browsers-4285F4?logo=googlechrome&logoColor=white)

## Overview

OQL provides a comprehensive type system for defining database queries that can be validated at compile-time and runtime, then translated to native SQL or NoSQL queries. It enables you to write database queries once and execute them across multiple database engines.

**Key Benefits:**

- **Type-safe, database-agnostic query building** — one `Query` object
  compiles to Postgres, MariaDB, SQLite, or MongoDB; full TypeScript
  inference and autocomplete. See [Type System](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types).
- **Cross-runtime** — Deno, Bun, Node.js, Cloudflare Workers, and
  browsers; no I/O, no runtime-specific globals (see
  [Runtime support](#runtime-support) below).
- **Comprehensive filter system** — comparison/string/array/null
  operators gated per column type, correlated `$exists`/`$nexists`
  subqueries, and JSON-path filtering into JSON/JSONB columns. See
  [Filter Types](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types#filter-types).
- **JOIN, JSON, and aggregation support** — multi-table joins, JSON
  column filtering, and `SUM`/`COUNT`/`STRING_AGG`/`JSON_ROW`-style
  aggregates. See [Aggregate Types](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types#aggregate-types).
- **Runtime validation as a defense-in-depth layer** — every query
  shape and cross-property scoping rule TypeScript can't express is
  checked before translation. See [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts).
- **4-dialect translation** — SQL (PostgreSQL, MariaDB, SQLite) and
  NoSQL (MongoDB), with a documented
  [compatibility matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility) for where behavior
  diverges per dialect.

## Modules

| Module                                                                     | Description                                         | Documentation                                                        |
| -------------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------- |
| [Types](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types)           | Query type definitions and interfaces               | [Docs](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types)      |
| [Asserts](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts)       | Runtime query validators                            | [Docs](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts)    |
| [Translator](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Translator) | SQL/NoSQL query translators                         | [Docs](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Translator) |
| [Errors](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Errors)         | Error types (`OqlError`, `DialectUnsupportedError`) | [Docs](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Errors)     |

## Installation

**Deno:**

```bash
deno add @tundralibs/oql
```

**Bun:**

```bash
bunx jsr add @tundralibs/oql
```

**Node.js:**

```bash
npx jsr add @tundralibs/oql
```

### Runtime support

OQL builds and translates query definitions — it never opens a connection
or executes anything itself, so it has no I/O, no filesystem access, and
no runtime-specific globals. It runs unchanged on **Deno**, **Bun**,
**Node.js**, **Cloudflare Workers**, and **browsers**.

Bundling for Workers or the browser needs no special configuration — no
`nodejs_compat` flag, no aliases, no polyfills. Executing the queries OQL
produces is the driver's job, and that is where runtime support varies:
see [@tundralibs/drivers](https://jsr.io/@tundralibs/drivers) for which
engines work where.

## Quick Start

```typescript
import type { Query } from '@tundralibs/oql';
import { assertSelect } from '@tundralibs/oql/asserts';
import { PostgresTranslator } from '@tundralibs/oql/translator';

// Define your table type
type User = {
  id: number;
  email: string;
  username: string;
  age: number;
  createdAt: Date;
};

// Create type-safe query
const query: Query<'SELECT', User> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email', 'username', 'age', 'createdAt'],
  projection: {
    '@id': 'userId',
    '@email': 'userEmail',
    '@username': 'userName',
    '@createdAt': 'createdAt',
  },
  where: {
    '@age': { $gte: 18 },
    '@email': { $like: '%@gmail.com' },
  },
  orderBy: { '@createdAt': 'DESC' },
  limit: 10,
};

// Validate query structure at runtime
assertSelect(query); // Throws if invalid

// Translate to SQL
const translator = new PostgresTranslator();
const { sql, params } = translator.select(query);
// sql: SELECT "id" AS "userId", "email" AS "userEmail",
//      "username" AS "userName", "createdAt" AS "createdAt"
//      FROM "users"
//      WHERE "age" >= :p_0: AND "email" LIKE :p_1:
//      ORDER BY "createdAt" DESC
//      LIMIT 10
// params: { p_0: 18, p_1: '%@gmail.com' }
```

## Query Types

OQL supports all standard database operations:

Every DML/DDL branch is documented with its full field shape in
[Type System](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types#query-types), and every runtime
constraint it enforces in [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts). The
notes below are only the footguns worth knowing before you reach for
one.

### DML (Data Manipulation Language)

- **SELECT** - Query data with filtering, joins, aggregates, `DISTINCT`
- **INSERT** - Insert new records. Expressions in `data` **cannot**
  reference `@col` — an INSERT row has no other rows to reference yet.
- **INSERT_FROM_QUERY** - `INSERT INTO ... SELECT ...`: append rows from
  a source SELECT. `columns` and the source SELECT's `projection` are
  matched **positionally by count, not by name** — see the
  [worked example](#insert-from-a-query) below.
- **UPDATE** - Update existing records. Expressions in `data` **may**
  reference `@col` (the row being modified).
- **DELETE** - Delete records
- **UPSERT** - Insert or update (conflict resolution). `updateOnConflict`
  lists columns copied from the incoming row; it must be disjoint from
  `conflictKeys` and every entry must exist as a key in `data`.
  `updateSet` sets explicit values on conflict, and its expressions may
  reference the existing row (`@clicks + 1`). With neither, an empty
  `updateOnConflict` leaves the existing row untouched — see
  [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts#upsert-query).
- **COUNT** - Count records with optional filtering and
  `COUNT(DISTINCT col)`. No `having` — a COUNT has no GROUP BY to filter
  against; use `SELECT` with `aggregates` + `having` instead.

### DDL (Data Definition Language)

- **CREATE_SCHEMA** - Create database schema
- **DROP_SCHEMA** - Drop database schema
- **CREATE_TABLE** - Create table with columns and constraints
- **DROP_TABLE** - Drop table
- **ALTER_TABLE** - Modify table structure. `alterColumns` entries must
  set `nullable` explicitly (a boolean) — dialects disagree on the
  default for an omitted one. See
  [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts#alter-table).
- **TRUNCATE** - Clear table data
- **CREATE_INDEX** - Create indexes
- **DROP_INDEX** - Drop indexes
- **CREATE_VIEW** - Create views (including materialized)
- **DROP_VIEW** - Drop views
- **ALTER_VIEW** - Modify views
- **REFRESH_MATERIALIZED_VIEW** - Refresh materialized view data

## Features

### Type-Safe Queries

Full TypeScript support with type inference:

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; email: string; age: number };

const query: Query<'SELECT', User> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email', 'age'], // Autocomplete available
  projection: {
    '@id': true, // Type-checked against columns
    '@email': true,
  },
  where: {
    '@age': { $gte: 18 }, // Operators type-checked
  },
};
```

### `columns` is the scope, not just a projection list

The `columns` array isn't just "what to project" — it's the **scope of
column identifiers** the query is allowed to reference. Every column
used anywhere in the query (WHERE, joins, aggregates, expressions,
ORDER BY, HAVING, …) must appear in `columns`. The runtime validator
rejects queries that reference an unlisted column.

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; email: string; status: string; createdAt: Date };

const query: Query<'SELECT', User> = {
  type: 'SELECT',
  table: 'users',
  // Must list every column used anywhere:
  columns: ['id', 'email', 'status', 'createdAt'],
  projection: { '@id': true, '@email': true },
  where: {
    '@status': 'active', // 'status' must be in columns
    '@createdAt': { $gte: new Date() }, // 'createdAt' must be in columns too
  },
};
```

The rule is deliberate: `columns` doubles as a per-query type-safety
contract, so the typechecker (and runtime assert) can catch typos
without needing the full table schema in scope. Higher-level layers
(like norm) derive this list automatically from the model definition.

### Comprehensive Filter System

```typescript ignore
const filters: QueryFilter<User> = {
  // Direct value equality
  '@status': 'active',

  // Comparison operators
  '@age': { $gte: 18, $lt: 65 },
  '@score': { $between: [0, 100] },

  // String operators
  '@email': { $like: '%@gmail.com' },
  '@username': { $ilike: '%ADMIN%' }, // Case-insensitive
  '@name': { $startsWith: 'John' },
  '@filename': { $endsWith: '.pdf' },

  // Array operators
  '@role': { $in: ['admin', 'moderator'] },
  '@status': { $nin: ['banned', 'deleted'] },

  // Null checks — use $null, not $eq/$ne with null
  '@deletedAt': { $null: true }, // IS NULL
  '@verifiedAt': { $null: false }, // IS NOT NULL

  // Logical operators — $or/$and groups are wrapped in outer parens
  // so precedence with surrounding AND/OR is preserved
  $or: [
    { '@age': { $gte: 18 } },
    { '@verified': true },
  ],
  $and: [
    { '@status': 'active' },
    { '@email': { $startsWith: 'admin' } },
  ],

  // Expression as an operator value
  '@total': {
    $gte: { $$_expression: 'MULTIPLY', args: ['@subtotal', 1.08] },
  },
};
```

**Null inside operator values is rejected.** `$eq: null` / `$ne: null` /
`$in: [null, …]` / `$gt: null` etc. all throw — SQL `= NULL` is always
unknown. A null in a shorthand list (`'@col': ['a', null]`) throws too.
Use `$null: true` / `$null: false` instead. The shorthand
`'@col': null` is still accepted and means `IS NULL`.

**A comparison never matches a NULL, on MongoDB too.**
`{ '@status': { $ne: 'banned' } }` skips rows whose `status` is NULL —
or, on MongoDB, missing — on every dialect; add
`{ '@status': null }` in an `$or` to include them. See
[NULL in a filter](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility#null-in-a-filter).

**`boolean` columns only take the three shorthand forms** — a literal
(`'@active': true`), an array (`'@active': [true, false]`, implicit
`$in`), or `null` (implicit `$null: true`). The `{ $eq: … }`-style
operator-object syntax does not type-check on a boolean column at all;
see [Operators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types#operators) for the worked example and
why.

### Correlated EXISTS Filters

`$exists` / `$nexists` express "at least one / no matching row in
another table" without joining — no row fan-out, usable anywhere a
filter is (SELECT / COUNT / UPDATE / DELETE `where`, nested in
`$and` / `$or`):

```typescript
import type { QueryFilter } from '@tundralibs/oql';

type User = { id: number; status: string };

const filters: QueryFilter<User> = {
  '@status': 'active',
  // Users with at least one paid order…
  $exists: {
    table: 'orders',
    on: { '@userId': '@id' }, // orders.userId = <outer>.id
    where: { '@total': { $gte: 100 } },
  },
  // …and no chargebacks.
  $nexists: {
    table: 'chargebacks',
    on: { '@userId': '@id' },
  },
};
```

Correlation goes through `on` only: keys are **single-segment**
`@column` refs into the subquery table (it runs under a fixed internal
alias), values are outer column refs — or literals when the name does
not resolve in the outer scope. The optional `where` filters the
subquery table locally (literals only); expression objects are
rejected in `on`. A node nested in another node's `where` correlates
to that parent subquery: a bare `'@name'` value in its `on` is the
parent table's column. Emits native `EXISTS (SELECT 1 …)` on
Postgres/MariaDB/SQLite. On MongoDB a SELECT or COUNT runs it as a
`$lookup` stage and returns the same rows; an UPDATE or DELETE
**throws** `DialectUnsupportedError`, because `updateMany` and
`deleteMany` cannot carry a pipeline stage, and so does a nested node
correlated to its parent. See
[Compatibility Matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility).

### JOIN Support

Joined-table columns are referenced with the `'@RelAlias.@column'`
form throughout the query — projection, where, having, orderBy, and
join `on` conditions all expect the same shape. Both segments carry
the `@` prefix so the parser can tell a column reference from a
literal string regardless of where the reference appears. A reference
that names a join alias with the column's `@` missing, `'@RelAlias.column'`,
throws `OqlError` with code `INVALID_COLUMN_REF` on every engine.

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; username: string };

const query: Query<'SELECT', User, {
  orders: { userId: number; total: number };
  profiles: { userId: number; bio: string };
}> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'username'],
  joins: {
    'orders': {
      type: 'LEFT',
      table: 'orders',
      columns: ['userId', 'total'],
      on: { '@orders.@userId': '@id' },
    },
    'profiles': {
      type: 'INNER',
      table: 'profiles',
      columns: ['userId', 'bio'],
      on: { '@profiles.@userId': '@id' },
    },
  },
  projection: {
    '@id': true,
    '@username': true,
    '@orders.@total': 'orderTotal',
    '@profiles.@bio': 'userBio',
  },
  where: {
    '@orders.@total': { $gte: 100 }, // filters on joined columns also use the same form
  },
};
```

A column pair in `on` never matches when either side is `NULL`. To
match rows whose key is `NULL` on both sides, list that `on` key in the
join's `nullSafe` array (`nullSafe: ['@orders.@userId']`); the
[JOINs section of the Compatibility Matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility#joins)
gives the operator each dialect uses.

`orderBy` takes a joined column whether or not it is projected:
`orderBy: { '@orders.@total': 'DESC' }`. In a query grouped by
`aggregates` or by a projected join alias, an unprojected joined column
orders each group by its smallest value for `ASC` and its largest for
`DESC`. Where `NULL` sorts depends on the engine; see
[Ordering by a joined column](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility#ordering-by-a-joined-column).

On MongoDB a join leaves the joined documents in an array on each base
document, and `RIGHT` and `FULL` throw. MariaDB has no `FULL` join and
throws. See the
[JOINs section of the Compatibility Matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility#joins).

### JSON Column Filtering

JSON / JSONB columns are typed as `Record<string, unknown>` at the
filter level. Whole-value filtering is supported — null checks, exact
matches, and the value-comparison operators (`$eq`, `$ne`, `$in`,
`$nin`, `$null`) — but the string and numeric operator families
(`$like`, `$gt`, etc.) intentionally don't apply.

```typescript ignore
type Doc = { id: number; payload: Record<string, unknown> };

const filters: QueryFilter<Doc> = {
  // null check on the column
  '@payload': null,
  // exact-record match
  '@payload': { kind: 'invoice', total: 99 },
  // operator form
  '@payload': { $null: true },
  '@payload': { $eq: { kind: 'invoice' } },
  '@payload': { $in: [{ kind: 'invoice' }, { kind: 'receipt' }] },
};
```

**A JSON column that holds a list needs `$eq`.** A bare array is always
the `$in` shorthand, "any of these values", so it never means "equals this
list":

```typescript ignore
'@tags': { $eq: ['a', 'b'] }           // the list is exactly ["a","b"]
'@tags': { $in: [['a', 'b'], ['c']] }  // it is one of these two lists
'@tags': ['a', 'b']                    // wrong: tags = 'a' OR tags = 'b'
```

Postgres refuses the last one as invalid JSON, MariaDB and SQLite match no
list, and MongoDB matches a list that contains `'a'` or `'b'`.

**Operator vs. literal-record ambiguity.** Because a JSON payload may
itself contain `$`-prefixed keys, `'@payload': { $eq: 1 }` could
_structurally_ mean "match payload column against the record
`{ $eq: 1 }`" or "use the `$eq` operator with value `1`". At runtime
OQL resolves this in favour of the operator interpretation — any
top-level `$`-prefixed key inside a filter value is treated as an
operator. If you genuinely need to exact-match a JSON document that
contains operator-shaped keys, wrap it explicitly in `$eq`:

```typescript ignore
// Means: payload exactly equals { $eq: 1, foo: 'bar' }
'@payload': { $eq: { $eq: 1, foo: 'bar' } }
```

**JSON path filtering.** Matching against a value _inside_ the JSON
document — `payload.kind`, etc. — is supported at runtime with the
`@col.@key` key form (deeper paths allowed: `@col.@a.@b`), where `col`
is a declared column of the base table:

```typescript ignore
const pathFilters: QueryFilter = {
  '@payload.@kind': { $eq: 'invoice' },
  '@payload.@meta.@region': { $in: ['EU', 'US'] },
  '@payload.@customer': { $startsWith: 'ACME' },
};
```

The SQL translators emit the dialect's native extraction
(`"payload"->>'kind'` on Postgres, `json_extract(...)` on SQLite,
`JSON_UNQUOTE(JSON_EXTRACT(...))` on MariaDB); MongoDB uses its native
dotted path. JSON-path keys take a **restricted operator set** — `$eq`,
`$ne`, `$null`, `$in`/`$nin`, and the LIKE/substring family; the ordered
comparisons (`$gt`, `$lt`, `$between`, …) are rejected because extraction
yields dialect-dependent value types. A join alias with the same name as
a column always wins the dotted syntax, and only identifier-shaped JSON
keys are expressible, so a path does not reach the items of a list. See the
[translator guide](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Translator#json-path-filtering) for
the emitted SQL, precedence rules, and the full v1 limitation list.

At the type level, path keys appear in the typed filter surface only when
the JSON column's nested shape is itself typed; an open
`Record<string, unknown>` column exposes just the whole-value keys shown
above, so path filters on it are validated at runtime.

### Deduplication (`DISTINCT`)

`SELECT { distinct: true }` emits `SELECT DISTINCT` over the
projection; `COUNT { distinct: ['col'] }` emits `COUNT(DISTINCT col)`
(exactly one declared column — multi-column DISTINCT counts are not
portable across dialects). `distinct: true` is **rejected** alongside
`aggregates` or a join-alias projection: those trigger an automatic
GROUP BY that already deduplicates. MongoDB throws for `distinct: true`
— build an explicit `$group` pipeline instead.

### Locking the Rows You Read (`forUpdate`)

`SELECT { forUpdate: true }` ends the statement with `FOR UPDATE`. Until
the transaction ends, no other transaction can change or delete the rows
it returned. Run it inside a transaction: outside one, the lock ends with
the statement.

```typescript
import type { Query } from '@tundralibs/oql';
import { PostgresTranslator } from '@tundralibs/oql/translator';

type Payout = { id: number; status: string };

const query: Query<'SELECT', Payout> = {
  type: 'SELECT',
  table: 'payouts',
  columns: ['id', 'status'],
  projection: { '@id': true, '@status': true },
  where: { '@id': 42 },
  forUpdate: true,
};

const { sql } = new PostgresTranslator().select(query);
// SELECT "id" AS "id", "status" AS "status" FROM "payouts" WHERE "id" = :p_0: FOR UPDATE
```

Postgres and MariaDB / MySQL lock rows. SQLite and MongoDB have no lock
to take on a read, so their translators throw `DialectUnsupportedError`.
The validator rejects `forUpdate: true` with `joins`, `aggregates` or
`distinct`, and on a SELECT inside a view, an `INSERT_FROM_QUERY` or an
`$exists`.

### Aggregation Functions

```typescript
import { assertQuery, type Query } from '@tundralibs/oql';

type Order = { id: number; userId: number; total: number };

const query: Query<'SELECT', Order> = {
  type: 'SELECT',
  table: 'orders',
  columns: ['id', 'userId', 'total'],
  aggregates: {
    'totalRevenue': { $$_aggregate: 'SUM', column: '@total' },
    'orderCount': { $$_aggregate: 'COUNT', column: '@id' },
    'avgOrder': { $$_aggregate: 'AVG', column: '@total' },
  },
  projection: {
    '@userId': true,
    '@totalRevenue': true,
    '@orderCount': true,
    '@avgOrder': true,
  },
};

// `having` filters on the aggregate alias `@totalRevenue`, which is
// not a column of `Order`. TypeScript can't tie a filter key to a
// sibling `aggregates` entry, so that scoping rule is enforced by
// `assertQuery` at runtime: every `having` key must name a declared
// aggregate, and `having` without `aggregates` is rejected outright.
assertQuery({ ...query, having: { '@totalRevenue': { $gte: 1000 } } });
```

### Expression System

Compute values within queries:

```typescript
import type { Query } from '@tundralibs/oql';

type Product = { name: string; price: number; quantity: number };

const query: Query<'SELECT', Product> = {
  type: 'SELECT',
  table: 'products',
  columns: ['name', 'price', 'quantity'],
  expressions: {
    'totalValue': {
      $$_expression: 'MULTIPLY',
      args: ['@price', '@quantity'],
    },
    'discountedPrice': {
      $$_expression: 'SUBTRACT',
      args: ['@price', { $$_expression: 'MULTIPLY', args: ['@price', 0.1] }],
    },
  },
  projection: {
    '@name': true,
    '@totalValue': 'inventoryValue',
    '@discountedPrice': 'salePrice',
  },
};
```

## Supported Databases

### SQL Databases

- **PostgreSQL** - Full support for all features including JSON path filters
- **MariaDB/MySQL** - Full support with MariaDB-specific optimizations;
  `new MariaTranslator({ flavour: 'mysql' })` writes MySQL's spelling where
  the two differ
- **SQLite** - Full support with SQLite-specific syntax

### NoSQL Databases

- **MongoDB** - Translates to MongoDB aggregation pipeline and CRUD operations

**Note:** While OQL aims for cross-database compatibility, some features have dialect-specific behavior. See [Compatibility Matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility) for detailed information on feature support, graceful degradation, and dialect-specific differences.

## Security

OQL parameterises every user-supplied value by default, which closes
the SQL-injection path. Three cases callers need to know up front:

### A string value that names a column is a column reference

A filter or `SET` value `'@name'` reads the column `name` when the table
has one, so `{ '@token': '@token' }` compares the column with itself and
matches every row. A value that comes from outside the program goes in a
`LITERAL`, which is always bound as data:

```typescript ignore
where: { '@token': { $eq: { $$_expression: 'LITERAL', args: input } } }
```

`LITERAL` is taken under an operator (`$eq`, `$ne`, `$gt`, …) and as a
written value; it is not taken as a shorthand value or inside `$in`.

Its `args` may also be a JSON object or array, bound whole the way a
write binds it. That compares a JSON column with a value, and each
engine compares in its own way: PostgreSQL `jsonb` by value, whatever
the key order or spacing (its `json` type has no equality and the
statement fails); MariaDB and SQLite, which hold JSON as text, by the
text the driver serialises, so key order counts; MySQL, with flavour
`'mysql'`, by value, as the value is cast to `JSON`; MongoDB by document,
key order included.

```typescript ignore
where: { '@meta': { $eq: { $$_expression: 'LITERAL', args: { plan: 'pro' } } } }
```

### Column-level crypto is a passthrough on SQLite and MongoDB

`HASH`, `ENCRYPT`, and `DECRYPT` expressions emit the input **unchanged**
on SQLite and MongoDB — neither has a built-in cryptographic primitive
on the database side. The query still runs and the column round-trips
cleanly, but the **stored value is plaintext**.

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; password: string };

// Looks like it hashes on every dialect…
const insert: Query<'INSERT', User> = {
  type: 'INSERT',
  table: 'users',
  columns: ['id', 'password'],
  data: {
    id: 1,
    password: { $$_expression: 'HASH', args: 'plaintext-password' },
  },
};
// Postgres / MariaDB → SHA-256 stored
// SQLite / Mongo    → plaintext stored
```

If you need at-rest hashing or encryption that works on every dialect,
do it **client-side before the call**. Do not rely on `HASH` / `ENCRYPT`
unless you've pinned the dialect to Postgres or MariaDB. See the
"HASH / ENCRYPT / DECRYPT gotcha" section in
[docs/OQL-Compatibility.md](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility) for the per-dialect
behaviour table.

### View bodies inline literals

`CREATE_VIEW` and `ALTER_VIEW` cannot carry placeholders portably
(SQLite + Postgres reject `:p_1:` inside a stored view body; MariaDB
tolerates them but stores the bound value as a literal anyway). The
translator therefore inlines literals into the view body, escaping
single quotes (`O'Brien` → `'O''Brien'`). Non-finite numbers and
non-serializable values throw rather than being inlined.

Anything user-controlled going into a view definition is therefore not
parameterised. Treat view-body construction like raw SQL: never accept
arbitrary user input as a view filter without your own validation.

## Runtime Validation

All queries can be validated before execution — this is the safety net
for queries assembled dynamically (from user input, a query builder, or
anything that bypasses TypeScript's compile-time `Query<QT, PT, LT>`
checking). The validators enforce cross-property rules TypeScript's type
system can't express on its own, for example:

- Every column referenced anywhere in the query (WHERE, joins,
  aggregates, expressions, ORDER BY, HAVING) must be listed in `columns`.
- `having` may only filter on a declared `aggregates` alias, and is
  rejected outright on `COUNT` (no GROUP BY to filter against).
- `distinct: true` conflicts with `aggregates` or a join-alias
  projection — both already trigger an implicit GROUP BY.
- `forUpdate: true` conflicts with `joins`, `aggregates` and `distinct`.
- `$exists` / `$nexists` `on` keys are restricted to single-segment
  `@column` refs and reject Expression values.
- Filter/expression nesting is capped at depth 10 by default, to guard
  against runaway recursion.
- Every DDL validator rejects an unrecognized property as a typo-catcher.

See [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts) for the full per-query-type
constraint list — including the one gap worth knowing up front:
operator-to-column-type gating (`$like` only on strings, `$gt` only on
numeric/date) is a **TypeScript-only** guarantee. `assertQuery` does
**not** re-check it at runtime — see the note under
[Operators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts#operators).

A validator throws `TypeError`, with three exceptions that throw `OqlError`.
A date expression with a `unit` outside its allowed set throws code
`INVALID_TIME_UNIT`, the same error a translator throws for it. An `UPDATE`
or `DELETE` filter key that reaches through a join, such as `'@Items.@sku'`,
throws code `RELATION_FILTER_UNSUPPORTED`. A joined column written without
its second `@`, such as `'@Profile.bio'`, throws code `INVALID_COLUMN_REF`.

```typescript
import type { Query } from '@tundralibs/oql';
import { assertInsert, assertSelect } from '@tundralibs/oql/asserts';

declare const query: Query<'SELECT'>;

try {
  assertSelect(query);
  // Query is valid, safe to execute
} catch (error) {
  // Query validation failed
  console.error((error as Error).message);
}
```

## Examples

### SELECT with Filtering

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; email: string; createdAt: Date };

const query: Query<'SELECT', User> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email', 'createdAt'],
  projection: {
    '@id': true,
    '@email': true,
    '@createdAt': 'joined',
  },
  where: {
    $and: [
      { '@email': { $like: '%@company.com' } },
      { '@createdAt': { $gte: new Date('2024-01-01') } },
    ],
  },
  orderBy: { '@createdAt': 'DESC' },
  limit: 100,
};
```

### INSERT with Expressions

```typescript
import type { Query } from '@tundralibs/oql';

type Order = { userId: number; total: number; createdAt: Date };

const query: Query<'INSERT', Order> = {
  type: 'INSERT',
  table: 'orders',
  columns: ['userId', 'total', 'createdAt'],
  data: {
    userId: 123,
    total: 99.99,
    createdAt: { $$_expression: 'NOW' },
  },
};
```

### INSERT / UPDATE: literal payloads vs Expressions

A `data` value is interpreted as an **Expression** when it's a non-Date
object with a top-level `$$_expression` field. Any other object — i.e.
one _without_ that discriminator — is passed through as a **literal
payload** (typical case: JSON / JSONB column values). So is an array: it
is one JSON value, bound as its JSON text on the SQL dialects and kept as
an array on MongoDB. OQL does not know a column's type, so an array sent
to a text column is stored as that text.

```typescript
import type { Query } from '@tundralibs/oql';

type User = {
  id: number;
  profile: Record<string, unknown>;
  createdAt: Date;
};

const query: Query<'INSERT', User> = {
  type: 'INSERT',
  table: 'users',
  columns: ['id', 'profile', 'createdAt'],
  data: {
    id: 1,
    // literal: no $$_expression field, passed through as JSON
    profile: { displayName: 'Alice', bio: 'hi' },
    // Expression: $$_expression discriminator triggers SQL function emission
    createdAt: { $$_expression: 'NOW' },
  },
};
```

The discriminator key is deliberately `$$_expression` (and
`$$_aggregate` for Aggregates) — `$$`-prefixed identifiers are
reserved for OQL's internal markers and won't collide with anything
in a real JSON payload. No escape hatch is needed.

### UPDATE with WHERE Clause

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; email: string; updatedAt: Date };

const query: Query<'UPDATE', User> = {
  type: 'UPDATE',
  table: 'users',
  columns: ['id', 'email', 'updatedAt'],
  data: {
    email: 'newemail@example.com',
    updatedAt: { $$_expression: 'NOW' },
  },
  where: { '@id': 123 },
};
```

### UPSERT with Conflict Resolution

```typescript
import type { Query } from '@tundralibs/oql';

type User = { id: number; email: string; username: string };

const query: Query<'UPSERT', User> = {
  type: 'UPSERT',
  table: 'users',
  columns: ['id', 'email', 'username'],
  data: {
    id: 123,
    email: 'user@example.com',
    username: 'john_doe',
  },
  conflictKeys: ['@id'],
  updateOnConflict: ['@email', '@username'],
};
```

### Insert From a Query

`INSERT_FROM_QUERY` (`INSERT INTO ... SELECT ...`) appends the rows a
SELECT produces into another table — no `data`, the rows come from
`query`.

**The target `columns` and the source SELECT's `projection` are matched
positionally, by count — never by name.** `assertInsertFromQuery` only
checks the two lists have equal length; get the order wrong and values
land in the wrong columns with no error.

```typescript
import { assertQuery, type Query } from '@tundralibs/oql';

type OrderHistory = { id: number; userId: number; total: number };

const query: Query<'INSERT_FROM_QUERY', OrderHistory> = {
  type: 'INSERT_FROM_QUERY',
  table: 'order_history',
  // 1st↔1st, 2nd↔2nd, 3rd↔3rd against the source projection below.
  columns: ['id', 'userId', 'total'],
  query: {
    type: 'SELECT',
    table: 'orders',
    columns: ['id', 'userId', 'total', 'status'],
    projection: { '@id': true, '@userId': true, '@total': true },
    where: { '@status': 'completed' },
  },
};

assertQuery(query);
```

On MongoDB this compiles to an aggregation over the **source** collection
ending in `$merge` (append) rather than `$out` (which would replace the
whole target collection) — see the "INSERT … SELECT" section of the
[Compatibility Matrix](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility) for the full per-dialect
breakdown.

## Documentation

- [Type System](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Types) - Complete type definitions
- [Validators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Asserts) - Runtime validation
- [Translators](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Translator) - SQL/NoSQL translation
- [Errors](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Errors) - Error classes and stable error codes
- [Compatibility](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Compatibility) - Database compatibility matrix
- [Upgrade notes](https://github.com/TundraSoft/TundraLibs/wiki/OQL-Upgrading) - Results and errors that changed between releases

## Performance

- **Zero runtime overhead** for TypeScript types (compile-time only)
- **Minimal validation cost** - validators are optimized for speed
- **Efficient translation** - translators use parameter binding for security and performance
- **98%+ test coverage** - thoroughly tested for reliability

## License

MIT
