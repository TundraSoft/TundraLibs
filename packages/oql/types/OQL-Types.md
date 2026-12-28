# OQL Types

Type definitions for Object Query Language queries.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Table of Contents

- [Overview](#overview)
- [Installation](#installation)
- [Core Types](#core-types)
- [Query Types](#query-types)
- [Filter Types](#filter-types)
- [Expression Types](#expression-types)
- [Aggregate Types](#aggregate-types)
- [Usage Examples](#usage-examples)

## Overview

The OQL type system provides comprehensive TypeScript types for defining database queries. All types are fully generic and support custom table schemas with complete type inference.

These types validate a query's **shape** — which properties exist, which columns a schema declares, and what each operator accepts. Rules that span sibling properties are validated by `assertQuery` at **runtime**, because TypeScript cannot express a constraint from one property onto another: that a `having` key names an aggregate declared in `aggregates`, that `having` is only used alongside `aggregates`, and that every column referenced anywhere in the query appears in `columns`. A query that type-checks is well-formed, not necessarily well-scoped — run `assertQuery` before translating.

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

## Core Types

### Query<QT, PT, LT>

`Query` is the single exported query type. There are **no** separate
`SelectQuery` / `InsertQuery` / `UpdateQuery` / `UpsertQuery` symbols —
each operation is a conditional branch of `Query`, discriminated on the
`QT` (query-type) parameter.

```typescript ignore
export type Query<
  QT extends QueryTypes = QueryTypes,
  PT extends TableType = TableType,
  LT extends Record<string, TableType> = Record<string, TableType>,
>;
```

- `QT` — the query type (`'SELECT'`, `'INSERT'`, …; see `QueryTypes`).
- `PT` — the primary table schema (column name → type).
- `LT` — the linked/joined tables schema (table name → its schema).
  Defaults to a permissive `Record<string, TableType>`; pass it
  explicitly to get precise joined-column typing, e.g.
  `Query<'SELECT', Order, { users: { id: number; email: string } }>`.

```typescript
import type { Query } from '@tundralibs/oql';

type User = {
  id: number;
  email: string;
  username: string;
};

const selectQuery: Query<'SELECT', User> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'email'],
  projection: { '@id': true, '@email': true },
};
```

### QueryTypes

Union type of all supported query types:

```typescript
type QueryTypes =
  | 'SELECT'
  | 'INSERT'
  | 'UPDATE'
  | 'DELETE'
  | 'UPSERT'
  | 'COUNT'
  | 'INSERT_FROM_QUERY'
  | 'CREATE_SCHEMA'
  | 'DROP_SCHEMA'
  | 'CREATE_TABLE'
  | 'DROP_TABLE'
  | 'ALTER_TABLE'
  | 'TRUNCATE'
  | 'CREATE_INDEX'
  | 'DROP_INDEX'
  | 'CREATE_VIEW'
  | 'DROP_VIEW'
  | 'ALTER_VIEW'
  | 'REFRESH_MATERIALIZED_VIEW';
```

### ColumnIdentifier

Type for referencing columns using `@` prefix:

```typescript
type ColumnIdentifier = `@${string}`;
```

The type itself is just `` `@${string}` `` — TypeScript template
literals can't fully model the qualified form, so the structure of the
qualified reference is enforced by the runtime validator. Two formats
are supported:

- `@columnName` — direct column reference.
- `@tableName.@columnName` — qualified reference. **Each segment is
  individually `@`-prefixed** — there is a second `@` on the column
  part.

```typescript
import type { ColumnIdentifier } from '@tundralibs/oql';

// Examples:
const col1: ColumnIdentifier = '@id'; // OK
const col2: ColumnIdentifier = '@users.@email'; // OK (note the second @)
const col3: ColumnIdentifier = '@orders.@total'; // OK
// const bad: ColumnIdentifier = '@users.email';  // ❌ missing '@' on column
```

## Query Types

There is no standalone `SelectQuery` / `InsertQuery` / `UpdateQuery` /
`UpsertQuery` type. The shapes below are **branches of `Query<QT, PT,
LT>`**, selected by the `type` discriminant. They share a common DML
preamble (`table`, optional `schema`, and `columns: Array<keyof PT>`).

### SELECT branch — `Query<'SELECT', PT, LT>`

```typescript ignore
{
  type: 'SELECT';
  table: string;
  schema?: string;
  columns: Array<keyof PT>;
  // Optional SELECT DISTINCT. Rejected (validator throws) when combined
  // with `aggregates` or a join-alias projection (JSON_ROW auto-expand)
  // — the automatic GROUP BY those trigger already deduplicates.
  distinct?: boolean;
  // REQUIRED. Keys are @-prefixed identifiers (columns / expressions /
  // aggregates / joined columns). Values: true or a string alias.
  projection: Record<string, boolean | string>;
  where?: QueryFilter<PT & FlattenEntity<LT, '', '@'>>;
  joins?: Joins<PT, LT>;
  aggregates?: Record<string, Aggregates<PT & LT>>;
  expressions?: Record<string, Expressions<PT & LT>>;
  having?: QueryFilter<PT & FlattenEntity<LT, '', '@'>>;
  orderBy?: Record<ColumnIdentifier, 'ASC' | 'DESC'>;
  limit?: number;
  offset?: number;
  // FOR UPDATE: locks the returned rows until the transaction ends.
  // Rejected with joins, aggregates or distinct; SQLite and MongoDB throw.
  forUpdate?: boolean;
}
```

The `COUNT` branch shares the same preamble plus optional
`expressions` / `joins` / `where`, and adds
`distinct?: [keyof PT]` — a single-element tuple naming ONE declared
column, emitted as `COUNT(DISTINCT col)` (multi-column DISTINCT
counts are not portable across dialects, so exactly one column is
enforced). It has **no `having`**: a COUNT yields a single scalar with
no GROUP BY, so there is no aggregate alias to filter on — the validator
rejects a stray `having`. Use a `SELECT` with `aggregates` + `having`
for post-aggregation filtering.

### INSERT branch — `Query<'INSERT', PT>`

`data` is **required** (not `Partial`). Each value may be a literal OR
an expression returning that column's type. An optional `projection`
(`RETURNING`) lists plain column names.

```typescript ignore
{
  type: 'INSERT';
  table: string;
  schema?: string;
  columns: Array<keyof PT>;
  // Required. Single object or array. Values may be literals or
  // expressions (DataWithExpressions<PT>).
  data: DataWithExpressions<PT> | Array<DataWithExpressions<PT>>;
  // Optional RETURNING — plain column names, no @ prefix.
  projection?: ReadonlyArray<keyof PT & string>;
}
```

### UPDATE branch — `Query<'UPDATE', PT>`

`data` is `PartialDataWithExpressions<PT>` — only the columns to update,
and each value may be a literal OR an expression. There is no
`columns`-keyed `RETURNING`/`projection` on `UPDATE`.

```typescript ignore
{
  type: 'UPDATE';
  table: string;
  schema?: string;
  columns: Array<keyof PT>;
  // Only the columns to update; values may be literals or expressions.
  data: PartialDataWithExpressions<PT>;
  where?: QueryFilter<PT>;
  // Optional expression aliases referenceable as @key in filters.
  expressions?: Record<string, Expressions<PT>>;
}
```

### UPSERT branch — `Query<'UPSERT', PT>`

Like `INSERT`, `data` values may be expressions, and an optional
`projection` (`RETURNING`) is available. `conflictKeys` and
`updateOnConflict` use `@`-prefixed identifiers.

```typescript ignore
{
  type: 'UPSERT';
  table: string;
  schema?: string;
  columns: Array<keyof PT>;
  data: DataWithExpressions<PT> | Array<DataWithExpressions<PT>>;
  conflictKeys: ColumnIdentifier[];
  updateOnConflict?: ColumnIdentifier[]; // copied from the incoming row
  updateSet?: DataWithExpressions<PT>; // explicit values on conflict
  // Optional RETURNING — same semantics as INSERT.
  projection?: ReadonlyArray<keyof PT & string>;
}
```

### INSERT_FROM_QUERY branch — `Query<'INSERT_FROM_QUERY', PT>`

`INSERT INTO <table> (<columns>) SELECT ... FROM <source>` — append rows
produced by a SELECT into `table`. There is no `data`; the source rows
come from `query`.

```typescript ignore
{
  type: 'INSERT_FROM_QUERY';
  table: string;
  schema?: string;
  columns: Array<keyof PT>;
  // Source SELECT. Its `projection` supplies the values, positionally.
  query: Query<'SELECT', TableType, Record<string, TableType>>;
}
```

**`columns` and `query.projection` are matched positionally, by count —
not by name.** `assertInsertFromQuery` only checks that the two lists
have the same length; the Nth target column receives the Nth projected
value regardless of what either is called. Order `columns` to line up
with `projection`'s key order, or the insert silently writes values into
the wrong columns.

```typescript
import { assertQuery, type Query } from '@tundralibs/oql';

type OrderHistory = { id: number; userId: number; total: number };

const query: Query<'INSERT_FROM_QUERY', OrderHistory> = {
  type: 'INSERT_FROM_QUERY',
  table: 'order_history',
  // Position 1↔1, 2↔2, 3↔3 against the source projection below — the
  // names happen to match here, but assertInsertFromQuery does not
  // check that; only the count is checked.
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

## Filter Types

### QueryFilter<PT, FPT>

Main filter type for WHERE and HAVING clauses. It combines boolean
composition (`$and` / `$or`), correlated subquery predicates
(`$exists` / `$nexists`), and per-column operators
(`FilterOperator`). The per-column operators are keyed by the
**flattened** entity keys (the `@`-prefixed column identifiers). There
is **no `$not`** member.

```typescript ignore
type QueryFilter<
  PT extends TableType = TableType,
  FPT extends FlattenEntity<PT, '', '@'> = FlattenEntity<PT, '', '@'>,
> = {
  $and?: Array<QueryFilter<PT, FPT>>;
  $or?: Array<QueryFilter<PT, FPT>>;
  $exists?: ExistsFilter<PT, FPT>;
  $nexists?: ExistsFilter<PT, FPT>;
} & FilterOperator<PT, FPT>;
```

### ExistsFilter

The `$exists` / `$nexists` payload — a correlated
`EXISTS (SELECT 1 FROM <table> AS __exists__ WHERE …)` /
`NOT EXISTS (…)` subquery predicate. The Mongo translator runs it as
a `$lookup` stage on SELECT and COUNT, and throws on UPDATE and DELETE.

```typescript ignore
type ExistsFilter<PT, FPT> = {
  table: string; // subquery table
  schema?: string; // optional subquery table schema
  // Correlation map: subquery column → outer column ref or literal.
  // Keys are single-segment '@column' refs into the subquery table
  // (the internal __exists__ alias is implicit). Values follow the
  // join-value rule: an '@x' string is an outer column reference iff
  // `x` names a column in the outer scope; `null` is an IS NULL check;
  // anything else is a parameterised literal. Expressions are NOT
  // allowed here. In a node nested in another node's `where`, the outer
  // scope is the parent subquery's table: a bare '@x' is its column.
  on: Record<`@${string}`, null | ColumnTypes | (keyof FPT & string)>;
  // `on` keys compared NULL-safely: the pair also matches when both
  // sides are NULL. Each must be an `on` key whose value is an '@'
  // reference.
  nullSafe?: Array<`@${string}`>;
  // Optional filter over the subquery table's own columns. Keys are
  // qualified with the __exists__ alias at translate time; values are
  // always literals/expressions — correlation happens only via `on`.
  where?: QueryFilter;
};
```

```typescript ignore
// Users that have at least one paid order:
where: {
  $exists: {
    table: 'orders',
    on: { '@userId': '@id' },      // orders.userId = users.id
    where: { '@status': 'paid' },  // orders.status = 'paid'
  },
}
```

### Operators

Comparison and value operators. The operator surface is **gated by
the column's TS type** — string-only operators don't apply to numeric
columns:

| Operator                                                                        | Available on                                       |
| ------------------------------------------------------------------------------- | -------------------------------------------------- |
| `$eq`, `$ne`, `$in`, `$nin`, `$null`                                            | every column type                                  |
| `$gt`, `$gte`, `$lt`, `$lte`, `$between`                                        | `string`, `number`, `bigint`, `Date`, `Uint8Array` |
| `$like`, `$nlike`, `$ilike`, `$nilike`, `$startsWith`, `$endsWith`, `$contains` | `string`                                           |

A string column orders by its collation, which each engine sets its own
way, so the same `$gt` can return different rows on two engines. A
`Uint8Array` binds as bytes; SQLite, Postgres and MariaDB order bytes one
byte at a time, while MongoDB orders binary data by length first, so
`$gt` there can return different rows too. A
`bigint` column also takes a `number` wherever it takes a literal; above
`Number.MAX_SAFE_INTEGER` pass a `bigint`, because the number has
already lost precision. Every list (`$in`, `$nin`, `$between`, `$and`,
`$or`, the array form) is read-only in the type, so a filter kept as an
`as const` constant fits.

Plus three non-object filter forms accepted on every column:

- A direct literal value (`'@status': 'active'`) — implicit `$eq`.
- An array of values (`'@status': ['active', 'pending']`) — implicit `$in`.
- `null` — implicit `$null: true`.

**`boolean` columns cannot use the operator-object form at all** — not
even `$eq`/`$ne`/`$in`/`$nin`/`$null`. `Operators<T>`'s object branch is
gated by `T extends string` or `T extends Date | number | bigint`;
neither holds for `boolean`, so the object branch resolves to `never`
and only the three non-object shorthand forms above type-check on a
boolean column:

```typescript
import type { QueryFilter } from '@tundralibs/oql';

type Account = { id: number; active: boolean };

const isActive: QueryFilter<Account> = { '@active': true }; // OK — implicit $eq
const eitherState: QueryFilter<Account> = { '@active': [true, false] }; // OK — implicit $in
const isNull: QueryFilter<Account> = { '@active': null }; // OK — implicit $null: true
// const bad: QueryFilter<Account> = { '@active': { $eq: true } };
// ❌ TS2353 — '$eq' does not exist on type 'boolean[]'

console.log(isActive, eitherState, isNull);
```

This is a compile-time-only restriction — see the note on the
[Operators validator](../asserts/OQL-Asserts.md#operators) in the
asserts doc: the runtime validator does not re-check operator-to-column-type
applicability, so a boolean filter built dynamically (bypassing the
type checker) will not be caught by `assertQuery` either.

**Null inside operator values is disallowed.** `$eq: null`, `$ne: null`,
`$in: [null, …]`, `$nin: [null, …]` and a null in a shorthand list
(`'@col': ['a', null]`) are rejected at both the type and
runtime levels — SQL `= NULL` / `<> NULL` are always unknown. Use
`$null: true` / `$null: false` for null comparisons. The shorthand
`'@col': null` is still accepted (and means `IS NULL`).

**Expression values are accepted inside operator slots.** Any operator
whose type union includes `Expressions<...>` (the comparison ops
`$eq`/`$ne`/`$gt`/`$gte`/`$lt`/`$lte`/`$between`, and the string ops
`$like`/`$nlike`/`$ilike`/`$nilike`) accepts an Expression object
(`{ $$_expression: 'X', args: ... }`) in place of a literal value:

```typescript ignore
where: {
  '@tax': { $eq: { $$_expression: 'MULTIPLY', args: ['@subtotal', 0.085] } },
}
```

**Column references compare two columns.** A direct value, `$eq`,
`$ne`, `$gt`/`$gte`/`$lt`/`$lte` and either `$between` bound accept
another column of the **same value type** as `'@col'`; a column of a
different type is a compile error. The translators render it as that
column on every dialect (a `$expr` on MongoDB). `$in`/`$nin` lists take
literals only, since MongoDB cannot express a column inside a list.

```typescript
import type { QueryFilter } from '@tundralibs/oql';

type Link = {
  id: number;
  clicks: number;
  cap: number;
  createdAt: Date;
  updatedAt: Date;
};

const overCap: QueryFilter<Link> = { '@clicks': { $gt: '@cap' } };
const edited: QueryFilter<Link> = { '@updatedAt': { $gt: '@createdAt' } };
// const bad: QueryFilter<Link> = { '@createdAt': { $gt: '@clicks' } };
// ❌ a Date column cannot compare against a number column

console.log(overCap, edited);
```

At runtime an `@` string is a column reference only when it names a
column in scope; otherwise it binds as a literal, so user data that
starts with `@` cannot reach an identifier position.

**Pre-declared expression aliases work in WHERE.** Expressions
declared in the SELECT/UPDATE/DELETE/COUNT `expressions:` block are
referenceable by their `@key` alias in WHERE filters — the translator
substitutes the alias with the expression's SQL body at emit time.
Same machinery as aggregates in HAVING. A filter value `'@key'` naming
the alias, alone, in a list or as an operator's value, compares against
the expression's value the same way; in HAVING a value `'@key'` naming an
aggregate does. A value naming an aggregate in WHERE, or an expression in
HAVING, is refused as the key would be. As an expression argument in an
UPDATE or DELETE, `'@key'` names no column, so the database fails on SQL
and the MongoDB translator throws `OqlError` `INVALID_COLUMN_REF`.

**JSON / open-record columns** (`T extends Record<string, unknown>`)
resolve neither the string nor the numeric branch. Only the
value-comparison operators (`$eq`, `$ne`, `$in`, `$nin`, `$null`) plus
the direct/array literal forms are valid for those columns. Because a
JSON payload may itself contain `$`-prefixed keys, runtime treats any
top-level `$`-prefixed key inside a filter value as an operator; wrap
literal JSON documents containing such keys in `$eq` to exact-match
them.

**Joined-table column refs** (`'@RelAlias.@col'`) participate in the
filter shape on `SELECT` and `COUNT` queries (which carry a linked-
tables type parameter `LT`). `UPDATE`, `DELETE`, `INSERT`,
`INSERT_FROM_QUERY`, and `UPSERT` filters operate strictly on the primary
table's columns — joins are not part of their filter shape.

### JoinDetails

Configuration for a single joined table. `table` and `columns` are
**required**; `type` is **optional** and there is **no `'FULL OUTER'`**
value (the full-join value is `'FULL'`):

```typescript ignore
type JoinDetails<
  PT extends TableType = TableType,
  LT extends Record<string, TableType> = Record<string, TableType>,
  JT extends TableType = TableType,
> = {
  table: keyof LT;
  schema?: string;
  // Required. Must list every column from this joined table that is
  // referenced elsewhere in the query.
  columns: Array<keyof JT>;
  on: JoinFilter<PT, LT>;
  // `on` keys compared NULL-safely: the pair also matches when both
  // sides are NULL. Each must be an `on` key whose value is a column
  // or an expression.
  nullSafe?: Array<keyof JoinFilter<PT, LT>>;
  type?: 'INNER' | 'LEFT' | 'RIGHT' | 'FULL';
};

type Joins<
  PT extends TableType = TableType,
  LT extends Record<string, TableType> = Record<string, TableType>,
> = {
  [K in keyof LT]?: JoinDetails<PT, LT, LT[K]>;
};
```

## Expression Types

### Expressions<T, FT>

`Expressions` is a **generic discriminated union** of expression
branches, each shaped `{ $$_expression: <op>; args: ... }` (operand-less
branches like `NOW` omit `args`). It is **not** the union
`NumericExpressions | StringExpressions | DateExpressions` — those are
separate string-literal name unions (see below).

```typescript ignore
type Expressions<
  T extends TableType = TableType,
  FT extends FlattenEntity<T, '', '@'> = FlattenEntity<T, '', '@'>,
> =
  // numeric — NumericExpressionArg is a numeric column, a number, a bigint, a
  // nested numeric expression (LENGTH and DATE_DIFF included), a
  // UNIX_TIMESTAMP, or a COALESCE, NULLIF or CASE, whose result type only
  // the database knows. ConditionalExpressionArg below is that COALESCE,
  // NULLIF or CASE alone
  | { $$_expression: 'ADD'; args: Array<NumericExpressionArg<T, FT>> } // 1 or more
  | { $$_expression: 'SUBTRACT'; args: Array<NumericExpressionArg<T, FT>> } // 2 or more
  | { $$_expression: 'MULTIPLY'; args: Array<NumericExpressionArg<T, FT>> } // 1 or more
  | { $$_expression: 'DIVIDE'; args: Array<NumericExpressionArg<T, FT>> } // 2 or more
  | { $$_expression: 'MODULO'; args: Array<NumericExpressionArg<T, FT>> } // 2 or more
  // ABS, CEIL, FLOOR and SQRT take exactly 1; ROUND takes 1 or 2, the
  // second its precision. Any other count is refused.
  | { $$_expression: 'ABS'; args: Array<NumericExpressionArg<T, FT>> }
  | { $$_expression: 'CEIL'; args: Array<NumericExpressionArg<T, FT>> }
  | { $$_expression: 'FLOOR'; args: Array<NumericExpressionArg<T, FT>> }
  | { $$_expression: 'ROUND'; args: Array<NumericExpressionArg<T, FT>> }
  | { $$_expression: 'SQRT'; args: Array<NumericExpressionArg<T, FT>> }
  | {
    $$_expression: 'POWER';
    args: {
      base: NumericExpressionArg<T, FT>;
      exponent: NumericExpressionArg<T, FT>;
    };
  }
  // LENGTH takes a string column or any string; DATE_DIFF a Date column
  // or a Date; either also a ConditionalExpressionArg
  | {
    $$_expression: 'LENGTH';
    args:
      | GetColumnByType<FT, string>
      | string
      | ConditionalExpressionArg<T, FT>;
  }
  | {
    $$_expression: 'DATE_DIFF';
    args: {
      from: GetColumnByType<FT, Date> | Date | ConditionalExpressionArg<T, FT>;
      to: GetColumnByType<FT, Date> | Date | ConditionalExpressionArg<T, FT>;
      unit: TimeUnit;
    };
  }
  // date / time
  | {
    $$_expression: 'DATE_ADD';
    args: {
      // a Date column, a Date, a nested NOW / CURRENT_TIMESTAMP(TZ),
      // or a COALESCE, NULLIF or CASE
      date:
        | GetColumnByType<FT, Date>
        | Date
        | {
          $$_expression: 'NOW' | 'CURRENT_TIMESTAMP' | 'CURRENT_TIMESTAMPTZ';
        }
        | ConditionalExpressionArg<T, FT>;
      amount:
        | GetColumnByType<FT, number>
        | number
        | ConditionalExpressionArg<T, FT>;
      unit: TimeUnit;
    };
  }
  | {
    $$_expression: 'DATE_TRUNC';
    args: {
      // a Date column, or a nested DATE_ADD / NOW / CURRENT_TIMESTAMP(TZ) /
      // COALESCE / NULLIF / CASE
      date: GetColumnByType<FT, Date> | Expressions<T, FT>;
      unit: 'DAYS' | 'MONTHS' | 'YEARS';
    };
  }
  | { $$_expression: 'NOW' }
  | { $$_expression: 'CURRENT_DATE' }
  | { $$_expression: 'CURRENT_TIME' }
  | { $$_expression: 'CURRENT_TIMESTAMP' }
  | { $$_expression: 'CURRENT_TIMESTAMPTZ' }
  | { $$_expression: 'UNIX_TIMESTAMP'; unit?: 'seconds' | 'milliseconds' }
  // utility
  | { $$_expression: 'UUID' }
  // string
  // CONCAT, LOWER, UPPER, TRIM, LTRIM and RTRIM also take a
  // ConditionalExpressionArg
  | {
    $$_expression: 'CONCAT';
    args: Array<GetColumnByType<FT, string> | string>;
  }
  | {
    $$_expression: 'TO_STRING';
    args: keyof FT | string | number | bigint | boolean;
  }
  | { $$_expression: 'TO_HEX'; args: GetColumnByType<FT, Uint8Array> | string }
  | { $$_expression: 'LOWER'; args: GetColumnByType<FT, string> | string }
  | { $$_expression: 'UPPER'; args: GetColumnByType<FT, string> | string }
  | { $$_expression: 'TRIM'; args: GetColumnByType<FT, string> | string }
  | { $$_expression: 'LTRIM'; args: GetColumnByType<FT, string> | string }
  | { $$_expression: 'RTRIM'; args: GetColumnByType<FT, string> | string }
  | {
    $$_expression: 'SUBSTR';
    args: {
      string: GetColumnByType<FT, string> | string;
      start: GetColumnByType<FT, number> | number;
      length?: GetColumnByType<FT, number> | number;
    };
  }
  | {
    $$_expression: 'REPLACE';
    args: {
      string: GetColumnByType<FT, string> | string;
      search: GetColumnByType<FT, string> | string;
      replace: GetColumnByType<FT, string> | string;
    };
  }
  | {
    $$_expression: 'LPAD';
    args: {
      string: GetColumnByType<FT, string> | string;
      length: GetColumnByType<FT, number> | number;
      fill?: GetColumnByType<FT, string> | string;
    };
  }
  | {
    $$_expression: 'RPAD';
    args: {
      string: GetColumnByType<FT, string> | string;
      length: GetColumnByType<FT, number> | number;
      fill?: GetColumnByType<FT, string> | string;
    };
  }
  // cryptographic (platform-dependent)
  | {
    $$_expression: 'ENCRYPT';
    args: {
      secret: keyof FT | string;
      data: keyof FT | string | number | bigint | Date | boolean;
    };
  }
  | {
    $$_expression: 'DECRYPT';
    args: {
      secret: keyof FT | string;
      data: keyof FT | string | number | bigint | Date | boolean;
    };
  }
  | {
    $$_expression: 'HASH';
    args: keyof FT | string | number | bigint | Date | boolean;
  }
  // conditional — ConditionalArg is a column, any literal, null, or any
  // nested expression
  | { $$_expression: 'COALESCE'; args: Array<ConditionalArg<T, FT>> }
  | {
    $$_expression: 'NULLIF';
    args: [ConditionalArg<T, FT>, ConditionalArg<T, FT>];
  }
  | {
    $$_expression: 'CASE';
    args: {
      cases: Array<{ when: QueryFilter; then: ConditionalArg<T, FT> }>;
      else?: ConditionalArg<T, FT>;
    };
  };
```

- `T` — the table schema; `FT` — the flattened table type with `'@'`
  column-reference prefixes. Both default so `Expressions` is usable
  without parameters.
- There is no general `CAST`. See
  [Conditional expressions](#conditional-expressions).

### Expression name unions

`NumericExpressions`, `StringExpressions`, and `DateExpressions` are
exported as **string-literal name unions** (the operation names), not
object shapes. They are used to classify the branches of `Expressions`
(e.g. selecting numeric expressions for numeric aggregates).

```typescript
// Expression names that produce a numeric value.
type NumericExpressions =
  | 'ADD'
  | 'SUBTRACT'
  | 'MULTIPLY'
  | 'DIVIDE'
  | 'MODULO'
  | 'ABS'
  | 'CEIL'
  | 'FLOOR'
  | 'ROUND'
  | 'POWER'
  | 'SQRT'
  | 'LENGTH'
  | 'DATE_DIFF';

// Expression names that produce a string value.
type StringExpressions =
  | 'CONCAT'
  | 'TO_STRING'
  | 'TO_HEX'
  | 'LOWER'
  | 'UPPER'
  | 'TRIM'
  | 'LTRIM'
  | 'RTRIM'
  | 'SUBSTR'
  | 'REPLACE'
  | 'LPAD'
  | 'RPAD'
  | 'UUID'
  | 'ENCRYPT'
  | 'DECRYPT'
  | 'HASH';

// Expression names that produce a date/time value.
type DateExpressions =
  | 'NOW'
  | 'CURRENT_DATE'
  | 'CURRENT_TIME'
  | 'CURRENT_TIMESTAMP'
  | 'CURRENT_TIMESTAMPTZ'
  | 'DATE_ADD'
  | 'DATE_TRUNC'
  | 'UNIX_TIMESTAMP';
```

> Note: `LENGTH` and `DATE_DIFF` are classified as **numeric** (they
> return numbers). `UUID` is classified under the string-name union.

### Numeric expressions

Mathematical operations returning a number/bigint: `ADD`, `SUBTRACT`,
`MULTIPLY`, `DIVIDE`, `MODULO`, `ABS`, `CEIL`, `FLOOR`, `ROUND`,
`POWER`, `SQRT`, plus `LENGTH` (character count of a string) and
`DATE_DIFF` (whole time units between two dates). `ADD`/`SUBTRACT`/
`MULTIPLY`/`DIVIDE`/`MODULO`/`ABS`/`CEIL`/`FLOOR`/`ROUND`/`SQRT` take an
array of numeric operands; `POWER` takes `{ base, exponent }`. An operand
is a number, a numeric column, a nested numeric expression, or a nested
`COALESCE`, `NULLIF` or `CASE`.

### String expressions

String operations returning a string: `CONCAT`, `TO_STRING`, `TO_HEX`,
`LOWER`, `UPPER`, `TRIM`, `LTRIM`, `RTRIM`, `SUBSTR`, `REPLACE`, `LPAD`,
`RPAD`.

- `TO_STRING` — `args`: one column or value; its text form. A BIGINT read
  through it keeps every digit inside a JSON aggregate, where a number
  past 2^53 would round.
- `TO_HEX` — `args`: one binary column; its bytes as uppercase hex text,
  `NULL` for `NULL`. Inside a JSON aggregate this keeps every byte.
  MongoDB refuses it, see [TO_HEX](../docs/OQL-Compatibility.md#to_hex).

- `SUBSTR` — `args: { string; start; length? }`. `start` is **1-based**
  (SQL-native); both `start` and `length` accept a number **or** a column
  reference. Omit `length` to extract to the end of the string.
- `REPLACE` — `args: { string; search; replace }`; replaces every
  occurrence of `search`.
- `LPAD` / `RPAD` — `args: { string; length; fill? }`; pad on the left /
  right to reach `length`. `fill` defaults to a space.

> `LENGTH` returns a number, so it lives in the **numeric** category
> (above), not under string.

### Cryptographic expressions

Platform-dependent symmetric crypto and hashing. On PostgreSQL/MariaDB
these map to native functions (pgcrypto/AES, `SHA2`); on SQLite/MongoDB
there is no built-in support and values are stored as-is (encrypt/hash
at the application layer if you need it).

- `ENCRYPT` — `args: { secret; data }`; symmetric encryption.
- `DECRYPT` — `args: { secret; data }`; symmetric decryption (only on
  data encrypted by the same database).
- `HASH` — `args: <value>`; cryptographic hashing.

### Conditional expressions

`COALESCE`, `NULLIF` and `CASE` take arguments of any type: a column, a
literal, `null`, or a nested expression of any kind. They return the
type of those arguments. Numeric expressions accept them as operands, so
`DIVIDE` by a `NULLIF` is one expression. String and date expressions do
not yet accept them as arguments.

- `COALESCE` — `args`: two or more values; the first that is not `NULL`.
- `NULLIF` — `args`: exactly two values; `NULL` when they are equal,
  otherwise the first.
- `CASE` — `args: { cases: Array<{ when; then }>; else? }`. `when` is a
  filter in the same shape as `where`, and `then` is the result of the
  first case that matches. With no match the result is `else`, or `NULL`
  when `else` is omitted. On MongoDB, `when` supports `$and`, `$or` and
  every column operator; `$exists` and `$nexists` throw
  `DialectUnsupportedError`, and so does a pattern operator whose value
  is a column, or a `$like`, `$nlike`, `$ilike` or `$nilike` whose value
  is an expression.

```ts
import type { Query } from '@tundralibs/oql';

const q: Query<'SELECT'> = {
  type: 'SELECT',
  table: 'users',
  columns: ['id', 'name', 'nickname', 'age'],
  expressions: {
    display: {
      $$_expression: 'COALESCE',
      args: ['@nickname', { $$_expression: 'NULLIF', args: ['@name', ''] }],
    },
    tier: {
      $$_expression: 'CASE',
      args: {
        cases: [{ when: { '@age': { $gte: 18 } }, then: 'adult' }],
        else: 'minor',
      },
    },
  },
  projection: { '@id': true, '@display': true, '@tier': true },
};
```

There is no general `CAST`. The engines disagree on what it means:

- **Target types:** SQLite has no DATE or BOOLEAN type, and
  `CAST('2024-01-05' AS DATE)` returns `2024`. MariaDB has no `BOOLEAN`
  target.
- **Failed conversions:** `CAST('12abc' AS INTEGER)` is an error on
  Postgres, but returns `12` on SQLite and MariaDB (MariaDB with a
  warning).
- **Booleans:** MongoDB's `$toBool` turns the string `'false'` into
  `true`.

`TO_STRING` covers the one conversion that behaves the same everywhere.

### Date expressions

Date and time operations returning a Date: `NOW`, `CURRENT_DATE`,
`CURRENT_TIMESTAMP`, `CURRENT_TIMESTAMPTZ`, `DATE_ADD`, `DATE_TRUNC`.
(`DATE_DIFF` returns a number and is classified numeric.) `UNIX_TIMESTAMP`
is a date expression that returns an integer.

SQLite has no date type, so there each of these returns text in place of a
`Date`: ISO 8601 UTC such as `2026-02-01T10:20:30.000Z`, and
`2026-02-01T00:00:00.000Z` for `CURRENT_DATE`. The type per engine
is in [date expression results](../docs/OQL-Compatibility.md#date-expression-results).

`CURRENT_TIME` returns each dialect's own time of day — see
[CURRENT_TIME](../docs/OQL-Compatibility.md#current_time).

- `DATE_ADD` — `args: { date; amount; unit }`; add `amount` units to
  `date` (negative `amount` subtracts). `date` is a column, a `Date`, or a
  nested `NOW` / `CURRENT_TIMESTAMP(TZ)`. Months and years at a month end
  differ on SQLite — see
  [DATE_ADD month end](../docs/OQL-Compatibility.md#date_add-month-end).
- `DATE_DIFF` — `args: { from; to; unit }`; complete time units between
  `from` and `to`, the same number on every dialect — see
  [DATE_DIFF units](../docs/OQL-Compatibility.md#date_diff-units).
- `DATE_TRUNC` — `args: { date; unit }`; the start of the day, month or
  year `date` falls in, for grouping rows by period. `unit` is `'DAYS'`,
  `'MONTHS'` or `'YEARS'`, written as a literal on the node (it is never a
  bound parameter); any other value throws. `date` is a column or a nested
  `DATE_ADD` / `NOW` / `CURRENT_TIMESTAMP(TZ)`, not a `Date` literal.

  The boundary is taken in the zone the engine reads `date` in: UTC on
  SQLite and MongoDB, the stored wall clock for a zone-less column
  (Postgres `TIMESTAMP`, MariaDB `DATETIME`), and the session time zone
  for a Postgres `TIMESTAMPTZ` or a MariaDB `TIMESTAMP`. Run the database
  session in UTC to get the same buckets on every engine.

  ```typescript
  import type { Query } from '@tundralibs/oql';

  // Orders per month.
  const perMonth: Query<'SELECT'> = {
    type: 'SELECT',
    table: 'orders',
    columns: ['id', 'createdAt'],
    expressions: {
      month: {
        $$_expression: 'DATE_TRUNC',
        args: { date: '@createdAt', unit: 'MONTHS' },
      },
    },
    aggregates: { total: { $$_aggregate: 'COUNT' } },
    projection: { '@month': 'month', '@total': 'total' },
    orderBy: { '@month': 'ASC' },
  };
  ```

```typescript
type TimeUnit = 'DAYS' | 'MONTHS' | 'YEARS' | 'HOURS' | 'MINUTES' | 'SECONDS';
```

`TimeUnit` has exactly six values. There is **no `'WEEKS'` or
`'MILLISECONDS'`**.

## Aggregate Types

### AggregateFunction

`AggregateFunction` is a **string-literal union of the aggregate
names** — not an object union:

```typescript
type AggregateFunction =
  | 'COUNT'
  | 'SUM'
  | 'MIN'
  | 'MAX'
  | 'AVG'
  | 'STRING_AGG'
  | 'ARRAY_AGG'
  | 'JSON_ROW';
```

### Aggregates<T, FT>

`Aggregates` is the **generic discriminated union** of aggregate
objects, keyed by `$$_aggregate`. (In a query, aggregates are supplied
as a `Record<string, Aggregates<...>>` — an alias name → aggregate.)

```typescript ignore
type Aggregates<
  T extends TableType = TableType,
  FT extends FlattenEntity<T, '', '@'> = FlattenEntity<T, '', '@'>,
> =
  // COUNT(*) — count all rows. `column`/`distinct` must be absent.
  | { $$_aggregate: 'COUNT'; column?: never; distinct?: never }
  // COUNT(column) / COUNT(DISTINCT column)
  | {
    $$_aggregate: 'COUNT';
    column: keyof FT | Expressions<T, FT>;
    distinct?: boolean;
  }
  // SUM / MIN / MAX / AVG — numeric/date columns, numeric expressions, or
  // a COALESCE, NULLIF or CASE
  | {
    $$_aggregate: 'SUM' | 'MIN' | 'MAX' | 'AVG';
    column:
      | GetColumnByType<FT, number | bigint | Date>
      | Extract<
        Expressions<T, FT>,
        { $$_expression: NumericExpressions | ConditionalExpressions }
      >;
    distinct?: boolean;
  }
  // STRING_AGG — concatenate with a delimiter
  | {
    $$_aggregate: 'STRING_AGG';
    column: keyof FT | Expressions<T, FT>;
    separator?: string;
    distinct?: boolean;
  }
  // ARRAY_AGG — collect into an array
  | {
    $$_aggregate: 'ARRAY_AGG';
    column: keyof FT | Expressions<T, FT>;
    distinct?: boolean;
  }
  // JSON_ROW — aggregate columns into a JSON object with custom keys
  | {
    $$_aggregate: 'JSON_ROW';
    columns: Record<string, keyof FT | Expressions<T, FT>>;
    distinct?: never;
  };
```

- `COUNT(*)` is its own branch where `column` is `never` (must be
  omitted). `COUNT` with a `column` accepts an optional `distinct`.
- `SUM`/`MIN`/`MAX`/`AVG` accept a numeric/Date column, a numeric
  expression, or a `COALESCE`, `NULLIF` or `CASE`.
- `STRING_AGG` carries an optional `separator` (default `','`).
- `JSON_ROW` takes a `columns` **record** (`key → column/expression`),
  not a flat list.

## Usage Examples

### Complex SELECT with Joins and Aggregates

```typescript
import { assertQuery, type Query } from '@tundralibs/oql';

type Order = {
  id: number;
  userId: number;
  total: number;
  createdAt: Date;
};

const query: Query<
  'SELECT',
  Order,
  { users: { id: number; email: string } }
> = {
  type: 'SELECT',
  table: 'orders',
  columns: ['userId', 'total', 'id'],
  joins: {
    users: {
      table: 'users',
      columns: ['id', 'email'],
      type: 'INNER',
      on: { '@users.@id': '@userId' },
    },
  },
  aggregates: {
    'totalRevenue': { $$_aggregate: 'SUM', column: '@total' },
    'orderCount': { $$_aggregate: 'COUNT', column: '@id' },
    'avgOrder': { $$_aggregate: 'AVG', column: '@total' },
  },
  projection: {
    '@userId': 'customerId',
    '@users.@email': 'customerEmail',
    '@totalRevenue': true,
    '@orderCount': true,
    '@avgOrder': true,
  },
  orderBy: {
    '@totalRevenue': 'DESC',
  },
  limit: 100,
};

// `having` filters on the aggregate alias `@totalRevenue`, which is a
// column of neither table. A filter key can't be tied to a sibling
// `aggregates` entry in the type system, so `assertQuery` enforces
// that scoping at runtime instead.
assertQuery({ ...query, having: { '@totalRevenue': { $gte: 1000 } } });
```

### INSERT with Expressions

```typescript
import type { Query } from '@tundralibs/oql';

type Product = {
  id?: number; // database-generated, so optional in `data`
  name: string;
  price: number;
  createdAt: Date;
};

const query: Query<'INSERT', Product> = {
  type: 'INSERT',
  table: 'products',
  columns: ['name', 'price', 'createdAt'],
  data: {
    name: 'Widget',
    price: 19.99,
    createdAt: { $$_expression: 'NOW' },
  },
};
```

### Complex Filters

```typescript
import type { QueryFilter } from '@tundralibs/oql';

type User = {
  age: number;
  status: string;
  role: string;
  email: string;
  deletedAt: Date | null;
};

const complexFilter: QueryFilter<User> = {
  $or: [
    {
      $and: [
        { '@age': { $gte: 18, $lt: 65 } },
        { '@status': 'active' },
      ],
    },
    {
      '@role': { $in: ['admin', 'moderator'] },
    },
  ],
  '@email': { $like: '%@company.com' },
  '@deletedAt': { $null: true },
};
```

## Related Documentation

- [Validators](../asserts/OQL-Asserts.md) - Runtime validation functions
- [Translators](../translator/OQL-Translator.md) - SQL/NoSQL translation

---

[← Back to OQL](../README.md)
