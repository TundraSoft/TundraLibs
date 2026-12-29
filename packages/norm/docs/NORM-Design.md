# Design files and `norm generate`

A design file describes a schema as JSON: its entities, their columns,
keys and options. `norm generate` checks it against norm and writes the
model files you would otherwise write by hand: one `<Key>.ts` per entity
holding its `Entity()` call, and a `mod.ts` holding the `Schema()`.

```sh
deno run -A jsr:@tundralibs/norm/cli generate design.json --out ./models
```

The design is checked by building the real definitions, through the same
`Column` builders, `Entity()`, `Schema()` and `use()` your code calls, so
a design that passes builds the same definitions in your app. Any error
prints every problem found, exits 1 and writes nothing. Warnings print
and do not stop the run. The exit code is 0 only when the output
directory matches the design.

## Table of Contents

- [An example](#an-example)
- [The file](#the-file)
- [Entities](#entities)
- [Columns](#columns)
- [Defaults](#defaults)
- [Code snippets and imports](#code-snippets-and-imports)
- [Writing the files](#writing-the-files)
- [The designer](#the-designer)
- [Limits](#limits)
- [Related documentation](#related-documentation)

## An example

```json
{
  "format": 1,
  "name": "Blog",
  "entities": [
    {
      "key": "Users",
      "name": "users",
      "imports": [{ "from": "@tundralibs/guardian", "names": ["Guardian"] }],
      "columns": [
        { "name": "id", "use": "ulid" },
        {
          "name": "email",
          "use": "varchar",
          "length": 255,
          "guard": { "code": "Guardian.string().trim().toLowerCase().email()" },
          "encrypt": true,
          "hash": true
        },
        {
          "name": "role",
          "use": "enum",
          "values": ["admin", "author"],
          "default": { "value": "author" }
        },
        { "name": "password", "use": "password", "hidden": true },
        {
          "name": "createdAt",
          "use": "timestamp",
          "default": { "expression": "NOW" },
          "insertOnly": true
        }
      ],
      "pk": ["id"],
      "unique": [{ "name": "users_email", "columns": ["email_hash"] }],
      "audit": { "name": "UserAudit" }
    },
    {
      "key": "Posts",
      "name": "posts",
      "columns": [
        { "name": "id", "use": "ulid" },
        { "name": "authorId", "use": "varchar", "length": 26 },
        { "name": "title", "use": "varchar", "length": 200 },
        { "name": "body", "use": "text", "nullable": true },
        { "name": "publishedAt", "use": "timestamptz", "nullable": true }
      ],
      "pk": ["id"],
      "fk": [
        {
          "alias": "Author",
          "model": "Users",
          "on": { "authorId": "id" },
          "onDelete": "CASCADE",
          "reverseAs": "Posts",
          "reverseCardinality": "hasMany"
        }
      ],
      "index": [{ "name": "posts_author", "columns": ["authorId"] }]
    },
    {
      "key": "Published",
      "name": "published_posts",
      "type": "VIEW",
      "columns": [
        { "name": "id", "use": "varchar", "length": 26 },
        { "name": "title", "use": "varchar", "length": 200 }
      ],
      "query": {
        "type": "SELECT",
        "table": "posts",
        "columns": ["id", "title", "publishedAt"],
        "projection": { "@id": true, "@title": true },
        "filters": { "@publishedAt": { "$ne": null } }
      }
    }
  ]
}
```

## The file

| Key        | Required | Meaning                                                                                                      |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------ |
| `format`   | yes      | `1`, the only format so far.                                                                                 |
| `name`     | yes      | The schema name: an uppercase letter, then letters and digits. `mod.ts` exports it as `<name>Schema`.        |
| `entities` | yes      | The entities, in the order the files and the schema list them.                                               |
| `layout`   | no       | Entity key → `{ "x": number, "y": number }`, its place in the diagram. Checked for shape, otherwise ignored. |

Every object in the file is strict: a key it does not know is an error.
Problems are reported by path, built from keys and names rather than
positions, such as `entities.Users.columns.email.length`.

## Entities

Every entity has these keys:

| Key               | Required | Meaning                                                                                                                                                          |
| ----------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `key`             | yes      | The registry key and file name: an uppercase letter, then letters and digits.                                                                                    |
| `name`            | yes      | The table or view name, the first argument of `Entity()`.                                                                                                        |
| `type`            | no       | `TABLE` (the default), `VIEW` or `QUERY`.                                                                                                                        |
| `columns`         | yes      | At least one [column](#columns).                                                                                                                                 |
| `comment`         | no       | The entity comment.                                                                                                                                              |
| `hooks`           | no       | Hook name → [snippet](#code-snippets-and-imports): `beforeInsert`, `beforeUpdate`, `afterRead`, `beforeDelete` on a TABLE, `afterRead` alone on a VIEW or QUERY. |
| `defaultPageSize` | no       | The page size a repo reads with when none is given.                                                                                                              |
| `cache`           | no       | Minutes, or `{ "minutes": n, "sliding": boolean }`. See [Read caching](NORM-Caching.md).                                                                         |
| `imports`         | no       | Imports the generated file needs, for its [snippets](#code-snippets-and-imports).                                                                                |

Keys are at most 64 characters and must differ ignoring case, since each
becomes a file name. A key may not be `Column`, `Entity`, `Schema`, `Date`,
`Mod`, `<name>Schema`, or a Windows device name (`Con`, `Prn`, `Aux`, `Nul`,
`Com1`–`Com9`, `Lpt1`–`Lpt9`).

A `sentinel` is date text, as for a [`date` default](#defaults). No list or
field that names a column may name `__proto__`.

A TABLE adds:

| Key           | Meaning                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `pk`          | Required: the primary key columns.                                                                                                        |
| `dbSchema`    | The database schema the table lives in.                                                                                                   |
| `renamedFrom` | The table's previous name, for a rename migration.                                                                                        |
| `fk`          | Foreign keys, each `{ "alias", "model", "on", ... }`: see below.                                                                          |
| `index`       | Indexes, each `{ "name": string, "columns": [...] }`.                                                                                     |
| `unique`      | Unique constraints, in the same shape.                                                                                                    |
| `insert`      | The only columns a caller may set on insert.                                                                                              |
| `update`      | The only columns a caller may set on update.                                                                                              |
| `temporal`    | `key`, `EffectiveFromColumn`, `EffectiveToColumn`, `asOfColumn`, `sentinel`, `replaceScheduled`. See [Temporal tables](NORM-Temporal.md). |
| `audit`       | `name`, `AuditPK`, `EffectiveFromColumn`, `EffectiveToColumn`, `asOfColumn`, `sentinel`. See [Audit tables](NORM-Audit.md).               |

`audit.AuditPK` is a [column](#columns) without `name`. A foreign key
holds `alias` (its name), `model` (the target entity key), `on` (local
column → target column) and, optionally, `onDelete` and `onUpdate`
(`CASCADE`, `RESTRICT`, `NO_ACTION`, `SET_NULL`), `reverseAs`,
`reverseCardinality` (`hasOne`, `hasMany`), `project`, `reverseProject`
and `nullSafe`; see [Schema definition](NORM-Schema.md).

A VIEW adds `query` (required), `dbSchema`, `materialized` (`true`) and
`fk` without `onDelete` and `onUpdate`. A QUERY adds `query` (required).
A `query` is an OQL SELECT written as JSON, or a
[snippet](#code-snippets-and-imports) `{ "code": "..." }`.

## Columns

A column has `name`, `use` (the `Column` factory), the factory's
parameters, then any flags. `name` must be unique in its entity, and
cannot be `__proto__`.

| `use`                                                                                                                                                                                                          | Parameters                                                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `text` `uuid` `ulid` `cuid` `objectId` `simpleId` `clob` `xml` `integer` `int` `tinyint` `smallint` `bigint` `float` `double` `real` `bit` `boolean` `date` `time` `datetime` `timestamp` `timestamptz` `blob` | none                                                                                                                              |
| `varchar` `char` `binary` `varbinary`                                                                                                                                                                          | `length` (required)                                                                                                               |
| `cuid2`                                                                                                                                                                                                        | `length` (24 to 32, default 24)                                                                                                   |
| `nanoId`                                                                                                                                                                                                       | `size` (default 21)                                                                                                               |
| `decimal` `numeric`                                                                                                                                                                                            | `precision`, `scale` (both required)                                                                                              |
| `enum`                                                                                                                                                                                                         | `values`: all strings, all numbers, or `{ "bigint": ["1", "2"] }`                                                                 |
| `json`                                                                                                                                                                                                         | at most one of `schema` (a snippet: a Guardian, `Column.json(schema)`) and `shape` (TypeScript type text, `Column.json<shape>()`) |
| `mask`                                                                                                                                                                                                         | `source` (the column it reads), `fn` (a snippet)                                                                                  |
| `hash`                                                                                                                                                                                                         | `algorithm` (`SHA-256` default, `SHA-384`, `SHA-512`, `PBKDF2`), `keyed` (boolean)                                                |
| `password`                                                                                                                                                                                                     | `algorithm`                                                                                                                       |

`ulid`, `cuid`, `cuid2`, `nanoId`, `objectId` and `simpleId` carry a
generated insert default, so a VIEW or QUERY refuses them.

The flags, in the order the generated chain calls them:

| Flag              | Value                  | Notes                                                                 |
| ----------------- | ---------------------- | --------------------------------------------------------------------- |
| `guard`           | snippet                | Refused on `enum`, and on `json` with a `schema`.                     |
| `encrypt`         | boolean                | Refused on binary, digest and mask columns.                           |
| `hash`            | boolean                | Needs `encrypt`. Adds the `<name>_hash` lookup column.                |
| `nullable`        | boolean                |                                                                       |
| `default`         | a [default](#defaults) | TABLE only; refused on `mask`.                                        |
| `defaultOnUpdate` | a [default](#defaults) | TABLE only; refused on `mask`. `insertOnly` drops it, with a warning. |
| `insertOnly`      | boolean                |                                                                       |
| `hidden`          | boolean                |                                                                       |
| `unfilterable`    | boolean                |                                                                       |
| `beforeWrite`     | snippet                | TABLE only; refused on `mask`.                                        |
| `afterRead`       | snippet                | Refused on `mask`.                                                    |
| `renamedFrom`     | string                 | The column's previous name, for a rename migration.                   |
| `comment`         | string                 |                                                                       |

A boolean flag set to `false` is the same as leaving it out.

## Defaults

A default is an object holding exactly one form. A JSON value given to
`value`, a default's `args` and a `query` may nest at most 64 levels.

| Form                                     | Generated as                                           |
| ---------------------------------------- | ------------------------------------------------------ |
| `{ "value": ... }`                       | the JSON value; `null` is refused                      |
| `{ "bigint": "9007199254740993" }`       | `9007199254740993n`; no leading zeros                  |
| `{ "date": "2024-01-01T00:00:00.000Z" }` | `new Date('2024-01-01T00:00:00.000Z')`                 |
| `{ "expression": "NOW", "args": ... }`   | `{ $$_expression: 'NOW', args: ... }`, `args` optional |
| `{ "code": "() => new Date()" }`         | the snippet                                            |

`date` text has seconds and a zone, `Z` or an offset such as `+05:30`,
and names a day that exists, so it never reads as local time.

An `expression` must be one that `oql` knows, with its arguments, such as
`NOW` or `UUID`; SQL text such as `now()` is refused.

A literal default must have the form and type the column's TypeScript
type takes: `{ "value" }` holding a string on string and `time` columns, a
number on number columns, `true` or `false` on `boolean`, an object on
`json`; `{ "bigint" }` on `bigint` and `simpleId`; `{ "date" }` on date
columns; one of the declared values, in the same form, on `enum`. Binary
columns take no literal default. The value is also checked by the column's
own validation, unless the column has a `guard`, a `beforeWrite` or a json
`schema`, whose code would see it first.

## Code snippets and imports

Where a value is code (a guard, a transform, a hook, a json schema, a
mask `fn`, a default, a query), the design holds a snippet,
`{ "code": "..." }`. The text is pasted into the generated file as
written. It is never run while checking: a stand-in of the right kind
takes its place.

A snippet that names something, such as `Guardian`, needs an import.
Each `imports` entry is `{ "from": string }` plus at least one of
`names` (named bindings), `default` (a default binding) and `namespace`
(`* as`), and `typeOnly` for `import type`. `namespace` cannot be
combined with `names`, and a type-only import binds a `default` or the
rest, not both. A binding must be a name a module can declare, not
`Column`, `Entity`, `Date` or the entity's key, and bound once per entity.

## Writing the files

`--out` names the directory, `./models` by default. Each file starts with
a header saying it was generated, with a hash of the rest of the file:

- A file that does not exist yet is written.
- A file whose header and hash still match is replaced.
- Any other file, edited by hand or written by someone else, is kept and
  reported, and the run exits 1. `--force` replaces it.

If the directory holds a file whose name differs from one to be written
only in case, such as `users.ts` for `Users.ts`, nothing is written and
the run exits 1: rename or delete that file first.

Nothing is deleted. A generated file for an entity the design no longer
holds is listed, and does not change the exit code. Change the design and run `norm generate` again rather
than editing the output; reformatting a generated file also counts as
editing it.

## The designer

`norm design` opens a design file in a browser page: a diagram of the
entities and their foreign keys, an inspector that edits every field
above, a live problem list from the same checks `norm generate` runs, and
a preview of the files it would write.

```sh
deno run -A jsr:@tundralibs/norm/cli design design.json
```

![The designer: schemas, tables and columns on the left, the diagram, and the columns of the selected table](https://raw.githubusercontent.com/TundraSoft/TundraLibs/main/packages/norm/docs/images/designer.png)

- **Tables.** The list on the left is a tree of schemas, tables and
  columns. Choosing a column opens its table and scrolls to the column's
  definition. The `+` beside a schema adds a table to it, and the one at
  the top makes a schema. "Add table" uses the schema of the selected
  table. A design file knows a schema only by the
  `dbSchema` of its tables, so a new schema starts with one table.
- **Diagram.** Cards arrange themselves by their relations until you move
  one; positions are stored in `layout`. Ctrl or Cmd with the wheel zooms,
  the wheel alone pans. The ends of a line show one or many, and a circle
  where a nullable column makes the relation optional. Drag from the
  handle on the column that refers to the column it refers to, or to a
  card with one primary-key column, to add a foreign key. "Keys only" leaves the other columns out.
- **Inspector.** Selecting an entity opens it beside the diagram: its
  columns, its keys and relations, and its settings. A column row opens
  for the rest of its fields. Enter in the last column's name adds the
  next one; Enter again without a name, or Escape, takes that one back.
  The handle moves a row by drag, or with Space and the arrow keys. The
  order is that of the generated code: no migration moves a column of a
  table that a database already has, and the page says so.
- **Problems.** A field that holds a problem says what is wrong under it.
  "Problems" lists them all, and choosing one goes to its field.
- **Renames.** Renaming a column or a table that is in the saved file
  offers to set `renamedFrom`, without which the next
  [migration](NORM-Migrations.md#renames)
  plans to drop the old one with its data.
- **Code and JSON.** Code shows the file of the selected entity, or
  `mod.ts`. JSON shows the design file as text, to edit and apply.
- **Keys.** Ctrl or Cmd with Z undoes, and with Shift too redoes, the last
  100 changes. With S it saves, and with K it goes to the filter, which
  finds tables and columns.

![A relation whose name is taken, with the problem under its field](https://raw.githubusercontent.com/TundraSoft/TundraLibs/main/packages/norm/docs/images/designer-relations.png)

![The Code view: the file norm generate would write for the selected table](https://raw.githubusercontent.com/TundraSoft/TundraLibs/main/packages/norm/docs/images/designer-code.png)

The file defaults to `./norm.design.json`. A missing or empty file opens
as an empty design; a missing one is created on the first save, and its
folder must exist, or the command exits 1 naming it. A path that is a
symlink is followed, and saves write the file it points to. A file that
is not valid JSON, not valid UTF-8, or not a design, still opens: the
page shows its text and the problems so you can fix it. Saves write that
one file, atomically, and refuse to overwrite it when it changed on disk
since it was loaded. The designer writes no model files; run
`norm generate` for those.

The server binds `127.0.0.1` on a free port (`--port` picks one) and
prints the address to open, which ends with a token made for this launch;
requests without it are refused. At launch it downloads the page's UI kit
files from jsDelivr and checks them against pinned hashes, so it needs
network access then and exits 1 without it. It is a development aid that
stops with Ctrl+C, not something to deploy.

## Limits

- Snippets are pasted as written and not checked. Type-check the
  generated files: the run says how many snippets it pasted.
- Rules only TypeScript enforces, such as a hook or transform whose
  types do not fit the columns, surface when the generated files are
  type-checked.
- norm reports the first problem it finds in each entity, so fixing one
  can reveal the next. A foreign key to an entity that failed is not
  checked until that entity builds.
- Column names that look like integers (`"10"`) are written in design
  order, but JavaScript puts them first in the entity's columns.

## Related documentation

- [Schema definition](NORM-Schema.md): the builders the generated files
  call.
- [Audit tables](NORM-Audit.md) and [Temporal tables](NORM-Temporal.md).
- [Migrations](NORM-Migrations.md): from the generated schema to tables.
