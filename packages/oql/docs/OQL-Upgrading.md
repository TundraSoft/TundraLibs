# Upgrade notes

Changes that alter what an existing query returns, matches or throws when
it moves to a newer oql. A change that only adds an API is not listed; the
changelog has those.

## Table of Contents

- [1.8.0](#180)
  - [SQLite `ARRAY_AGG` keeps every digit of a REAL and holds a BLOB](#sqlite-array_agg-keeps-every-digit-of-a-real-and-holds-a-blob)
- [1.7.1](#171)
  - [MongoDB: the conditions on one join hold for one joined document](#mongodb-the-conditions-on-one-join-hold-for-one-joined-document)
  - [MongoDB writes and filters that ran differently](#mongodb-writes-and-filters-that-ran-differently)
- [1.7.0](#170)
  - [A MongoDB `schema` is part of the collection name](#a-mongodb-schema-is-part-of-the-collection-name)
  - [`CREATE_SCHEMA` and `DROP_SCHEMA` do nothing on MongoDB and SQLite](#create_schema-and-drop_schema-do-nothing-on-mongodb-and-sqlite)
  - [A MongoDB filter on a joined column matches the rows a LEFT join returns](#a-mongodb-filter-on-a-joined-column-matches-the-rows-a-left-join-returns)
  - [A MongoDB column rename moves the field in every document](#a-mongodb-column-rename-moves-the-field-in-every-document)
  - [SQLite `JSON_ROW` keeps every digit of a REAL and holds a BLOB](#sqlite-json_row-keeps-every-digit-of-a-real-and-holds-a-blob)
  - [A Postgres `BIT` column is a `SMALLINT`](#a-postgres-bit-column-is-a-smallint)
- [1.6.0](#160)
  - [`COUNT` is a number](#count-is-a-number)
  - [`MODULO` and `ROUND` results](#modulo-and-round-results)
  - [`DATE_DIFF` counts complete units and returns a number](#date_diff-counts-complete-units-and-returns-a-number)
  - [`DATE_ADD` runs on MariaDB and takes a negative amount on SQLite](#date_add-runs-on-mariadb-and-takes-a-negative-amount-on-sqlite)
  - [A computed operand of a pattern operator is matched as written](#a-computed-operand-of-a-pattern-operator-is-matched-as-written)
  - [A filter value naming an expression reads its value](#a-filter-value-naming-an-expression-reads-its-value)
  - [A name in a partial-index `where` is a column](#a-name-in-a-partial-index-where-is-a-column)
  - [SQLite `CURRENT_DATE`](#sqlite-current_date)
  - [MongoDB returns what SQL returns](#mongodb-returns-what-sql-returns)
  - [`$exists` keys: null, and nested](#exists-keys-null-and-nested)
  - [An `orderBy` key needs its `@` prefixes](#an-orderby-key-needs-its--prefixes)
  - [An unknown `UNIX_TIMESTAMP` unit throws](#an-unknown-unix_timestamp-unit-throws)
  - [Errors that changed](#errors-that-changed)
  - [Equal values in a write bind separately](#equal-values-in-a-write-bind-separately)

## 1.8.0

### SQLite `ARRAY_AGG` keeps every digit of a REAL and holds a BLOB

On SQLite, `ARRAY_AGG` printed a REAL with 15 significant digits, so
`0.30000000000000004` came back as `0.3`, and failed with
`JSON cannot hold BLOB values` over a BLOB. It now writes a REAL with 17
significant digits and a BLOB as `\x` and its hex digits, as JSON_ROW
does. A REAL that 15 digits do not hold exactly reads differently.

With `distinct`, values now compare as written, in a column holding more
than one storage class. An INTEGER `1` and a REAL `1.0` are two values,
where they were one. A REAL and a TEXT holding the characters of its
written form, such as `0.3` and `'0.3'` on SQLite 3.54, are one, where
they were two. The bytes `X'0102'` and the TEXT `'\x0102'` are one too.
Which of a merged pair is listed depends on row order. See
[JSON_ROW and ARRAY_AGG values](OQL-Compatibility.md#json_row-and-array_agg-values).

## 1.7.1

### MongoDB: the conditions on one join hold for one joined document

A filter on one join that mixed a condition comparing with a value and
one comparing with a column or an expression, or held `$null: true`
beside another operator on one column, let a different joined document
meet each part. With rows `p(10)` and `a(pid 10, x 5, y 1)`,
`a(pid 10, x 20, y 2)`, `{ '@A.@y': 1, '@A.@x': { $gt: '@id' } }`
returned `10`, which no single joined row matches. Such a filter now
runs every condition on the join in one expression per joined document,
so it returns the rows SQL returns, which can be fewer. Conditions that
all compare with values, or all with columns or expressions, were
already met by one joined document and are unchanged.

### MongoDB writes and filters that ran differently

| Query on MongoDB                                                                                                                                      | oql 1.7.0                                                              | Now                            |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------ |
| UPSERT whose conflict key holds a `LITERAL`                                                                                                           | failed on the server: `unknown operator: $$_expression`                | matches on the literal's value |
| UPSERT whose conflict key holds another expression, such as `UUID` or `NOW`                                                                           | failed on the server                                                   | `DialectUnsupportedError`      |
| a `unique` index with `nullable` and a `where` holding an `$or` beside another condition                                                              | failed on the server: `partialFilterExpression depth may not exceed 4` | created                        |
| a filter on a column named `__proto__`, on Node and Bun                                                                                               | the condition was dropped, so a DELETE removed every document          | applied, as on Deno            |
| an INSERT, UPDATE or UPSERT value for a column named `__proto__`, on Node and Bun                                                                     | the value was dropped                                                  | written                        |
| an `@` value naming no column, such as `'@email.com'` beside a column `email`, in a CASE condition or in a condition that names a declared expression | compared with the field `email.com`                                    | compared as text               |
| a grouped SELECT projecting a column named `__proto__`                                                                                                | every document fell into one group                                     | grouped by the column          |
| a projected column, expression, aggregate or `JSON_ROW` key named `__proto__`, on Node and Bun                                                        | dropped: projecting only that column returned every field              | kept                           |

## 1.7.0

Each entry compares a query written against oql 1.6.4 with the same query
now.

### A MongoDB `schema` is part of the collection name

MongoDB ignored a query's `schema`: a table `Item` in schema `s1` read
and wrote the collection `Item`, so two schemas shared one collection
and its unique indexes. A `schema` is now a `<schema>_<name>` prefix, as
on SQLite, wherever a collection is named: SELECT, COUNT, INSERT, UPDATE,
DELETE, UPSERT, TRUNCATE, a join and an `$exists` subquery by their own
schema, and the table, index and view statements. Index names take no
prefix.

Documents written with a schema by an earlier version stay in `Item`, so
a query with `schema: 's1'` now finds none of them. When you upgrade,
rename each such collection once; its indexes move with it:
`db.Item.renameCollection('s1_Item')`. When several schemas shared
`Item`, copy each schema's documents to its own `<schema>_Item` instead.
Create each view with a schema again: its name and its source take the
prefix too.

### `CREATE_SCHEMA` and `DROP_SCHEMA` do nothing on MongoDB and SQLite

A schema there is only a name prefix, so there is no schema object.

| Statement                | oql 1.6.4                                          | Now             |
| ------------------------ | -------------------------------------------------- | --------------- |
| `CREATE_SCHEMA`, MongoDB | threw `DialectUnsupportedError`                    | a `noop` action |
| `DROP_SCHEMA`, MongoDB   | `dropDatabase` of the database named by the schema | a `noop` action |
| either statement, SQLite | threw `DialectUnsupportedError`                    | `SELECT 1`      |

`DROP_SCHEMA` removes no collection or table, with or without `cascade`:
the prefix of schema `a` also starts the names of schema `a_b`. Drop the
tables, or drop a MongoDB database through the driver.
`MongoTranslator.createSchema()` and `dropSchema()` return
`MongoNoopAction`; code that typed the `dropSchema()` result as
`MongoDropDatabaseAction` must change it.

### A MongoDB filter on a joined column matches the rows a LEFT join returns

A `$lookup` leaves the joined documents in an array. A condition on a
joined column was matched against that array as a whole; it now asks
for one joined document that meets it.

| Condition on a joined column                         | oql 1.6.4                                                                               | Now                                                                                                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `$null: true`, base document with no joined document | no match                                                                                | match, as the LEFT join's NULL row                                                                                                           |
| `$null: false`, `$ne`, `$nin`, `$nlike`, `$nilike`   | matched a document with no joined document, missed one with a passing and a failing one | one joined document meets it                                                                                                                 |
| a base column as the value, `{ '@A.@x': '@id' }`     | matched nothing                                                                         | compared per joined document                                                                                                                 |
| two conditions on the same join                      | each met by any joined document                                                         | met by the same one when both compare with values, or both with columns or expressions; one of each could still be met by two different ones |

Conditions on one join in different `$and` or `$or` branches are still
each met by any joined document. See
[Compatibility § JOINs](OQL-Compatibility.md#joins).

### A MongoDB column rename moves the field in every document

An `ALTER_TABLE` with `renameColumns` on MongoDB emitted nothing: no
document changed, so every existing document kept its value under the
old field. It now translates to one
`updateMany({}, { $rename: { … } })` carrying every pair, before any
`renameCollection`. What this changes for a caller:

- The rename rewrites every document of the collection. It is not
  atomic: a failure midway leaves some documents renamed, and running
  it again finishes the job.
- A unique index on the old name, such as the one CREATE_TABLE makes
  for the primary key and for each unique key, fails the rename with a
  duplicate-key error (E11000) at the second document: every renamed
  document has no value under the indexed name. Running it again fails
  the same way. Drop the index first, rename, then create it on the new
  name.
- A document that already holds a field under the new name loses that
  value to the renamed one, as `$rename` does.
- A name that is both an old and a new name in one query, as in a swap
  or a chain, throws `DialectUnsupportedError`. Rename through separate
  queries, with a temporary name for a swap.
- `MongoTranslator.alterTable()` returns
  `Array<MongoUpdateAction | MongoRenameCollectionAction>`. Code that
  typed the result as `MongoRenameCollectionAction[]` must widen it.

A column renamed on MongoDB by an earlier version still has its value
under the old field in every document; run the same `$rename` by hand.
See [Compatibility § ALTER TABLE](OQL-Compatibility.md#alter-table).

### SQLite `JSON_ROW` keeps every digit of a REAL and holds a BLOB

On SQLite, `JSON_ROW` printed a REAL with 15 significant digits, so
`0.30000000000000004` read as `0.3` and the largest double as
`Infinity`, and failed with `JSON cannot hold BLOB values` when a value
was a BLOB. It now writes a REAL with 17 significant digits and a BLOB
as `\x` and its hex digits, the form Postgres gives a `bytea` in JSON.
A REAL that 15 digits do not hold exactly reads differently. See
[Compatibility § Aggregates](OQL-Compatibility.md#aggregates).

### A Postgres `BIT` column is a `SMALLINT`

PostgreSQL only. CREATE_TABLE and ALTER_TABLE rendered a `BIT` column as
`BIT`, a bit string, so every insert, update or filter that gave it a
number failed: column is of type bit but expression is of type integer,
or operator does not exist: bit = integer. They now render `SMALLINT`,
which takes and returns the number.

A column created earlier stays `BIT`. Convert it by hand:

```sql
ALTER TABLE flags ALTER COLUMN on_off TYPE SMALLINT USING on_off::integer;
```

An `alterColumns` entry of type `BIT` cannot convert it: it emits
`USING on_off::SMALLINT`, and Postgres has no cast from `bit` to
`smallint`.

## 1.6.0

Each entry compares a query written against oql 1.5.0 with the same query
now. [Compatibility](OQL-Compatibility.md) states each rule in full.

### `COUNT` is a number

A `COUNT` aggregate, plain or `distinct`, was a `bigint` such as `3n` on
Postgres and MariaDB. It is a `number` on every dialect, exact up to 2^53.
Drop code that compares it with a bigint literal or calls `Number()` on
it. A `count()` query is unchanged.

### `MODULO` and `ROUND` results

| Expression                                      | oql 1.5.0                         | Now                |
| ----------------------------------------------- | --------------------------------- | ------------------ |
| `MODULO` with a `BIGINT` operand, Postgres      | a `bigint`, `1n`                  | a `number`, `1`    |
| `MODULO` with a `DOUBLE` operand, Postgres      | failed: `operator does not exist` | `2.5 % 2` is `0.5` |
| `ROUND` with a precision on `NUMERIC`, Postgres | a string, `'7.0'`                 | a `number`, `7`    |

MariaDB still returns a `bigint` for `MODULO` over integer columns, see
[number results](OQL-Compatibility.md#number-results).

### `DATE_DIFF` counts complete units and returns a number

Every dialect returns the same whole `number` for the same two dates:
complete units, a partial unit dropped, and calendar months and years.

| Dialect  | oql 1.5.0                                                                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres | Rounded, so 47 hours 59 minutes was `48n`. Counted 30-day months and 365-day years, returned a `bigint`, and failed between two `DATE` columns. |
| MariaDB  | Failed with a syntax error.                                                                                                                     |
| SQLite   | Counted 30-day months and 365-day years, so 29 February 2024 to 28 February 2025 was 12 months, and read an exact hour as 0.                    |
| MongoDB  | Counted boundaries crossed, so 00:59 to 01:01 was one hour.                                                                                     |

Recheck thresholds compared against a `DATE_DIFF`, and drop code that
handles a `bigint` result.
[DATE_DIFF units](OQL-Compatibility.md#date_diff-units) has worked
examples.

### `DATE_ADD` runs on MariaDB and takes a negative amount on SQLite

Every `DATE_ADD` failed with a syntax error on MariaDB; it now returns a
`Date`. On SQLite a negative amount returned `NULL`; it now subtracts.

### A computed operand of a pattern operator is matched as written

On Postgres, MariaDB and SQLite, a `%`, `_` or `\` in the computed value
of `$startsWith`, `$endsWith` or `$contains` was a wildcard, so
`{ '@s': { $startsWith: { $$_expression: 'LOWER', args: '@p' } } }` with
`p` holding `'50%'` matched `'5000'`. It is now escaped and matches only
text that starts with `50%`, as on MongoDB. Use `$like` for a computed
pattern.

### A filter value naming an expression reads its value

A filter value that is exactly `'@x'`, where `x` is an expression of the
same query, or in `having` an aggregate, compared the text `'@x'`: it
matched no row, and on Postgres a number column failed with
`invalid input syntax`. An UPDATE failed on SQL with
`COLUMN_NOT_FOUND` and matched no row on MongoDB. It now compares against
the value on every dialect, also as a `$like` pattern and inside a list.
A string meant as data that spells such a name now reads the alias.

### A name in a partial-index `where` is a column

On Postgres and SQLite a bare `'@b'` argument of an expression in a
partial-index `where`, and a value `'@b'` naming an indexed column, were
inlined as the text `'@b'`: Postgres failed with `invalid input syntax`,
and SQLite created the index with that condition. Both now read the
column `b`. On MongoDB a value `'@b'` is still the text. See
[Indexes](OQL-Compatibility.md#indexes).

### SQLite `CURRENT_DATE`

`CURRENT_DATE` was `'2026-11-16'` and is now
`'2026-11-16T00:00:00.000Z'`, as projected and as written.

### MongoDB returns what SQL returns

These MongoDB results change to the rows the SQL dialects return. The SQL
dialects are unchanged.

| Query                                                                        | oql 1.5.0 on MongoDB                                              | Now                    |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------- |
| `$ne`, `$nin`, `$nlike`, `$nilike` on a null or missing field                | matched it                                                        | skips it               |
| `{ '@a': '@b' }` with both fields null                                       | matched                                                           | no match               |
| a comparison against an expression, `{ $lt: ADD('@b', 1) }`                  | matched nothing                                                   | compared per row       |
| `UPPER`, `LOWER` or `SUBSTR` of null                                         | `''`                                                              | `null`                 |
| `LENGTH` of null                                                             | the query failed                                                  | `null`                 |
| `SUBSTR` without a length                                                    | failed                                                            | the rest of the string |
| a literal string starting with `$` in an expression, `'$s'`                  | the value of field `s`                                            | the text `'$s'`        |
| an `@` argument that names no declared column, `'@nope'`                     | a field lookup, `null`                                            | the text `'@nope'`     |
| COUNT, SUM, AVG or ARRAY_AGG with `distinct: true`                           | not distinct                                                      | distinct               |
| a `count()` filtered on a declared expression                                | `0`                                                               | SQL's count            |
| STRING_AGG, or `count()` with `distinct`                                     | threw `DialectUnsupportedError`                                   | run                    |
| a column or expression as a pattern operand, a column inside a list or `$in` | threw `DialectUnsupportedError`                                   | run                    |
| `$exists` and `$nexists` in a SELECT or COUNT                                | threw `DialectUnsupportedError`                                   | run                    |
| an UPDATE or DELETE `where` on a declared expression                         | read a field of that name                                         | the rows SQL matches   |
| DIVIDE, MODULO or SUBTRACT with three or more operands                       | failed                                                            | folded left to right   |
| an INNER join, a document with no joined row                                 | kept, with an empty array                                         | dropped                |
| a join `on` naming the base column first                                     | every joined row matched                                          | as the other order     |
| `$like`, `$ilike`, their negations and `$endsWith` on text with a newline    | `%` and `_` stopped at it, and the end matched before a final one | as LIKE matches        |

To keep a null row that a `$ne` now skips, ask for it, as
[NULL in a filter](OQL-Compatibility.md#null-in-a-filter) shows.

### `$exists` keys: null, and nested

On the SQL dialects a `null` value in a `$exists` or `$nexists` `on` map
was emitted as `column = NULL`, so `$exists` matched nothing and
`$nexists` everything. It is now `column IS NULL`. In a nested `$exists`,
a bare `'@name'` `on` value was the text: Postgres failed and MariaDB and
SQLite matched no row. It is now the parent subquery's column.

### An `orderBy` key needs its `@` prefixes

A joined column written `'j.amt'` passed the validator, then threw
`OqlError` `INVALID_COLUMN_REF` on the SQL dialects and failed on MongoDB.
It now throws a `TypeError` from the validator on every dialect. Write
`'@j.@amt'`.

### An unknown `UNIX_TIMESTAMP` unit throws

A `UNIX_TIMESTAMP` with a unit other than `seconds` or `milliseconds`
used as a filter operand ran as seconds on the SQL dialects. It now
throws `OqlError` `INVALID_TIME_UNIT` at translation. A missing unit is
still seconds.

### Errors that changed

| Query                                                                             | oql 1.5.0                                                                      | Now                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------- |
| a `null` inside a list filter, `{ '@a': [7, null] }`                              | the null was ignored, or matched NULL on MongoDB                               | `TypeError`                              |
| an unknown time unit under `expressions`                                          | `TypeError`                                                                    | `OqlError` `INVALID_TIME_UNIT`           |
| a lower-case time unit in a filter operand, `'days'`                              | ran on Postgres and SQLite                                                     | `OqlError` `INVALID_TIME_UNIT`           |
| an UPDATE or DELETE filter through a join                                         | `TypeError`                                                                    | `OqlError` `RELATION_FILTER_UNSUPPORTED` |
| `'@j.amt'` for a column of the join `j`, as a key or value                        | `TypeError` as a key; as a value, a database error on SQL                      | `OqlError` `INVALID_COLUMN_REF`          |
| ABS, CEIL, FLOOR or SQRT with more than one operand, ROUND with more than two     | the extra operands ignored; ROUND failed on SQLite                             | `TypeError`                              |
| DATE_ADD or DATE_DIFF without a unit                                              | `TypeError`                                                                    | `OqlError` `INVALID_TIME_UNIT`           |
| a malformed expression as a filter value, `NOPE` or `ADD('@b', 'x')`              | `DialectUnsupportedError`, a database error, or rows                           | `TypeError`                              |
| a WHERE value naming an aggregate, a HAVING value naming an expression            | the text compared, or a database error on Postgres                             | `TypeError`                              |
| a RIGHT or FULL join on MongoDB                                                   | LEFT rows                                                                      | `DialectUnsupportedError`                |
| a joined column as a filter value on MongoDB, `{ $gt: '@J.@b' }`                  | compared with the joined array                                                 | `DialectUnsupportedError`                |
| STRING_AGG with `distinct` on SQLite                                              | failed in the database                                                         | `DialectUnsupportedError`                |
| a `$exists` inside a CASE condition on SQL, in a SELECT expression or UPDATE data | `OqlError` `EXISTS_NO_OUTER_TABLE`                                             | runs                                     |
| an index `where` with a `DATE_ADD` on Postgres                                    | failed in the database                                                         | `DialectUnsupportedError`                |
| an index `where` with a clock or UUID, Postgres and SQLite                        | failed at the create or at the next write; SQLite took UUID as one fixed value | `DialectUnsupportedError`                |
| an index `where` with `$exists`                                                   | failed in the database, or `DialectUnsupportedError`                           | `OqlError` `EXISTS_NO_OUTER_TABLE`       |
| an index `where` with any expression on MongoDB                                   | an index whose filter held the expression object as a value                    | `DialectUnsupportedError`                |

The `INVALID_TIME_UNIT` message no longer starts with
`Invalid SELECT query: expression '<alias>' is invalid:`, and the
`FilterOperator` message ends with the reason. To match a list or NULL,
put `{ '@a': null }` beside the list in an `$or`.

### Equal values in a write bind separately

On the SQL dialects, equal values written to different columns shared one
placeholder, as in `VALUES (:p_0:, :p_0:)`. Each now has its own,
`VALUES (:p_0:, :p_1:)`, so the SQL text and `params` of an INSERT or
UPDATE change. The rows written do not.

---

[← Back to OQL](../README.md)
