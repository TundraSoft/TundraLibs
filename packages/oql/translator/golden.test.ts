/**
 * Golden-file cross-dialect verification for the OQL translators.
 *
 * Each entry in `CASES` declares an OQL `Query` and the expected SQL
 * (and, where it matters, params) for each dialect. The test runs every
 * case through every translator and asserts the output matches the
 * fixture. Updating expected output is intentionally a manual edit — the
 * file is the contract.
 *
 * Dialect-specific oddities (e.g. MariaDB rejecting partial-index WHERE)
 * are encoded as `throws: 'maria'` etc.
 *
 * @module translator/golden.test
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { Query } from '../types/mod.ts';
import { SQLiteTranslator } from './SQLiteTranslator.ts';
import { PostgresTranslator } from './PostgresTranslator.ts';
import { MariaTranslator } from './MariaTranslator.ts';
import type { TranslatedQuery } from './types/mod.ts';

type Dialect = 'sqlite' | 'postgres' | 'maria';

type Expected = {
  sql: string;
  params?: Record<string, unknown>;
};

type Case = {
  name: string;
  // The translator method to call (matches the public API).
  method: keyof InstanceType<typeof SQLiteTranslator>;
  query: unknown;
  /** Expected single-statement output per dialect. */
  expected?: Partial<Record<Dialect, Expected | Expected[]>>;
  /** Dialects that should throw. */
  throws?: Dialect[];
};

const sqlite = new SQLiteTranslator();
const postgres = new PostgresTranslator();
const maria = new MariaTranslator();

const translators: Record<
  Dialect,
  SQLiteTranslator | PostgresTranslator | MariaTranslator
> = {
  sqlite,
  postgres,
  maria,
};

// =============================================================================
// Test cases
// =============================================================================

/** What Postgres emits for DATE_DIFF from "createdAt" to "shippedAt". */
const PG_DATE_DIFF = `CAST(CASE :p_0: ` +
  `WHEN 'MONTHS' THEN EXTRACT(YEAR FROM age("shippedAt", "createdAt")) * 12 + EXTRACT(MONTH FROM age("shippedAt", "createdAt")) ` +
  `WHEN 'YEARS' THEN EXTRACT(YEAR FROM age("shippedAt", "createdAt")) ` +
  `ELSE TRUNC(EXTRACT(EPOCH FROM (CASE WHEN TRUE THEN "shippedAt" WHEN FALSE THEN "createdAt" ELSE CAST(NULL AS TIMESTAMP) END - "createdAt")) / CASE :p_0: WHEN 'DAYS' THEN 86400 WHEN 'HOURS' THEN 3600 WHEN 'MINUTES' THEN 60 WHEN 'SECONDS' THEN 1 END) END AS DOUBLE PRECISION)`;

/** Distinct byte values for the binary filter cases. */
const [BYTES, BYTES_B, BYTES_C, BYTES_D, BYTES_E, BYTES_F] = [1, 2, 3, 4, 5, 6]
  .map((n) => new Uint8Array([n, 0, 255]));
const BYTES_PARAMS = {
  p_0: BYTES,
  p_1: BYTES_B,
  p_2: BYTES_C,
  p_3: BYTES_D,
  p_4: BYTES_E,
  p_5: BYTES_F,
};

const CASES: Case[] = [
  // ---------------------------------------------------------------------------
  // SELECT
  // ---------------------------------------------------------------------------
  {
    name: 'SELECT minimal projection',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true, '@name': true },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id", "name" AS "name" FROM "users"',
        params: {},
      },
      postgres: {
        sql: 'SELECT "id" AS "id", "name" AS "name" FROM "users"',
        params: {},
      },
      maria: {
        sql: 'SELECT `id` AS `id`, `name` AS `name` FROM `users`',
        params: {},
      },
    },
  },
  {
    name: 'SELECT with WHERE',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'status'],
      projection: { '@id': true },
      where: { '@status': 'active' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = :p_0:',
        params: { p_0: 'active' },
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = :p_0:',
        params: { p_0: 'active' },
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE `status` = :p_0:',
        params: { p_0: 'active' },
      },
    },
  },
  {
    name: 'WHERE value @col resolves to a column ref (shorthand)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'status', 'role'],
      projection: { '@id': true },
      where: { '@status': '@role' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = "role"',
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = "role"',
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE `status` = `role`',
      },
    },
  },
  {
    name: 'WHERE value @col via $eq matches the shorthand (consistent)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'status', 'role'],
      projection: { '@id': true },
      where: { '@status': { $eq: '@role' } },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = "role"',
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = "role"',
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE `status` = `role`',
      },
    },
  },
  {
    name: 'WHERE value @x falls back to a literal when not a column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'status'],
      projection: { '@id': true },
      where: { '@status': '@ghost' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = :p_0:',
        params: { p_0: '@ghost' },
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "status" = :p_0:',
        params: { p_0: '@ghost' },
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE `status` = :p_0:',
        params: { p_0: '@ghost' },
      },
    },
  },
  {
    name: 'SELECT with $gte/$lt and $in',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'age', 'role'],
      projection: { '@id': true },
      where: {
        '@age': { $gte: 18, $lt: 65 },
        '@role': { $in: ['admin', 'editor'] },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "users" WHERE "age" >= :p_0: AND "age" < :p_1: AND "role" IN (:p_2:, :p_3:)',
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "users" WHERE "age" >= :p_0: AND "age" < :p_1: AND "role" IN (:p_2:, :p_3:)',
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `users` WHERE `age` >= :p_0: AND `age` < :p_1: AND `role` IN (:p_2:, :p_3:)',
      },
    },
  },
  {
    name:
      'SELECT WHERE binds a Uint8Array as a value: direct, $eq, $ne, $in, $nin',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'hash', 'tag'],
      projection: { '@id': true },
      where: {
        '@hash': BYTES,
        '@tag': { $eq: BYTES_B, $ne: BYTES_C, $in: [BYTES_D], $nin: [BYTES_E] },
        $or: [{ '@hash': [BYTES_F] }],
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "hash" = :p_0: AND "tag" = :p_1: AND "tag" <> :p_2: AND "tag" IN (:p_3:) AND "tag" NOT IN (:p_4:) AND (("hash" IN (:p_5:)))',
        params: BYTES_PARAMS,
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "hash" = :p_0: AND "tag" = :p_1: AND "tag" <> :p_2: AND "tag" IN (:p_3:) AND "tag" NOT IN (:p_4:) AND (("hash" IN (:p_5:)))',
        params: BYTES_PARAMS,
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `files` WHERE `hash` = :p_0: AND `tag` = :p_1: AND `tag` <> :p_2: AND `tag` IN (:p_3:) AND `tag` NOT IN (:p_4:) AND ((`hash` IN (:p_5:)))',
        params: BYTES_PARAMS,
      },
    },
  },
  {
    name: 'SELECT WHERE orders a Uint8Array: $gt, $between',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'hash'],
      projection: { '@id': true },
      where: { '@hash': { $gt: BYTES, $between: [BYTES_B, BYTES_C] } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "hash" > :p_0: AND "hash" BETWEEN :p_1: AND :p_2:',
        params: { p_0: BYTES, p_1: BYTES_B, p_2: BYTES_C },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "hash" > :p_0: AND "hash" BETWEEN :p_1: AND :p_2:',
        params: { p_0: BYTES, p_1: BYTES_B, p_2: BYTES_C },
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `files` WHERE `hash` > :p_0: AND `hash` BETWEEN :p_1: AND :p_2:',
        params: { p_0: BYTES, p_1: BYTES_B, p_2: BYTES_C },
      },
    },
  },
  {
    name: 'UPDATE WHERE a Uint8Array value',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'files',
      columns: ['id', 'hash'],
      data: { hash: BYTES_B },
      where: { '@hash': { $eq: BYTES } },
    } satisfies Query<'UPDATE'>,
    expected: {
      sqlite: {
        sql: 'UPDATE "files" SET "hash" = :p_0: WHERE "hash" = :p_1:',
        params: { p_0: BYTES_B, p_1: BYTES },
      },
      postgres: {
        sql: 'UPDATE "files" SET "hash" = :p_0: WHERE "hash" = :p_1:',
        params: { p_0: BYTES_B, p_1: BYTES },
      },
      maria: {
        sql: 'UPDATE `files` SET `hash` = :p_0: WHERE `hash` = :p_1:',
        params: { p_0: BYTES_B, p_1: BYTES },
      },
    },
  },
  {
    name: 'DELETE WHERE a Uint8Array value',
    method: 'delete',
    query: {
      type: 'DELETE',
      table: 'files',
      columns: ['id', 'hash'],
      where: { '@hash': BYTES },
    } satisfies Query<'DELETE'>,
    expected: {
      sqlite: {
        sql: 'DELETE FROM "files" WHERE "hash" = :p_0:',
        params: { p_0: BYTES },
      },
      postgres: {
        sql: 'DELETE FROM "files" WHERE "hash" = :p_0:',
        params: { p_0: BYTES },
      },
      maria: {
        sql: 'DELETE FROM `files` WHERE `hash` = :p_0:',
        params: { p_0: BYTES },
      },
    },
  },
  {
    name: 'SELECT with JOIN auto-expand to JSON',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      joins: {
        Profile: {
          table: 'profiles',
          columns: ['userId', 'bio'],
          type: 'LEFT',
          on: { '@Profile.@userId': '@id' },
        },
      },
      projection: { '@id': true, '@Profile': 'profile' },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT __base__."id" AS "id", json_group_array(json_object(:p_0:, CASE typeof("Profile"."userId") WHEN 'real' THEN json(printf('%!.17g', "Profile"."userId")) WHEN 'blob' THEN '\\x' || hex("Profile"."userId") ELSE "Profile"."userId" END, :p_1:, CASE typeof("Profile"."bio") WHEN 'real' THEN json(printf('%!.17g', "Profile"."bio")) WHEN 'blob' THEN '\\x' || hex("Profile"."bio") ELSE "Profile"."bio" END)) AS "profile" FROM "users" AS __base__ LEFT JOIN "profiles" AS "Profile" ON "Profile"."userId" = __base__."id" GROUP BY __base__."id"`,
        params: { p_0: 'userId', p_1: 'bio' },
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id", jsonb_agg(jsonb_build_object(:p_0:::text, "Profile"."userId", :p_1:::text, "Profile"."bio")) AS "profile" ' +
          'FROM "users" AS __base__ LEFT JOIN "profiles" AS "Profile" ON "Profile"."userId" = __base__."id" ' +
          'GROUP BY __base__."id"',
        params: { p_0: 'userId', p_1: 'bio' },
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id`, JSON_ARRAYAGG(JSON_OBJECT(:p_0:, `Profile`.`userId`, :p_1:, `Profile`.`bio`)) AS `profile` ' +
          'FROM `users` AS __base__ LEFT JOIN `profiles` AS `Profile` ON `Profile`.`userId` = __base__.`id` ' +
          'GROUP BY __base__.`id`',
        params: { p_0: 'userId', p_1: 'bio' },
      },
    },
  },
  {
    // A composite join key: EVERY `on` entry is a condition and they AND
    // together. Cross-dialect counterpart of the Mongo multi-field
    // `$lookup` case — the tenant correlation must not be dropped.
    name: 'SELECT with a composite JOIN key ANDs every on entry',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'userId', 'tenantId'],
      joins: {
        U: {
          table: 'users',
          columns: ['id', 'tenantId', 'name'],
          type: 'LEFT',
          on: { '@U.@id': '@userId', '@U.@tenantId': '@tenantId' },
        },
      },
      projection: { '@id': true, '@U.@name': 'userName' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "id", "U"."name" AS "userName" FROM "orders" AS __base__ ' +
          'LEFT JOIN "users" AS "U" ON "U"."id" = __base__."userId" AND "U"."tenantId" = __base__."tenantId"',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id", "U"."name" AS "userName" FROM "orders" AS __base__ ' +
          'LEFT JOIN "users" AS "U" ON "U"."id" = __base__."userId" AND "U"."tenantId" = __base__."tenantId"',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id`, `U`.`name` AS `userName` FROM `orders` AS __base__ ' +
          'LEFT JOIN `users` AS `U` ON `U`.`id` = __base__.`userId` AND `U`.`tenantId` = __base__.`tenantId`',
        params: {},
      },
    },
  },
  {
    // A null `on` value is a NULL check; `= NULL` would never match.
    name: 'SELECT with a null JOIN on value emits IS NULL',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'grants',
      columns: ['pid', 'perm'],
      joins: {
        P: {
          table: 'principals',
          columns: ['id', 'org', 'name'],
          type: 'INNER',
          on: { '@P.@id': '@pid', '@P.@org': null },
        },
      },
      projection: { '@perm': true, '@P.@name': 'name' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."perm" AS "perm", "P"."name" AS "name" FROM "grants" AS __base__ ' +
          'INNER JOIN "principals" AS "P" ON "P"."id" = __base__."pid" AND "P"."org" IS NULL',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."perm" AS "perm", "P"."name" AS "name" FROM "grants" AS __base__ ' +
          'INNER JOIN "principals" AS "P" ON "P"."id" = __base__."pid" AND "P"."org" IS NULL',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`perm` AS `perm`, `P`.`name` AS `name` FROM `grants` AS __base__ ' +
          'INNER JOIN `principals` AS `P` ON `P`.`id` = __base__.`pid` AND `P`.`org` IS NULL',
        params: {},
      },
    },
  },
  {
    // Only the listed keys are NULL-safe; `id` keeps plain `=`. A column
    // value and an expression value both take the dialect's operator.
    name: 'SELECT with nullSafe JOIN keys uses NULL-safe equality',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'grants',
      columns: ['pid', 'org', 'level', 'perm'],
      joins: {
        P: {
          table: 'principals',
          columns: ['id', 'org', 'rank', 'name'],
          type: 'INNER',
          on: {
            '@P.@id': '@pid',
            '@P.@org': '@org',
            '@P.@rank': { $$_expression: 'ADD', args: ['@level', 1] },
          },
          nullSafe: ['@P.@org', '@P.@rank'],
        },
      },
      projection: { '@perm': true, '@P.@name': 'name' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."perm" AS "perm", "P"."name" AS "name" FROM "grants" AS __base__ ' +
          'INNER JOIN "principals" AS "P" ON "P"."id" = __base__."pid" ' +
          'AND "P"."org" IS __base__."org" AND "P"."rank" IS (__base__."level" + :p_0:)',
        params: { p_0: 1 },
      },
      postgres: {
        sql:
          'SELECT __base__."perm" AS "perm", "P"."name" AS "name" FROM "grants" AS __base__ ' +
          'INNER JOIN "principals" AS "P" ON "P"."id" = __base__."pid" ' +
          'AND "P"."org" IS NOT DISTINCT FROM __base__."org" ' +
          'AND "P"."rank" IS NOT DISTINCT FROM (__base__."level" + :p_0:)',
        params: { p_0: 1 },
      },
      maria: {
        sql:
          'SELECT __base__.`perm` AS `perm`, `P`.`name` AS `name` FROM `grants` AS __base__ ' +
          'INNER JOIN `principals` AS `P` ON `P`.`id` = __base__.`pid` ' +
          'AND `P`.`org` <=> __base__.`org` AND `P`.`rank` <=> (__base__.`level` + :p_0:)',
        params: { p_0: 1 },
      },
    },
  },
  {
    name: 'SELECT with aggregates and auto GROUP BY',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'amount'],
      aggregates: { total: { $$_aggregate: 'SUM', column: '@amount' } },
      projection: { '@userId': true, '@total': 'total' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" GROUP BY "userId"',
      },
      postgres: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" GROUP BY "userId"',
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, SUM(`amount`) AS `total` FROM `orders` GROUP BY `userId`',
      },
    },
  },
  {
    // STRING_AGG's separator flows through _textParameterize — the same hook
    // that types JSON_ROW object keys (see the JOIN auto-expand case). Only
    // Postgres casts it (`:p_0:::text`): its driver binds strings with an
    // unspecified type and the server cannot infer the string_agg(text, text)
    // overload otherwise. sqlite/maria bind the separator as a plain param.
    name: 'SELECT STRING_AGG separator is text-cast on Postgres',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'tag'],
      aggregates: {
        tags: { $$_aggregate: 'STRING_AGG', column: '@tag', separator: ', ' },
      },
      projection: { '@userId': true, '@tags': 'tags' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "userId" AS "userId", group_concat("tag", :p_0:) AS "tags" FROM "orders" GROUP BY "userId"',
        params: { p_0: ', ' },
      },
      postgres: {
        sql:
          'SELECT "userId" AS "userId", STRING_AGG("tag", :p_0:::text) AS "tags" FROM "orders" GROUP BY "userId"',
        params: { p_0: ', ' },
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, GROUP_CONCAT(`tag` SEPARATOR :p_0:) AS `tags` FROM `orders` GROUP BY `userId`',
        params: { p_0: ', ' },
      },
    },
  },
  {
    // SQLite's group_concat takes DISTINCT only without a separator.
    name: 'SELECT STRING_AGG with distinct',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'tag'],
      aggregates: {
        tags: {
          $$_aggregate: 'STRING_AGG',
          column: '@tag',
          separator: ', ',
          distinct: true,
        },
      },
      projection: { '@userId': true, '@tags': 'tags' },
    },
    throws: ['sqlite'],
    expected: {
      postgres: {
        sql:
          'SELECT "userId" AS "userId", STRING_AGG(DISTINCT "tag", :p_0:::text) AS "tags" FROM "orders" GROUP BY "userId"',
        params: { p_0: ', ' },
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, GROUP_CONCAT(DISTINCT `tag` SEPARATOR :p_0:) AS `tags` FROM `orders` GROUP BY `userId`',
        params: { p_0: ', ' },
      },
    },
  },
  {
    // ARRAY_AGG and JSON_ROW are json_group_array on SQLite, each value
    // written by its storage class. DISTINCT stays inside the aggregate
    // call.
    name: 'SELECT ARRAY_AGG and JSON_ROW on SQLite → json_group_array',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'tag'],
      aggregates: {
        tags: { $$_aggregate: 'ARRAY_AGG', column: '@tag', distinct: true },
        rows: { $$_aggregate: 'JSON_ROW', columns: { id: '@id' } },
      },
      projection: { '@tags': 'tags', '@rows': 'rows' },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT json_group_array(DISTINCT CASE typeof("tag") WHEN 'real' THEN json(printf('%!.17g', "tag")) WHEN 'blob' THEN '\\x' || hex("tag") ELSE "tag" END) AS "tags", json_group_array(json_object(:p_0:, CASE typeof("id") WHEN 'real' THEN json(printf('%!.17g', "id")) WHEN 'blob' THEN '\\x' || hex("id") ELSE "id" END)) AS "rows" FROM "orders"`,
        params: { p_0: 'id' },
      },
      postgres: {
        sql:
          'SELECT ARRAY_AGG(DISTINCT "tag") AS "tags", jsonb_agg(jsonb_build_object(:p_0:::text, "id")) AS "rows" FROM "orders"',
        params: { p_0: 'id' },
      },
      maria: {
        sql:
          'SELECT JSON_ARRAYAGG(DISTINCT `tag`) AS `tags`, JSON_ARRAYAGG(JSON_OBJECT(:p_0:, `id`)) AS `rows` FROM `orders`',
        params: { p_0: 'id' },
      },
    },
  },
  {
    // Aggregates can reference joined columns. The validator pre-collects
    // joined-column names so the aggregate column-scope check sees
    // `o.amount` here.
    name: 'SELECT aggregate over a joined column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      joins: {
        o: {
          table: 'orders',
          columns: ['amount', 'userId'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      aggregates: { total: { $$_aggregate: 'SUM', column: '@o.@amount' } },
      projection: { '@id': 'uid', '@total': 'total' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "uid", SUM("o"."amount") AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id"',
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "uid", SUM("o"."amount") AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id"',
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `uid`, SUM(`o`.`amount`) AS `total` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` GROUP BY __base__.`id`',
      },
    },
  },
  {
    // A declared expression projected alongside an aggregate must be grouped
    // on by its full SQL body — a bare quoted alias (`GROUP BY "label"`)
    // references a column that does not exist (e.g. on Postgres).
    name: 'SELECT GROUP BY emits expression body, not its alias',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: { label: { $$_expression: 'UPPER', args: '@name' } },
      aggregates: { total: { $$_aggregate: 'COUNT' } },
      projection: { '@label': true, '@total': 'total' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT UPPER("name") AS "label", COUNT(1) AS "total" FROM "users" GROUP BY UPPER("name")',
      },
      postgres: {
        sql:
          'SELECT UPPER("name") AS "label", CAST(COUNT(1) AS DOUBLE PRECISION) AS "total" FROM "users" GROUP BY UPPER("name")',
      },
      maria: {
        sql:
          'SELECT UPPER(`name`) AS `label`, CAST(COUNT(1) AS DOUBLE) AS `total` FROM `users` GROUP BY UPPER(`name`)',
      },
    },
  },
  {
    name: 'SELECT TO_STRING casts to the dialect text type',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      expressions: { idText: { $$_expression: 'TO_STRING', args: '@id' } },
      projection: { '@idText': 'idText' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT CAST("id" AS TEXT) AS "idText" FROM "users"',
      },
      postgres: {
        sql: 'SELECT CAST("id" AS TEXT) AS "idText" FROM "users"',
      },
      maria: { sql: 'SELECT CAST(`id` AS CHAR) AS `idText` FROM `users`' },
    },
  },
  {
    name: 'SELECT TO_STRING of a numeric expression',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      expressions: {
        nextText: {
          $$_expression: 'TO_STRING',
          args: { $$_expression: 'ADD', args: ['@id', 1] },
        },
      },
      projection: { '@nextText': 'nextText' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT CAST(("id" + :p_0:) AS TEXT) AS "nextText" FROM "users"',
      },
      postgres: {
        sql: 'SELECT CAST(("id" + :p_0:) AS TEXT) AS "nextText" FROM "users"',
      },
      maria: {
        sql: 'SELECT CAST((`id` + :p_0:) AS CHAR) AS `nextText` FROM `users`',
      },
    },
  },
  {
    name: 'SELECT TO_HEX reads the bytes as uppercase hex, NULL as NULL',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['tag'],
      expressions: { tagHex: { $$_expression: 'TO_HEX', args: '@tag' } },
      projection: { '@tagHex': 'tagHex' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT CASE WHEN "tag" IS NULL THEN NULL ELSE hex("tag") END ' +
          'AS "tagHex" FROM "files"',
      },
      postgres: {
        sql: `SELECT upper(encode("tag", 'hex')) AS "tagHex" FROM "files"`,
      },
      maria: { sql: 'SELECT HEX(`tag`) AS `tagHex` FROM `files`' },
    },
  },
  {
    name: 'JSON_ROW holds a joined binary column as TO_HEX text',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'owners',
      columns: ['id'],
      joins: {
        F: {
          table: 'files',
          columns: ['ownerId', 'tag'],
          on: { '@F.@ownerId': '@id' },
        },
      },
      aggregates: {
        files: {
          $$_aggregate: 'JSON_ROW',
          columns: { tag: { $$_expression: 'TO_HEX', args: '@F.@tag' } },
        },
      },
      projection: { '@id': true, '@files': true },
    },
    expected: {
      sqlite: {
        // JSON_ROW's per-value REAL/BLOB wrap passes the hex text through.
        sql:
          `SELECT __base__."id" AS "id", json_group_array(json_object(:p_0:, CASE typeof(CASE WHEN "F"."tag" IS NULL THEN NULL ELSE hex("F"."tag") END) WHEN 'real' THEN json(printf('%!.17g', CASE WHEN "F"."tag" IS NULL THEN NULL ELSE hex("F"."tag") END)) WHEN 'blob' THEN '\\x' || hex(CASE WHEN "F"."tag" IS NULL THEN NULL ELSE hex("F"."tag") END) ELSE CASE WHEN "F"."tag" IS NULL THEN NULL ELSE hex("F"."tag") END END)) AS "files" FROM "owners" AS __base__ INNER JOIN "files" AS "F" ON "F"."ownerId" = __base__."id" GROUP BY __base__."id"`,
        params: { p_0: 'tag' },
      },
      postgres: {
        sql: 'SELECT __base__."id" AS "id", jsonb_agg(jsonb_build_object(' +
          `:p_0:::text, upper(encode("F"."tag", 'hex')))) AS "files" ` +
          'FROM "owners" AS __base__ INNER JOIN "files" AS "F" ' +
          'ON "F"."ownerId" = __base__."id" GROUP BY __base__."id"',
        params: { p_0: 'tag' },
      },
      maria: {
        sql: 'SELECT __base__.`id` AS `id`, JSON_ARRAYAGG(JSON_OBJECT(' +
          ':p_0:, HEX(`F`.`tag`))) AS `files` FROM `owners` AS __base__ ' +
          'INNER JOIN `files` AS `F` ON `F`.`ownerId` = __base__.`id` ' +
          'GROUP BY __base__.`id`',
        params: { p_0: 'tag' },
      },
    },
  },
  {
    name: 'LITERAL is bound as data where the bare string reads a column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true },
      where: {
        '@name': { $eq: { $$_expression: 'LITERAL', args: '@name' } },
        '@id': { $ne: '@name' },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "users" WHERE "name" = :p_0: AND "id" <> "name"',
        params: { p_0: '@name' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "users" WHERE "name" = :p_0: AND "id" <> "name"',
        params: { p_0: '@name' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `users` WHERE `name` = :p_0: AND `id` <> `name`',
        params: { p_0: '@name' },
      },
    },
  },
  {
    name: 'a LITERAL JSON object is bound whole, as one parameter',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'meta'],
      projection: { '@id': true },
      where: {
        '@meta': { $eq: { $$_expression: 'LITERAL', args: { k: '@id' } } },
      },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "meta" = :p_0:',
        params: { p_0: { k: '@id' } },
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE "meta" = :p_0:',
        params: { p_0: { k: '@id' } },
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE `meta` = :p_0:',
        params: { p_0: { k: '@id' } },
      },
    },
  },
  {
    name: 'UPDATE SET takes a LITERAL as data',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'name'],
      data: { name: { $$_expression: 'LITERAL', args: '@name' } },
      where: { '@id': 1 },
    },
    expected: {
      sqlite: {
        sql: 'UPDATE "users" SET "name" = :p_0: WHERE "id" = :p_1:',
        params: { p_0: '@name', p_1: 1 },
      },
      postgres: {
        sql: 'UPDATE "users" SET "name" = :p_0: WHERE "id" = :p_1:',
        params: { p_0: '@name', p_1: 1 },
      },
      maria: {
        sql: 'UPDATE `users` SET `name` = :p_0: WHERE `id` = :p_1:',
        params: { p_0: '@name', p_1: 1 },
      },
    },
  },
  {
    name: 'SELECT COALESCE, NULLIF and CASE',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name', 'nickname', 'age'],
      expressions: {
        nick: {
          $$_expression: 'COALESCE',
          args: ['@nickname', '@name', 'anon'],
        },
        blank: { $$_expression: 'NULLIF', args: ['@name', ''] },
        tier: {
          $$_expression: 'CASE',
          args: {
            cases: [
              { when: { '@age': { $gte: 18 } }, then: 'adult' },
              { when: { '@age': { $null: true } }, then: null },
            ],
            else: 'minor',
          },
        },
      },
      projection: { '@nick': 'nick', '@blank': 'blank', '@tier': 'tier' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT COALESCE("nickname", "name", :p_0:) AS "nick", NULLIF("name", :p_1:) AS "blank", (CASE WHEN "age" >= :p_2: THEN :p_3: WHEN "age" IS NULL THEN NULL ELSE :p_4: END) AS "tier" FROM "users"',
        params: { p_0: 'anon', p_1: '', p_2: 18, p_3: 'adult', p_4: 'minor' },
      },
      postgres: {
        sql:
          'SELECT COALESCE("nickname", "name", :p_0:) AS "nick", NULLIF("name", :p_1:) AS "blank", (CASE WHEN "age" >= :p_2: THEN :p_3: WHEN "age" IS NULL THEN NULL ELSE :p_4: END) AS "tier" FROM "users"',
        params: { p_0: 'anon', p_1: '', p_2: 18, p_3: 'adult', p_4: 'minor' },
      },
      maria: {
        sql:
          'SELECT COALESCE(`nickname`, `name`, :p_0:) AS `nick`, NULLIF(`name`, :p_1:) AS `blank`, (CASE WHEN `age` >= :p_2: THEN :p_3: WHEN `age` IS NULL THEN NULL ELSE :p_4: END) AS `tier` FROM `users`',
        params: { p_0: 'anon', p_1: '', p_2: 18, p_3: 'adult', p_4: 'minor' },
      },
    },
  },
  {
    name: 'SELECT COALESCE, NULLIF and CASE as numeric operands',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'age', 'score'],
      expressions: {
        total: {
          $$_expression: 'ADD',
          args: ['@score', { $$_expression: 'COALESCE', args: ['@age', 0] }],
        },
        gap: {
          $$_expression: 'SUBTRACT',
          args: ['@score', { $$_expression: 'NULLIF', args: ['@age', 0] }],
        },
        scaled: {
          $$_expression: 'MULTIPLY',
          args: ['@score', {
            $$_expression: 'CASE',
            args: {
              cases: [{ when: { '@age': { $gte: 18 } }, then: 2 }],
              else: 1,
            },
          }],
        },
        ratio: {
          $$_expression: 'DIVIDE',
          args: ['@score', { $$_expression: 'NULLIF', args: ['@age', 0] }],
        },
        size: {
          $$_expression: 'ABS',
          args: [{ $$_expression: 'COALESCE', args: ['@score', '@age'] }],
        },
      },
      projection: {
        '@total': 'total',
        '@gap': 'gap',
        '@scaled': 'scaled',
        '@ratio': 'ratio',
        '@size': 'size',
      },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT ("score" + COALESCE("age", :p_0:)) AS "total", ("score" - NULLIF("age", :p_0:)) AS "gap", ("score" * (CASE WHEN "age" >= :p_1: THEN :p_2: ELSE :p_3: END)) AS "scaled", ("score" / NULLIF("age", :p_0:)) AS "ratio", ABS(COALESCE("score", "age")) AS "size" FROM "users"`,
        params: { p_0: 0, p_1: 18, p_2: 2, p_3: 1 },
      },
      postgres: {
        sql:
          `SELECT ("score" + COALESCE("age", :p_0:)) AS "total", ("score" - NULLIF("age", :p_0:)) AS "gap", ("score" * (CASE WHEN "age" >= :p_1: THEN :p_2: ELSE :p_3: END)) AS "scaled", ("score" / NULLIF("age", :p_0:)) AS "ratio", ABS(COALESCE("score", "age")) AS "size" FROM "users"`,
        params: { p_0: 0, p_1: 18, p_2: 2, p_3: 1 },
      },
      maria: {
        sql:
          `SELECT (\`score\` + COALESCE(\`age\`, :p_0:)) AS \`total\`, (\`score\` - NULLIF(\`age\`, :p_0:)) AS \`gap\`, (\`score\` * (CASE WHEN \`age\` >= :p_1: THEN :p_2: ELSE :p_3: END)) AS \`scaled\`, (\`score\` / NULLIF(\`age\`, :p_0:)) AS \`ratio\`, ABS(COALESCE(\`score\`, \`age\`)) AS \`size\` FROM \`users\``,
        params: { p_0: 0, p_1: 18, p_2: 2, p_3: 1 },
      },
    },
  },
  {
    // A single-argument string expression holding an expression is not a
    // named-argument node. MariaDB casts the conditional date, as it
    // casts a Date: TIMESTAMPADD over its text result returns text.
    name: 'SELECT COALESCE and NULLIF as string and date operands',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name', 'nickname', 'joined'],
      expressions: {
        shout: {
          $$_expression: 'UPPER',
          args: { $$_expression: 'COALESCE', args: ['@nickname', '@name'] },
        },
        size: {
          $$_expression: 'LENGTH',
          args: { $$_expression: 'NULLIF', args: ['@name', ''] },
        },
        renewal: {
          $$_expression: 'DATE_ADD',
          args: {
            date: {
              $$_expression: 'COALESCE',
              args: ['@joined', new Date('2026-01-01T00:00:00.000Z')],
            },
            amount: 1,
            unit: 'YEARS',
          },
        },
      },
      projection: { '@shout': 'shout', '@size': 'size', '@renewal': 'renewal' },
    } satisfies Query<'SELECT'>,
    expected: {
      postgres: {
        sql:
          `SELECT UPPER(COALESCE("nickname", "name")) AS "shout", LENGTH(NULLIF("name", :p_0:)) AS "size", (COALESCE("joined", :p_1:) + (:p_2:::text || ' ' || :p_3:)::interval) AS "renewal" FROM "users"`,
        params: {
          p_0: '',
          p_1: new Date('2026-01-01T00:00:00.000Z'),
          p_2: 1,
          p_3: 'YEARS',
        },
      },
      maria: {
        sql:
          'SELECT UPPER(COALESCE(`nickname`, `name`)) AS `shout`, CHAR_LENGTH(NULLIF(`name`, :p_0:)) AS `size`, TIMESTAMPADD(YEAR, :p_2:, CAST(COALESCE(`joined`, :p_1:) AS DATETIME(6))) AS `renewal` FROM `users`',
        params: {
          p_0: '',
          p_1: new Date('2026-01-01T00:00:00.000Z'),
          p_2: 1,
        },
      },
    },
  },
  {
    // Decision: OQL `SUBSTR` `start` is 1-based on every dialect. The SQL
    // dialects are natively 1-based, so `start: 1` passes straight through
    // and selects from the first character. (The Mongo golden pins the
    // matching 0-based `$substrCP` shift for the same input.)
    name: 'SUBSTR start is 1-based across SQL dialects',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        prefix: {
          $$_expression: 'SUBSTR',
          args: { string: '@name', start: 1, length: 3 },
        },
      },
      projection: { '@id': true, '@prefix': 'prefix' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", SUBSTR("name", :p_0:, :p_1:) AS "prefix" FROM "users"',
        params: { p_0: 1, p_1: 3 },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", SUBSTRING("name" FROM :p_0: FOR :p_1:) AS "prefix" FROM "users"',
        params: { p_0: 1, p_1: 3 },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, SUBSTRING(`name`, :p_0:, :p_1:) AS `prefix` FROM `users`',
        params: { p_0: 1, p_1: 3 },
      },
    },
  },
  // ---------------------------------------------------------------------------
  // LPAD / RPAD
  //
  // SQLite ships neither function, so it composes them. The composition is
  // pinned here because it silently regressed once already: it used to emit
  // `printf('%Ns', …)`, which pads with spaces no matter what fill was
  // requested, and parked the fill in a `/* … */` comment — leaving `p_1`
  // registered in `params` but referenced nowhere the engine could see it.
  //
  // The params assertions below are the guard against that: every bound
  // parameter must appear in executable SQL, never only in a comment.
  //
  // Verified by executing the emitted SQL against SQLite 3.53.4 and diffing
  // against the same query on Postgres 17 and MariaDB 11 — 36/36 cases
  // (custom fill, multi-char fill, truncation, NULL input/length/fill,
  // unicode, empty input, zero/negative length) agree with Postgres.
  // ---------------------------------------------------------------------------
  {
    // The fill must reach executable SQL. `replace()` swaps each space of a
    // `printf`-built run for the fill, the inner `substr` cuts that run to
    // the shortfall, and the outer `substr` truncates an over-long input.
    name: 'LPAD with a custom fill pads with that fill on every dialect',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'LPAD',
          args: { string: '@name', length: 10, fill: '*' },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr(substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', :p_1:), 1, max(0, :p_0: - length("name"))) || "name", 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 10, p_1: '*' },
      },
      postgres: {
        sql: 'SELECT LPAD("name", :p_0:, :p_1:) AS "padded" FROM "users"',
        params: { p_0: 10, p_1: '*' },
      },
      maria: {
        sql: 'SELECT LPAD(`name`, :p_0:, :p_1:) AS `padded` FROM `users`',
        params: { p_0: 10, p_1: '*' },
      },
    },
  },
  {
    // RPAD had the identical defect and gets the identical composition,
    // differing only in which side of the input the pad run is joined to.
    name: 'RPAD with a custom fill pads with that fill on every dialect',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'RPAD',
          args: { string: '@name', length: 10, fill: '*' },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr("name" || substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', :p_1:), 1, max(0, :p_0: - length("name"))), 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 10, p_1: '*' },
      },
      postgres: {
        sql: 'SELECT RPAD("name", :p_0:, :p_1:) AS "padded" FROM "users"',
        params: { p_0: 10, p_1: '*' },
      },
      maria: {
        sql: 'SELECT RPAD(`name`, :p_0:, :p_1:) AS `padded` FROM `users`',
        params: { p_0: 10, p_1: '*' },
      },
    },
  },
  {
    // Omitted fill defaults to a space. SQLite takes the same path with a
    // literal `' '` rather than a second emitter, so only one composition
    // has to be correct — and `params` holds just the length.
    name: 'LPAD without a fill defaults to space',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'LPAD',
          args: { string: '@name', length: 10 },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr(substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', \' \'), 1, max(0, :p_0: - length("name"))) || "name", 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 10 },
      },
      postgres: {
        sql: 'SELECT LPAD("name", :p_0:) AS "padded" FROM "users"',
        params: { p_0: 10 },
      },
      maria: {
        sql: "SELECT LPAD(`name`, :p_0:, ' ') AS `padded` FROM `users`",
        params: { p_0: 10 },
      },
    },
  },
  {
    name: 'RPAD without a fill defaults to space',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'RPAD',
          args: { string: '@name', length: 10 },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr("name" || substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', \' \'), 1, max(0, :p_0: - length("name"))), 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 10 },
      },
      postgres: {
        sql: 'SELECT RPAD("name", :p_0:) AS "padded" FROM "users"',
        params: { p_0: 10 },
      },
      maria: {
        sql: "SELECT RPAD(`name`, :p_0:, ' ') AS `padded` FROM `users`",
        params: { p_0: 10 },
      },
    },
  },
  {
    // Multi-character fill. The other dialects repeat the fill and cut it
    // mid-sequence (`LPAD('x', 6, 'abc')` → `abcabx`); the inner
    // `substr(…, 1, shortfall)` is what reproduces that cut, so the fill
    // must be bound whole rather than assumed to be one character.
    name: 'LPAD carries a multi-character fill through as one bound value',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'LPAD',
          args: { string: '@name', length: 6, fill: 'abc' },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr(substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', :p_1:), 1, max(0, :p_0: - length("name"))) || "name", 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 6, p_1: 'abc' },
      },
      postgres: {
        sql: 'SELECT LPAD("name", :p_0:, :p_1:) AS "padded" FROM "users"',
        params: { p_0: 6, p_1: 'abc' },
      },
      maria: {
        sql: 'SELECT LPAD(`name`, :p_0:, :p_1:) AS `padded` FROM `users`',
        params: { p_0: 6, p_1: 'abc' },
      },
    },
  },
  {
    // Truncation: an input longer than the target width is cut to the
    // width, keeping the leftmost characters, on all three dialects. The
    // outer `substr(…, 1, max(0, length))` is the SQLite half of that.
    name: 'RPAD truncates an over-long input via the outer substr',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      expressions: {
        padded: {
          $$_expression: 'RPAD',
          args: { string: '@name', length: 4, fill: 'ab' },
        },
      },
      projection: { '@padded': 'padded' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT substr("name" || substr(replace(printf(\'%*s\', max(0, :p_0:), \'\'), \' \', :p_1:), 1, max(0, :p_0: - length("name"))), 1, max(0, :p_0:)) AS "padded" FROM "users"',
        params: { p_0: 4, p_1: 'ab' },
      },
      postgres: {
        sql: 'SELECT RPAD("name", :p_0:, :p_1:) AS "padded" FROM "users"',
        params: { p_0: 4, p_1: 'ab' },
      },
      maria: {
        sql: 'SELECT RPAD(`name`, :p_0:, :p_1:) AS `padded` FROM `users`',
        params: { p_0: 4, p_1: 'ab' },
      },
    },
  },
  {
    // $startsWith / $endsWith / $contains splice the bound value into a LIKE
    // pattern. A `%` / `_` / escape-char in that value must be escaped so it
    // matches literally, with an ESCAPE clause naming the escape char.
    name: 'SELECT $startsWith escapes LIKE wildcards',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'path'],
      projection: { '@id': true },
      where: { '@path': { $startsWith: '50%_a\\b' } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "path" LIKE (:p_0: || \'%\') ESCAPE \'\\\'',
        params: { p_0: '50\\%\\_a\\\\b' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "path" LIKE (:p_0: || \'%\') ESCAPE \'\\\'',
        params: { p_0: '50\\%\\_a\\\\b' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `files` WHERE `path` LIKE CONCAT(:p_0:, '%') ESCAPE '\\\\'",
        params: { p_0: '50\\%\\_a\\\\b' },
      },
    },
  },
  {
    name: 'SELECT $contains escapes LIKE wildcards',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'path'],
      projection: { '@id': true },
      where: { '@path': { $contains: 'a%b' } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "path" LIKE (\'%\' || :p_0: || \'%\') ESCAPE \'\\\'',
        params: { p_0: 'a\\%b' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "path" LIKE (\'%\' || :p_0: || \'%\') ESCAPE \'\\\'',
        params: { p_0: 'a\\%b' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `files` WHERE `path` LIKE CONCAT('%', :p_0:, '%') ESCAPE '\\\\'",
        params: { p_0: 'a\\%b' },
      },
    },
  },
  {
    // The LIKE family also accepts an Expression operand. Its wildcards
    // are escaped in SQL, so it matches verbatim as a literal does. The
    // Mongo translator has a matching case (`$expr` + `$indexOfCP`).
    name: 'SELECT $startsWith with an Expression value',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name', 'nick'],
      projection: { '@id': true },
      where: {
        '@name': { $startsWith: { $$_expression: 'LOWER', args: '@nick' } },
      },
    },
    expected: {
      sqlite: {
        sql: String
          .raw`SELECT "id" AS "id" FROM "users" WHERE "name" LIKE (REPLACE(REPLACE(REPLACE(LOWER("nick"), '\', '\\'), '%', '\%'), '_', '\_') || '%') ESCAPE '\'`,
        params: {},
      },
      postgres: {
        sql: String
          .raw`SELECT "id" AS "id" FROM "users" WHERE "name" LIKE (REPLACE(REPLACE(REPLACE(CAST(LOWER("nick") AS TEXT), '\', '\\'), '%', '\%'), '_', '\_') || '%') ESCAPE '\'`,
        params: {},
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE `name` LIKE CONCAT(REPLACE(REPLACE(REPLACE(LOWER(`nick`), '\\\\', '\\\\\\\\'), '%', '\\\\%'), '_', '\\\\_'), '%') ESCAPE '\\\\'",
        params: {},
      },
    },
  },
  {
    name: 'SELECT $contains / $endsWith with a column value',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name', 'nick'],
      projection: { '@id': true },
      where: { '@name': { $contains: '@nick', $endsWith: '@nick' } },
    },
    expected: {
      sqlite: {
        sql: String
          .raw`SELECT "id" AS "id" FROM "users" WHERE "name" LIKE ('%' || REPLACE(REPLACE(REPLACE("nick", '\', '\\'), '%', '\%'), '_', '\_') || '%') ESCAPE '\' AND "name" LIKE ('%' || REPLACE(REPLACE(REPLACE("nick", '\', '\\'), '%', '\%'), '_', '\_')) ESCAPE '\'`,
        params: {},
      },
      postgres: {
        sql: String
          .raw`SELECT "id" AS "id" FROM "users" WHERE "name" LIKE ('%' || REPLACE(REPLACE(REPLACE(CAST("nick" AS TEXT), '\', '\\'), '%', '\%'), '_', '\_') || '%') ESCAPE '\' AND "name" LIKE ('%' || REPLACE(REPLACE(REPLACE(CAST("nick" AS TEXT), '\', '\\'), '%', '\%'), '_', '\_')) ESCAPE '\'`,
        params: {},
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE `name` LIKE CONCAT('%', REPLACE(REPLACE(REPLACE(`nick`, '\\\\', '\\\\\\\\'), '%', '\\\\%'), '_', '\\\\_'), '%') ESCAPE '\\\\' AND `name` LIKE CONCAT('%', REPLACE(REPLACE(REPLACE(`nick`, '\\\\', '\\\\\\\\'), '%', '\\\\%'), '_', '\\\\_')) ESCAPE '\\\\'",
        params: {},
      },
    },
  },
  // ---------------------------------------------------------------------------
  // JSON path filtering — `@col.@key` where `col` is a declared base column
  // ---------------------------------------------------------------------------
  {
    name: 'WHERE JSON path single-level $eq',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@profile.@name': { $eq: 'bob' } },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.name') = :p_0:`,
        params: { p_0: 'bob' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'name' = :p_0:`,
        params: { p_0: 'bob' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) = :p_0:",
        params: { p_0: 'bob' },
      },
    },
  },
  {
    // Deep paths take Postgres's `#>>` text-path accessor; SQLite/MariaDB
    // just grow the '$.a.b' path. Shorthand scalar = implicit $eq.
    name: 'WHERE JSON path deep (shorthand scalar)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@profile.@address.@city': 'Berlin' },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.address.city') = :p_0:`,
        params: { p_0: 'Berlin' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"#>>'{address,city}' = :p_0:`,
        params: { p_0: 'Berlin' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.address.city')) = :p_0:",
        params: { p_0: 'Berlin' },
      },
    },
  },
  {
    name: 'WHERE JSON path $ne and $null',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: {
        '@profile.@kind': { $ne: 'draft' },
        '@profile.@deletedAt': { $null: true },
      },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.kind') <> :p_0: AND json_extract("profile", '$.deletedAt') IS NULL`,
        params: { p_0: 'draft' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'kind' <> :p_0: AND "profile"->>'deletedAt' IS NULL`,
        params: { p_0: 'draft' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.kind')) <> :p_0: AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.deletedAt')) IS NULL",
        params: { p_0: 'draft' },
      },
    },
  },
  {
    // Scalar-array membership — operator form and the bare-array
    // shorthand (implicit IN) both ride the extraction expression.
    name: 'WHERE JSON path $in / $nin and array shorthand',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: {
        '@profile.@kind': { $in: ['a', 'b'], $nin: ['c'] },
        '@profile.@tag': ['x', 'y'],
      },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.kind') IN (:p_0:, :p_1:) AND json_extract("profile", '$.kind') NOT IN (:p_2:) AND json_extract("profile", '$.tag') IN (:p_3:, :p_4:)`,
        params: { p_0: 'a', p_1: 'b', p_2: 'c', p_3: 'x', p_4: 'y' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'kind' IN (:p_0:, :p_1:) AND "profile"->>'kind' NOT IN (:p_2:) AND "profile"->>'tag' IN (:p_3:, :p_4:)`,
        params: { p_0: 'a', p_1: 'b', p_2: 'c', p_3: 'x', p_4: 'y' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.kind')) IN (:p_0:, :p_1:) AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.kind')) NOT IN (:p_2:) AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.tag')) IN (:p_3:, :p_4:)",
        params: { p_0: 'a', p_1: 'b', p_2: 'c', p_3: 'x', p_4: 'y' },
      },
    },
  },
  {
    // Postgres has a real ILIKE; SQLite/MariaDB degrade to LIKE — the
    // same per-dialect behaviour plain columns get.
    name: 'WHERE JSON path $like / $ilike',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@profile.@name': { $like: '%bo%', $ilike: '%BO%' } },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.name') LIKE :p_0: AND json_extract("profile", '$.name') LIKE :p_1:`,
        params: { p_0: '%bo%', p_1: '%BO%' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'name' LIKE :p_0: AND "profile"->>'name' ILIKE :p_1:`,
        params: { p_0: '%bo%', p_1: '%BO%' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) LIKE :p_0: AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) LIKE :p_1:",
        params: { p_0: '%bo%', p_1: '%BO%' },
      },
    },
  },
  {
    // A computed pattern is emitted as the dialect reads it.
    name: 'WHERE $like / $nilike with a computed pattern',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'files',
      columns: ['id', 'path', 'mask'],
      projection: { '@id': true },
      where: {
        '@path': {
          $like: '@mask',
          $nilike: { $$_expression: 'CONCAT', args: ['@mask', '%'] },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "files" WHERE "path" LIKE "mask" AND "path" NOT LIKE "mask" || :p_0:',
        params: { p_0: '%' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "files" WHERE "path" LIKE "mask" AND "path" NOT ILIKE "mask" || :p_0:`,
        params: { p_0: '%' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `files` WHERE `path` LIKE `mask` AND `path` NOT LIKE CONCAT(`mask`, :p_0:)',
        params: { p_0: '%' },
      },
    },
  },
  {
    // The LIKE ESCAPE machinery is fully reused: the bound value's `%`
    // is escaped and the dialect's ESCAPE clause appended, exactly as
    // for a plain column.
    name: 'WHERE JSON path $startsWith escapes LIKE wildcards',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@profile.@name': { $startsWith: 'bo%b' } },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.name') LIKE (:p_0: || '%') ESCAPE '\\'`,
        params: { p_0: 'bo\\%b' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'name' LIKE (:p_0: || '%') ESCAPE '\\'`,
        params: { p_0: 'bo\\%b' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) LIKE CONCAT(:p_0:, '%') ESCAPE '\\\\'",
        params: { p_0: 'bo\\%b' },
      },
    },
  },
  {
    name: 'WHERE JSON path $nlike / $nilike / $endsWith / $contains',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: {
        '@profile.@name': { $nlike: 'x%', $nilike: 'y%' },
        '@profile.@bio': { $endsWith: 'end' },
        '@profile.@tag': { $contains: 'mid' },
      },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE json_extract("profile", '$.name') NOT LIKE :p_0: AND json_extract("profile", '$.name') NOT LIKE :p_1: AND json_extract("profile", '$.bio') LIKE ('%' || :p_2:) ESCAPE '\\' AND json_extract("profile", '$.tag') LIKE ('%' || :p_3: || '%') ESCAPE '\\'`,
        params: { p_0: 'x%', p_1: 'y%', p_2: 'end', p_3: 'mid' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id" FROM "users" WHERE "profile"->>'name' NOT LIKE :p_0: AND "profile"->>'name' NOT ILIKE :p_1: AND "profile"->>'bio' LIKE ('%' || :p_2:) ESCAPE '\\' AND "profile"->>'tag' LIKE ('%' || :p_3: || '%') ESCAPE '\\'`,
        params: { p_0: 'x%', p_1: 'y%', p_2: 'end', p_3: 'mid' },
      },
      maria: {
        sql:
          "SELECT `id` AS `id` FROM `users` WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) NOT LIKE :p_0: AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) NOT LIKE :p_1: AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.bio')) LIKE CONCAT('%', :p_2:) ESCAPE '\\\\' AND JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.tag')) LIKE CONCAT('%', :p_3:, '%') ESCAPE '\\\\'",
        params: { p_0: 'x%', p_1: 'y%', p_2: 'end', p_3: 'mid' },
      },
    },
  },
  {
    // Disambiguation precedence 1 over 3: a join alias with the same name
    // as a declared base column resolves as the JOIN — the JSON path
    // interpretation only fires where the key would otherwise error.
    name: 'WHERE join alias wins over same-named JSON column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      joins: {
        profile: {
          table: 'profiles',
          columns: ['userId', 'name'],
          on: { '@profile.@userId': '@id' },
        },
      },
      projection: { '@id': true },
      where: { '@profile.@name': { $eq: 'bob' } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "id" FROM "users" AS __base__ INNER JOIN "profiles" AS "profile" ON "profile"."userId" = __base__."id" WHERE "profile"."name" = :p_0:',
        params: { p_0: 'bob' },
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id" FROM "users" AS __base__ INNER JOIN "profiles" AS "profile" ON "profile"."userId" = __base__."id" WHERE "profile"."name" = :p_0:',
        params: { p_0: 'bob' },
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id` FROM `users` AS __base__ INNER JOIN `profiles` AS `profile` ON `profile`.`userId` = __base__.`id` WHERE `profile`.`name` = :p_0:',
        params: { p_0: 'bob' },
      },
    },
  },
  {
    // A JSON path on a base column still works when joins are present —
    // the extraction wraps the `__base__`-qualified column.
    name: 'WHERE JSON path on base column alongside a join',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'meta'],
      joins: {
        Author: {
          table: 'authors',
          columns: ['name'],
          on: { '@Author.@name': '@id' },
        },
      },
      projection: { '@id': true },
      where: { '@meta.@rank': { $eq: 'gold' } },
    },
    expected: {
      sqlite: {
        sql:
          `SELECT __base__."id" AS "id" FROM "users" AS __base__ INNER JOIN "authors" AS "Author" ON "Author"."name" = __base__."id" WHERE json_extract(__base__."meta", '$.rank') = :p_0:`,
        params: { p_0: 'gold' },
      },
      postgres: {
        sql:
          `SELECT __base__."id" AS "id" FROM "users" AS __base__ INNER JOIN "authors" AS "Author" ON "Author"."name" = __base__."id" WHERE __base__."meta"->>'rank' = :p_0:`,
        params: { p_0: 'gold' },
      },
      maria: {
        sql:
          "SELECT __base__.`id` AS `id` FROM `users` AS __base__ INNER JOIN `authors` AS `Author` ON `Author`.`name` = __base__.`id` WHERE JSON_UNQUOTE(JSON_EXTRACT(__base__.`meta`, '$.rank')) = :p_0:",
        params: { p_0: 'gold' },
      },
    },
  },
  {
    // JSON paths work in UPDATE WHERE too, sharing the same param stream
    // as SET values.
    name: 'UPDATE with a JSON path in WHERE',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'name', 'profile'],
      data: { name: 'x' },
      where: { '@profile.@name': 'bob' },
    },
    expected: {
      sqlite: {
        sql:
          `UPDATE "users" SET "name" = :p_0: WHERE json_extract("profile", '$.name') = :p_1:`,
        params: { p_0: 'x', p_1: 'bob' },
      },
      postgres: {
        sql:
          `UPDATE "users" SET "name" = :p_0: WHERE "profile"->>'name' = :p_1:`,
        params: { p_0: 'x', p_1: 'bob' },
      },
      maria: {
        sql:
          "UPDATE `users` SET `name` = :p_0: WHERE JSON_UNQUOTE(JSON_EXTRACT(`profile`, '$.name')) = :p_1:",
        params: { p_0: 'x', p_1: 'bob' },
      },
    },
  },
  {
    // Ordered comparisons are refused on JSON paths in v1 — extraction
    // yields text on Postgres/MariaDB but native types on SQLite, so a
    // numeric range would silently differ per dialect. Rejected at the
    // asserts layer (and again defensively at translate time).
    name: 'WHERE JSON path rejects $gt',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@profile.@age': { $gt: 5 } },
    },
    throws: ['sqlite', 'postgres', 'maria'],
  },
  {
    // An unknown first segment is still an error — the JSON-path branch
    // only fires for declared base columns.
    name: 'WHERE unknown first segment still errors',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'profile'],
      projection: { '@id': true },
      where: { '@ghost.@x': 1 },
    },
    throws: ['sqlite', 'postgres', 'maria'],
  },
  {
    // Param dedup keys Dates by their epoch ms. A string that merely
    // LOOKS like one of those internal keys must still bind as a string
    // and get its own placeholder — never collapse onto the Date's.
    name: 'SELECT binds a Date and a key-lookalike string separately',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'events',
      columns: ['id', 'createdAt', 'note'],
      projection: { '@id': true },
      where: {
        '@createdAt': new Date(1000),
        '@note': '__date__1000',
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id" FROM "events" WHERE "createdAt" = :p_0: AND "note" = :p_1:',
        params: { p_0: new Date(1000), p_1: '__date__1000' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "events" WHERE "createdAt" = :p_0: AND "note" = :p_1:',
        params: { p_0: new Date(1000), p_1: '__date__1000' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `events` WHERE `createdAt` = :p_0: AND `note` = :p_1:',
        params: { p_0: new Date(1000), p_1: '__date__1000' },
      },
    },
  },
  {
    // HAVING runs before the SELECT list materialises its aliases, so
    // `HAVING "total" >= …` would fail on Postgres (column does not
    // exist). The translator substitutes alias refs in HAVING with the
    // aggregate's full SQL — `HAVING SUM("amount") >= …`.
    name: 'SELECT HAVING substitutes aggregate alias body',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'amount'],
      aggregates: { total: { $$_aggregate: 'SUM', column: '@amount' } },
      projection: { '@userId': true, '@total': 'total' },
      having: { '@total': { $gte: 100 } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" GROUP BY "userId" HAVING SUM("amount") >= :p_0:',
        params: { p_0: 100 },
      },
      postgres: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" GROUP BY "userId" HAVING SUM("amount") >= :p_0:',
        params: { p_0: 100 },
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, SUM(`amount`) AS `total` FROM `orders` GROUP BY `userId` HAVING SUM(`amount`) >= :p_0:',
        params: { p_0: 100 },
      },
    },
  },
  {
    // A value naming an alias compares the alias's body, as a key naming
    // it does: an expression in WHERE, an aggregate in HAVING.
    name: 'SELECT WHERE and HAVING values naming an alias compare its body',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'amount'],
      expressions: {
        doubled: { $$_expression: 'MULTIPLY', args: ['@userId', 2] },
      },
      aggregates: {
        total: { $$_aggregate: 'SUM', column: '@amount' },
        most: { $$_aggregate: 'MAX', column: '@amount' },
      },
      projection: { '@userId': true, '@total': 'total' },
      where: { '@amount': { $lt: '@doubled' } },
      having: { '@total': { $gt: '@most' } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" WHERE "amount" < ("userId" * :p_0:) GROUP BY "userId" HAVING SUM("amount") > MAX("amount")',
        params: { p_0: 2 },
      },
      postgres: {
        sql:
          'SELECT "userId" AS "userId", SUM("amount") AS "total" FROM "orders" WHERE "amount" < ("userId" * :p_0:) GROUP BY "userId" HAVING SUM("amount") > MAX("amount")',
        params: { p_0: 2 },
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, SUM(`amount`) AS `total` FROM `orders` WHERE `amount` < (`userId` * :p_0:) GROUP BY `userId` HAVING SUM(`amount`) > MAX(`amount`)',
        params: { p_0: 2 },
      },
    },
  },
  {
    // The UPDATE scope holds the expression keys, so a value naming one
    // read as a column the table lacks.
    name: 'UPDATE WHERE value naming an expression alias compares its body',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'qty'],
      expressions: { d: { $$_expression: 'ADD', args: ['@qty', 1] } },
      data: { qty: 0 },
      where: { '@id': { $in: ['@d', 5] } },
    },
    expected: {
      sqlite: {
        sql:
          'UPDATE "users" SET "qty" = :p_0: WHERE "id" IN (("qty" + :p_1:), :p_2:)',
        params: { p_0: 0, p_1: 1, p_2: 5 },
      },
      postgres: {
        sql:
          'UPDATE "users" SET "qty" = :p_0: WHERE "id" IN (("qty" + :p_1:), :p_2:)',
        params: { p_0: 0, p_1: 1, p_2: 5 },
      },
      maria: {
        sql:
          'UPDATE `users` SET `qty` = :p_0: WHERE `id` IN ((`qty` + :p_1:), :p_2:)',
        params: { p_0: 0, p_1: 1, p_2: 5 },
      },
    },
  },
  {
    // COUNT is a bigint on Postgres and MariaDB, so the projected value is
    // cast to reach JS as a number. The cast goes around the whole call,
    // DISTINCT included; HAVING and ORDER BY compare the count itself.
    name: 'SELECT COUNT aggregate is projected as a double',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['userId', 'amount'],
      aggregates: {
        sizes: { $$_aggregate: 'COUNT', column: '@amount', distinct: true },
      },
      projection: { '@userId': true, '@sizes': 'sizes' },
      having: { '@sizes': { $gte: 2 } },
      orderBy: { '@sizes': 'DESC' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "userId" AS "userId", COUNT(DISTINCT "amount") AS "sizes" FROM "orders" GROUP BY "userId" HAVING COUNT(DISTINCT "amount") >= :p_0: ORDER BY COUNT(DISTINCT "amount") DESC',
        params: { p_0: 2 },
      },
      postgres: {
        sql:
          'SELECT "userId" AS "userId", CAST(COUNT(DISTINCT "amount") AS DOUBLE PRECISION) AS "sizes" FROM "orders" GROUP BY "userId" HAVING COUNT(DISTINCT "amount") >= :p_0: ORDER BY COUNT(DISTINCT "amount") DESC',
        params: { p_0: 2 },
      },
      maria: {
        sql:
          'SELECT `userId` AS `userId`, CAST(COUNT(DISTINCT `amount`) AS DOUBLE) AS `sizes` FROM `orders` GROUP BY `userId` HAVING COUNT(DISTINCT `amount`) >= :p_0: ORDER BY COUNT(DISTINCT `amount`) DESC',
        params: { p_0: 2 },
      },
    },
  },
  {
    name: 'SELECT ORDER BY + LIMIT + OFFSET',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'createdAt'],
      projection: { '@id': true, '@createdAt': true },
      orderBy: { '@createdAt': 'DESC' },
      limit: 10,
      offset: 20,
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "createdAt" AS "createdAt" FROM "users" ORDER BY "createdAt" DESC LIMIT 10 OFFSET 20',
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "createdAt" AS "createdAt" FROM "users" ORDER BY "createdAt" DESC LIMIT 10 OFFSET 20',
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `createdAt` AS `createdAt` FROM `users` ORDER BY `createdAt` DESC LIMIT 10 OFFSET 20',
      },
    },
  },
  {
    name: 'SELECT ORDER BY an unprojected column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@name': true },
      orderBy: { '@id': 'ASC' },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "name" AS "name" FROM "users" ORDER BY "id" ASC',
      },
      postgres: {
        sql: 'SELECT "name" AS "name" FROM "users" ORDER BY "id" ASC',
      },
      maria: {
        sql: 'SELECT `name` AS `name` FROM `users` ORDER BY `id` ASC',
      },
    },
  },
  {
    // `limit` alone is unaffected by the offset-only sentinel — no OFFSET
    // clause is emitted at all.
    name: 'SELECT LIMIT without OFFSET',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      projection: { '@id': true },
      limit: 10,
    },
    expected: {
      sqlite: { sql: 'SELECT "id" AS "id" FROM "users" LIMIT 10' },
      postgres: { sql: 'SELECT "id" AS "id" FROM "users" LIMIT 10' },
      maria: { sql: 'SELECT `id` AS `id` FROM `users` LIMIT 10' },
    },
  },
  {
    // `offset` without `limit` is valid OQL but NOT valid SQL everywhere:
    // SQLite's grammar only accepts OFFSET as part of a LIMIT clause and
    // MariaDB/MySQL reject a bare OFFSET outright. Each dialect supplies
    // its documented "all remaining rows" limit sentinel; Postgres takes
    // a standalone OFFSET and needs none.
    name: 'SELECT OFFSET without LIMIT emits dialect-valid SQL',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      projection: { '@id': true },
      offset: 20,
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" LIMIT -1 OFFSET 20',
        params: {},
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" OFFSET 20',
        params: {},
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `users` LIMIT 18446744073709551615 OFFSET 20',
        params: {},
      },
    },
  },
  {
    name: 'SELECT OFFSET 0 without LIMIT still emits a valid tail',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      projection: { '@id': true },
      offset: 0,
    },
    expected: {
      sqlite: { sql: 'SELECT "id" AS "id" FROM "users" LIMIT -1 OFFSET 0' },
      postgres: { sql: 'SELECT "id" AS "id" FROM "users" OFFSET 0' },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `users` LIMIT 18446744073709551615 OFFSET 0',
      },
    },
  },
  {
    name: 'SELECT ORDER BY + OFFSET without LIMIT (paging without a page size)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'createdAt'],
      projection: { '@id': true, '@createdAt': true },
      orderBy: { '@createdAt': 'DESC' },
      offset: 5,
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "createdAt" AS "createdAt" FROM "users" ORDER BY "createdAt" DESC LIMIT -1 OFFSET 5',
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "createdAt" AS "createdAt" FROM "users" ORDER BY "createdAt" DESC OFFSET 5',
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `createdAt` AS `createdAt` FROM `users` ORDER BY `createdAt` DESC LIMIT 18446744073709551615 OFFSET 5',
      },
    },
  },

  // ---------------------------------------------------------------------------
  // SELECT DISTINCT
  // ---------------------------------------------------------------------------
  {
    name: 'SELECT DISTINCT dedups the projection',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'role'],
      distinct: true,
      projection: { '@role': true },
    },
    expected: {
      sqlite: {
        sql: 'SELECT DISTINCT "role" AS "role" FROM "users"',
        params: {},
      },
      postgres: {
        sql: 'SELECT DISTINCT "role" AS "role" FROM "users"',
        params: {},
      },
      maria: {
        sql: 'SELECT DISTINCT `role` AS `role` FROM `users`',
        params: {},
      },
    },
  },
  {
    name: 'SELECT distinct:false emits a plain SELECT',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      distinct: false,
      projection: { '@id': true },
    },
    expected: {
      sqlite: { sql: 'SELECT "id" AS "id" FROM "users"', params: {} },
      postgres: { sql: 'SELECT "id" AS "id" FROM "users"', params: {} },
      maria: { sql: 'SELECT `id` AS `id` FROM `users`', params: {} },
    },
  },
  // ---------------------------------------------------------------------------
  // SELECT … FOR UPDATE
  // ---------------------------------------------------------------------------
  {
    name: 'SELECT forUpdate ends the statement, after LIMIT and OFFSET',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'jobs',
      schema: 'app',
      columns: ['id', 'state'],
      projection: { '@id': true },
      where: { '@state': 'due' },
      orderBy: { '@id': 'ASC' },
      limit: 5,
      offset: 10,
      forUpdate: true,
    },
    expected: {
      postgres: {
        sql:
          'SELECT "id" AS "id" FROM "app"."jobs" WHERE "state" = :p_0: ORDER BY "id" ASC LIMIT 5 OFFSET 10 FOR UPDATE',
        params: { p_0: 'due' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id` FROM `app`.`jobs` WHERE `state` = :p_0: ORDER BY `id` ASC LIMIT 5 OFFSET 10 FOR UPDATE',
        params: { p_0: 'due' },
      },
    },
    throws: ['sqlite'],
  },
  {
    name: 'SELECT forUpdate:false emits a plain SELECT',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'jobs',
      columns: ['id'],
      projection: { '@id': true },
      forUpdate: false,
    },
    expected: {
      sqlite: { sql: 'SELECT "id" AS "id" FROM "jobs"', params: {} },
      postgres: { sql: 'SELECT "id" AS "id" FROM "jobs"', params: {} },
      maria: { sql: 'SELECT `id` AS `id` FROM `jobs`', params: {} },
    },
  },
  {
    // The fan-out shape DISTINCT exists for: a to-many JOIN used only for
    // filtering multiplies the base rows; DISTINCT collapses them again.
    name: 'SELECT DISTINCT collapses JOIN fan-out',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      distinct: true,
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'status'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      projection: { '@id': true, '@name': true },
      where: { '@o.@status': 'paid' },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT DISTINCT __base__."id" AS "id", __base__."name" AS "name" ' +
          'FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ' +
          'WHERE "o"."status" = :p_0:',
        params: { p_0: 'paid' },
      },
      postgres: {
        sql:
          'SELECT DISTINCT __base__."id" AS "id", __base__."name" AS "name" ' +
          'FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ' +
          'WHERE "o"."status" = :p_0:',
        params: { p_0: 'paid' },
      },
      maria: {
        sql:
          'SELECT DISTINCT __base__.`id` AS `id`, __base__.`name` AS `name` ' +
          'FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` ' +
          'WHERE `o`.`status` = :p_0:',
        params: { p_0: 'paid' },
      },
    },
  },

  // ---------------------------------------------------------------------------
  // $exists / $nexists — correlated (NOT) EXISTS subqueries
  // ---------------------------------------------------------------------------
  {
    // No outer joins: the outer correlation ref must be qualified with the
    // outer table's own name — a bare "id" inside the subquery would be
    // captured by the subquery table's scope. Literal `on` values and the
    // subquery-local `where` are parameterised in order.
    name: '$exists without outer joins qualifies via the table name',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true, '@name': true },
      where: {
        $exists: {
          table: 'orders',
          on: { '@userId': '@id', '@kind': 'subscription' },
          where: { '@status': { $in: ['paid', 'shipped'] } },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."kind" = :p_0: AND "__exists__"."status" IN (:p_1:, :p_2:))',
        params: { p_0: 'subscription', p_1: 'paid', p_2: 'shipped' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."kind" = :p_0: AND "__exists__"."status" IN (:p_1:, :p_2:))',
        params: { p_0: 'subscription', p_1: 'paid', p_2: 'shipped' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `name` AS `name` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id` ' +
          'AND `__exists__`.`kind` = :p_0: AND `__exists__`.`status` IN (:p_1:, :p_2:))',
        params: { p_0: 'subscription', p_1: 'paid', p_2: 'shipped' },
      },
    },
  },
  {
    // With outer joins the base table is aliased __base__ — the EXISTS
    // correlation resolves through it. Also pins schema-qualified subquery
    // tables and the $nexists (NOT EXISTS) form.
    name: '$nexists with outer joins correlates through __base__',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      joins: {
        p: {
          table: 'profiles',
          columns: ['userId', 'plan'],
          type: 'LEFT',
          on: { '@p.@userId': '@id' },
        },
      },
      projection: { '@id': true, '@p.@plan': 'plan' },
      where: {
        $nexists: {
          table: 'bans',
          schema: 'audit',
          on: { '@userId': '@id' },
        },
      },
    },
    expected: {
      sqlite: {
        sql: 'SELECT __base__."id" AS "id", "p"."plan" AS "plan" ' +
          'FROM "users" AS __base__ LEFT JOIN "profiles" AS "p" ON "p"."userId" = __base__."id" ' +
          'WHERE NOT EXISTS (SELECT 1 FROM "audit_bans" AS "__exists__" WHERE "__exists__"."userId" = __base__."id")',
        params: {},
      },
      postgres: {
        sql: 'SELECT __base__."id" AS "id", "p"."plan" AS "plan" ' +
          'FROM "users" AS __base__ LEFT JOIN "profiles" AS "p" ON "p"."userId" = __base__."id" ' +
          'WHERE NOT EXISTS (SELECT 1 FROM "audit"."bans" AS "__exists__" WHERE "__exists__"."userId" = __base__."id")',
        params: {},
      },
      maria: {
        sql: 'SELECT __base__.`id` AS `id`, `p`.`plan` AS `plan` ' +
          'FROM `users` AS __base__ LEFT JOIN `profiles` AS `p` ON `p`.`userId` = __base__.`id` ' +
          'WHERE NOT EXISTS (SELECT 1 FROM `audit`.`bans` AS `__exists__` WHERE `__exists__`.`userId` = __base__.`id`)',
        params: {},
      },
    },
  },
  {
    // An unaliased outer table is referenced by the name FROM gives it.
    // SQLite folds the schema into that name, so a bare "users" would not
    // resolve there; Postgres and MariaDB expose a schema-qualified table
    // by its bare name. Covers the WHERE and the CASE correlation.
    name: '$exists correlates to a schema-qualified outer table',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      schema: 'app',
      columns: ['id'],
      expressions: {
        buyer: {
          $$_expression: 'CASE',
          args: {
            cases: [{
              when: { $exists: { table: 'orders', on: { '@userId': '@id' } } },
              then: 'yes',
            }],
            else: 'no',
          },
        },
      },
      projection: { '@id': true, '@buyer': true },
      where: {
        $exists: { table: 'orders', schema: 'app', on: { '@userId': '@id' } },
      },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id", (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) AS "buyer" FROM "app_users" WHERE EXISTS ' +
          '(SELECT 1 FROM "app_orders" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id")',
        params: { p_0: 'yes', p_1: 'no' },
      },
      postgres: {
        sql: 'SELECT "id" AS "id", (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) AS "buyer" FROM "app"."users" WHERE EXISTS ' +
          '(SELECT 1 FROM "app"."orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: { p_0: 'yes', p_1: 'no' },
      },
      maria: {
        sql: 'SELECT `id` AS `id`, (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`) ' +
          'THEN :p_0: ELSE :p_1: END) AS `buyer` FROM `app`.`users` WHERE EXISTS ' +
          '(SELECT 1 FROM `app`.`orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: { p_0: 'yes', p_1: 'no' },
      },
    },
  },
  {
    name: '$exists in HAVING correlates to a schema-qualified outer table',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      schema: 'app',
      columns: ['id'],
      aggregates: { n: { $$_aggregate: 'COUNT' } },
      projection: { '@id': true, '@n': true },
      having: { $exists: { table: 'orders', on: { '@userId': '@id' } } },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", COUNT(1) AS "n" FROM "app_users" GROUP BY "id" HAVING EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id")',
        params: {},
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", CAST(COUNT(1) AS DOUBLE PRECISION) AS "n" FROM "app"."users" GROUP BY "id" HAVING EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: {},
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, CAST(COUNT(1) AS DOUBLE) AS `n` FROM `app`.`users` GROUP BY `id` HAVING EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: {},
      },
    },
  },
  {
    // Only the listed correlation key is NULL-safe; `tenant` keeps `=`.
    name: '$exists with a nullSafe key uses NULL-safe equality',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'principals',
      columns: ['tenant', 'org', 'name'],
      projection: { '@name': true },
      where: {
        $exists: {
          table: 'grants',
          on: { '@tenant': '@tenant', '@org': '@org' },
          nullSafe: ['@org'],
        },
      },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "name" AS "name" FROM "principals" WHERE EXISTS ' +
          '(SELECT 1 FROM "grants" AS "__exists__" WHERE "__exists__"."tenant" = "principals"."tenant" ' +
          'AND "__exists__"."org" IS "principals"."org")',
        params: {},
      },
      postgres: {
        sql: 'SELECT "name" AS "name" FROM "principals" WHERE EXISTS ' +
          '(SELECT 1 FROM "grants" AS "__exists__" WHERE "__exists__"."tenant" = "principals"."tenant" ' +
          'AND "__exists__"."org" IS NOT DISTINCT FROM "principals"."org")',
        params: {},
      },
      maria: {
        sql: 'SELECT `name` AS `name` FROM `principals` WHERE EXISTS ' +
          '(SELECT 1 FROM `grants` AS `__exists__` WHERE `__exists__`.`tenant` = `principals`.`tenant` ' +
          'AND `__exists__`.`org` <=> `principals`.`org`)',
        params: {},
      },
    },
  },
  {
    name: '$exists composes inside $or',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'role'],
      projection: { '@id': true },
      where: {
        $or: [
          { '@role': 'admin' },
          { $exists: { table: 'orders', on: { '@userId': '@id' } } },
        ],
      },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE (("role" = :p_0:) OR ' +
          '(EXISTS (SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")))',
        params: { p_0: 'admin' },
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "users" WHERE (("role" = :p_0:) OR ' +
          '(EXISTS (SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")))',
        params: { p_0: 'admin' },
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `users` WHERE ((`role` = :p_0:) OR ' +
          '(EXISTS (SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)))',
        params: { p_0: 'admin' },
      },
    },
  },
  {
    // A $exists whose sub-`where` itself carries a nested $exists.
    // __prefixExistsKeys passes the nested spec through untouched (it only
    // rewrites plain column keys), then __translateExists recurses. The
    // inner subquery is aliased "__exists_1__" so it does not shadow the
    // outer one, and its bare `@id` is the outer subquery's column. The
    // inner `1` is a plain literal and parameterises; the outer `@id`
    // still correlates to the query root.
    name: '$exists nested inside a sub-where correlates to its parent',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true, '@name': true },
      where: {
        $exists: {
          table: 'orders',
          on: { '@userId': '@id' },
          where: {
            $exists: {
              table: 'refunds',
              on: { '@orderId': '@id', '@kind': 1 },
            },
          },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND EXISTS (SELECT 1 FROM "refunds" AS "__exists_1__" WHERE "__exists_1__"."orderId" = "__exists__"."id" AND "__exists_1__"."kind" = :p_0:))',
        params: { p_0: 1 },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND EXISTS (SELECT 1 FROM "refunds" AS "__exists_1__" WHERE "__exists_1__"."orderId" = "__exists__"."id" AND "__exists_1__"."kind" = :p_0:))',
        params: { p_0: 1 },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `name` AS `name` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id` ' +
          'AND EXISTS (SELECT 1 FROM `refunds` AS `__exists_1__` WHERE `__exists_1__`.`orderId` = `__exists__`.`id` AND `__exists_1__`.`kind` = :p_0:))',
        params: { p_0: 1 },
      },
    },
  },
  {
    // Correlation-safety: values inside an EXISTS sub-`where` are translated in
    // an EMPTY outer scope, so a value-position `@`-string never resolves to a
    // column — not even when the outer query HAS that column (`role` is a base
    // column here). `@role` degrades to a parameterised literal; correlation
    // happens exclusively through `on`.
    name:
      '$exists sub-where value @col degrades to a literal (never correlates)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name', 'role'],
      projection: { '@id': true, '@name': true },
      where: {
        $exists: {
          table: 'orders',
          on: { '@userId': '@id' },
          where: { '@status': '@role' },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."status" = :p_0:)',
        params: { p_0: '@role' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."status" = :p_0:)',
        params: { p_0: '@role' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `name` AS `name` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id` ' +
          'AND `__exists__`.`status` = :p_0:)',
        params: { p_0: '@role' },
      },
    },
  },
  {
    // A null `on` value is a NULL check; `= NULL` would never match.
    name: '$exists with a null on value emits IS NULL',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true, '@name': true },
      where: {
        $exists: {
          table: 'orders',
          on: { '@userId': '@id', '@deletedAt': null },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."deletedAt" IS NULL)',
        params: {},
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" ' +
          'AND "__exists__"."deletedAt" IS NULL)',
        params: {},
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `name` AS `name` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id` ' +
          'AND `__exists__`.`deletedAt` IS NULL)',
        params: {},
      },
    },
  },
  {
    // An `on` value `@x` that names no column in the outer scope degrades to a
    // parameterised literal (the same rule join values follow) — it is NOT
    // emitted as a column ref. Here `@notacolumn` is not a `users` column, so
    // it binds as the literal string '@notacolumn'.
    name:
      '$exists on-value @x that is not an outer column degrades to a literal',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      projection: { '@id': true, '@name': true },
      where: {
        $exists: {
          table: 'orders',
          on: { '@userId': '@notacolumn' },
        },
      },
    },
    expected: {
      sqlite: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = :p_0:)',
        params: { p_0: '@notacolumn' },
      },
      postgres: {
        sql:
          'SELECT "id" AS "id", "name" AS "name" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = :p_0:)',
        params: { p_0: '@notacolumn' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, `name` AS `name` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = :p_0:)',
        params: { p_0: '@notacolumn' },
      },
    },
  },

  // ---------------------------------------------------------------------------
  // COUNT (rewritten to SELECT COUNT(1))
  // ---------------------------------------------------------------------------
  {
    name: 'COUNT becomes SELECT COUNT(1)',
    method: 'count',
    query: {
      type: 'COUNT',
      table: 'users',
      columns: ['id', 'status'],
      where: { '@status': 'active' },
    } satisfies Query<'COUNT'>,
    expected: {
      sqlite: {
        sql:
          'SELECT COUNT(1) AS "__count__" FROM "users" WHERE "status" = :p_0:',
      },
      postgres: {
        sql:
          'SELECT COUNT(1) AS "__count__" FROM "users" WHERE "status" = :p_0:',
      },
      maria: {
        sql:
          'SELECT COUNT(1) AS `__count__` FROM `users` WHERE `status` = :p_0:',
      },
    },
  },
  {
    name: 'COUNT distinct emits COUNT(DISTINCT col)',
    method: 'count',
    query: {
      type: 'COUNT',
      table: 'orders',
      columns: ['id', 'userId'],
      distinct: ['userId'],
    } satisfies Query<'COUNT'>,
    expected: {
      sqlite: {
        sql: 'SELECT COUNT(DISTINCT "userId") AS "__count__" FROM "orders"',
        params: {},
      },
      postgres: {
        sql: 'SELECT COUNT(DISTINCT "userId") AS "__count__" FROM "orders"',
        params: {},
      },
      maria: {
        sql: 'SELECT COUNT(DISTINCT `userId`) AS `__count__` FROM `orders`',
        params: {},
      },
    },
  },
  {
    // The dedup shape COUNT distinct exists for: a to-many JOIN used only
    // for filtering fans the base rows out; COUNT(DISTINCT pk) counts base
    // rows, not the join product. With joins, the column resolves through
    // the __base__ alias.
    name: 'COUNT distinct dedups JOIN fan-out',
    method: 'count',
    query: {
      type: 'COUNT',
      table: 'users',
      columns: ['id'],
      distinct: ['id'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'status'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      where: { '@o.@status': 'paid' },
    } satisfies Query<'COUNT'>,
    expected: {
      sqlite: {
        sql: 'SELECT COUNT(DISTINCT __base__."id") AS "__count__" ' +
          'FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ' +
          'WHERE "o"."status" = :p_0:',
        params: { p_0: 'paid' },
      },
      postgres: {
        sql: 'SELECT COUNT(DISTINCT __base__."id") AS "__count__" ' +
          'FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ' +
          'WHERE "o"."status" = :p_0:',
        params: { p_0: 'paid' },
      },
      maria: {
        sql: 'SELECT COUNT(DISTINCT __base__.`id`) AS `__count__` ' +
          'FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` ' +
          'WHERE `o`.`status` = :p_0:',
        params: { p_0: 'paid' },
      },
    },
  },
  {
    name: 'COUNT with $exists filter',
    method: 'count',
    query: {
      type: 'COUNT',
      table: 'users',
      columns: ['id'],
      where: { $exists: { table: 'orders', on: { '@userId': '@id' } } },
    } satisfies Query<'COUNT'>,
    expected: {
      sqlite: {
        sql: 'SELECT COUNT(1) AS "__count__" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: {},
      },
      postgres: {
        sql: 'SELECT COUNT(1) AS "__count__" FROM "users" WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: {},
      },
      maria: {
        sql: 'SELECT COUNT(1) AS `__count__` FROM `users` WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: {},
      },
    },
  },
  {
    // A CASE condition correlates to the query's own table, as a `where`
    // does, with no join to alias it.
    name: '$exists inside a CASE condition of a SELECT without a join',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      expressions: {
        buyer: {
          $$_expression: 'CASE',
          args: {
            cases: [{
              when: { $exists: { table: 'orders', on: { '@userId': '@id' } } },
              then: 'yes',
            }],
            else: 'no',
          },
        },
      },
      projection: { '@id': true, '@buyer': true },
    },
    expected: {
      sqlite: {
        sql: 'SELECT "id" AS "id", (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) AS "buyer" FROM "users"',
        params: { p_0: 'yes', p_1: 'no' },
      },
      postgres: {
        sql: 'SELECT "id" AS "id", (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) AS "buyer" FROM "users"',
        params: { p_0: 'yes', p_1: 'no' },
      },
      maria: {
        sql: 'SELECT `id` AS `id`, (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`) ' +
          'THEN :p_0: ELSE :p_1: END) AS `buyer` FROM `users`',
        params: { p_0: 'yes', p_1: 'no' },
      },
    },
  },

  // ---------------------------------------------------------------------------
  // INSERT
  // ---------------------------------------------------------------------------
  {
    name: 'INSERT single row, all columns present, with RETURNING',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'users',
      columns: ['id', 'name', 'email'],
      data: { id: 1, name: 'John', email: 'john@x.com' },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:) RETURNING "id", "name", "email"',
        params: { p_0: 1, p_1: 'John', p_2: 'john@x.com' },
      },
      postgres: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:) RETURNING "id", "name", "email"',
      },
      maria: {
        sql:
          'INSERT INTO `users` (`id`, `name`, `email`) VALUES (:p_0:, :p_1:, :p_2:) RETURNING `id`, `name`, `email`',
      },
    },
  },
  {
    // A written value never shares a placeholder with an equal one: on
    // Postgres one placeholder has one type, and TIME and VARCHAR differ.
    name: 'INSERT one string into two columns binds it twice',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'slots',
      columns: ['id', 'at', 'label'],
      data: { id: 1, at: '10:00:00', label: '10:00:00' },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "slots" ("id", "at", "label") VALUES (:p_0:, :p_1:, :p_2:) RETURNING "id", "at", "label"',
        params: { p_0: 1, p_1: '10:00:00', p_2: '10:00:00' },
      },
      postgres: {
        sql:
          'INSERT INTO "slots" ("id", "at", "label") VALUES (:p_0:, :p_1:, :p_2:) RETURNING "id", "at", "label"',
      },
      maria: {
        sql:
          'INSERT INTO `slots` (`id`, `at`, `label`) VALUES (:p_0:, :p_1:, :p_2:) RETURNING `id`, `at`, `label`',
      },
    },
  },
  {
    name: 'INSERT row with explicit null and missing column',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'users',
      columns: ['id', 'name', 'email', 'phone'],
      // `phone` is omitted entirely; `email` is explicitly null. Column
      // collection takes from data keys (so `phone` is absent), so this
      // INSERT only writes id/name/email.
      data: { id: 1, name: 'John', email: null },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, NULL) RETURNING "id", "name", "email", "phone"',
        params: { p_0: 1, p_1: 'John' },
      },
      postgres: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, NULL) RETURNING "id", "name", "email", "phone"',
      },
      maria: {
        sql:
          'INSERT INTO `users` (`id`, `name`, `email`) VALUES (:p_0:, :p_1:, NULL) RETURNING `id`, `name`, `email`, `phone`',
      },
    },
  },
  {
    name: 'INSERT multi-row with column missing in some rows',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'users',
      columns: ['id', 'name', 'email'],
      // First row has email; second doesn't — gets DEFAULT (PG/Maria) or
      // NULL (sqlite — see SQLiteTranslator._renderInsertValue) in row 2.
      data: [
        { id: 1, name: 'John', email: 'j@x.com' },
        { id: 2, name: 'Jane' },
      ],
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:), (:p_3:, :p_4:, NULL) ' +
          'RETURNING "id", "name", "email"',
        params: { p_0: 1, p_1: 'John', p_2: 'j@x.com', p_3: 2, p_4: 'Jane' },
      },
      postgres: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:), (:p_3:, :p_4:, DEFAULT) ' +
          'RETURNING "id", "name", "email"',
      },
      maria: {
        sql:
          'INSERT INTO `users` (`id`, `name`, `email`) VALUES (:p_0:, :p_1:, :p_2:), (:p_3:, :p_4:, DEFAULT) ' +
          'RETURNING `id`, `name`, `email`',
      },
    },
  },
  {
    name:
      'INSERT with UNIX_TIMESTAMP — seconds by default, milliseconds by unit, 64-bit integer on every dialect',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'logs',
      columns: ['id', 'createdAt', 'updatedAt'],
      data: {
        id: 1,
        createdAt: { $$_expression: 'UNIX_TIMESTAMP' },
        updatedAt: { $$_expression: 'UNIX_TIMESTAMP', unit: 'milliseconds' },
      },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          `INSERT INTO "logs" ("id", "createdAt", "updatedAt") VALUES (:p_0:, CAST(strftime('%s', 'now') AS INTEGER), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) RETURNING "id", "createdAt", "updatedAt"`,
      },
      postgres: {
        sql:
          'INSERT INTO "logs" ("id", "createdAt", "updatedAt") VALUES (:p_0:, FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP))::BIGINT, FLOOR(EXTRACT(EPOCH FROM CURRENT_TIMESTAMP) * 1000)::BIGINT) RETURNING "id", "createdAt", "updatedAt"',
      },
      maria: {
        sql:
          'INSERT INTO `logs` (`id`, `createdAt`, `updatedAt`) VALUES (:p_0:, UNIX_TIMESTAMP(), CAST(FLOOR(UNIX_TIMESTAMP(NOW(3)) * 1000) AS SIGNED)) RETURNING `id`, `createdAt`, `updatedAt`',
      },
    },
  },
  {
    name: 'INSERT with expression value (NOW)',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'logs',
      columns: ['id', 'createdAt'],
      data: { id: 1, createdAt: { $$_expression: 'NOW' } },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          `INSERT INTO "logs" ("id", "createdAt") VALUES (:p_0:, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING "id", "createdAt"`,
      },
      postgres: {
        sql:
          'INSERT INTO "logs" ("id", "createdAt") VALUES (:p_0:, CURRENT_TIMESTAMP) RETURNING "id", "createdAt"',
      },
      maria: {
        sql:
          'INSERT INTO `logs` (`id`, `createdAt`) VALUES (:p_0:, NOW()) RETURNING `id`, `createdAt`',
      },
    },
  },
  {
    name: 'INSERT with DATE_ADD of NOW',
    method: 'insert',
    query: {
      type: 'INSERT',
      table: 'logs',
      columns: ['id', 'dueAt'],
      data: {
        id: 7,
        dueAt: {
          $$_expression: 'DATE_ADD',
          args: { date: { $$_expression: 'NOW' }, amount: 1, unit: 'DAYS' },
        },
      },
    } satisfies Query<'INSERT'>,
    expected: {
      sqlite: {
        sql:
          `INSERT INTO "logs" ("id", "dueAt") VALUES (:p_0:, strftime('%Y-%m-%dT%H:%M:%fZ', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), :p_1: || ' ' || :p_2:)) RETURNING "id", "dueAt"`,
        params: { p_0: 7, p_1: 1, p_2: 'DAYS' },
      },
      postgres: {
        sql:
          `INSERT INTO "logs" ("id", "dueAt") VALUES (:p_0:, (CURRENT_TIMESTAMP + (:p_1:::text || ' ' || :p_2:)::interval)) RETURNING "id", "dueAt"`,
        params: { p_0: 7, p_1: 1, p_2: 'DAYS' },
      },
      maria: {
        sql:
          'INSERT INTO `logs` (`id`, `dueAt`) VALUES (:p_0:, TIMESTAMPADD(DAY, :p_1:, NOW())) RETURNING `id`, `dueAt`',
        params: { p_0: 7, p_1: 1 },
      },
    },
  },

  {
    // SQLite stores DB-side timestamps as ISO 8601 UTC text, the format its
    // drivers write for a Date, so they parse as UTC and sort correctly.
    name: 'SQLite timestamps are ISO 8601 UTC (CURRENT_TIMESTAMP, DATE_ADD)',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'createdAt'],
      expressions: {
        stamp: { $$_expression: 'CURRENT_TIMESTAMP' },
        due: {
          $$_expression: 'DATE_ADD',
          args: { date: '@createdAt', amount: 7, unit: 'DAYS' },
        },
      },
      projection: { '@id': true, '@stamp': 'stamp', '@due': 'due' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id", strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS "stamp", strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", :p_0: || ' ' || :p_1:) AS "due" FROM "orders"`,
      },
    },
  },

  {
    // Each dialect's own CURRENT_TIME.
    name: 'CURRENT_TIME in a projection and a filter',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'shifts',
      columns: ['id', 'startsAt'],
      expressions: { clock: { $$_expression: 'CURRENT_TIME' } },
      projection: { '@id': true, '@clock': 'clock' },
      where: { '@startsAt': { $lte: { $$_expression: 'CURRENT_TIME' } } },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id", time('now') AS "clock" FROM "shifts" WHERE "startsAt" <= time('now')`,
        params: {},
      },
      postgres: {
        sql:
          `SELECT "id" AS "id", CURRENT_TIME AS "clock" FROM "shifts" WHERE "startsAt" <= CURRENT_TIME`,
        params: {},
      },
      maria: {
        sql:
          `SELECT \`id\` AS \`id\`, CURRENT_TIME() AS \`clock\` FROM \`shifts\` WHERE \`startsAt\` <= CURRENT_TIME()`,
        params: {},
      },
    },
  },

  {
    // MariaDB binds a Date as text, and TIMESTAMPADD over text returns text:
    // the cast makes the result a DATETIME. On Postgres the cast is for the
    // view below, the bound value is a timestamptz already.
    name: 'DATE_ADD on a Date value casts it on Postgres and MariaDB',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id'],
      expressions: {
        due: {
          $$_expression: 'DATE_ADD',
          args: {
            date: new Date('2026-01-31T10:20:30.123Z'),
            amount: 1,
            unit: 'MONTHS',
          },
        },
      },
      projection: { '@id': true, '@due': 'due' },
    } satisfies Query<'SELECT'>,
    expected: {
      postgres: {
        sql:
          `SELECT "id" AS "id", (:p_0:::timestamptz + (:p_1:::text || ' ' || :p_2:)::interval) AS "due" FROM "orders"`,
        params: {
          p_0: new Date('2026-01-31T10:20:30.123Z'),
          p_1: 1,
          p_2: 'MONTHS',
        },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, TIMESTAMPADD(MONTH, :p_1:, CAST(:p_0: AS DATETIME(6))) AS `due` FROM `orders`',
        params: { p_0: new Date('2026-01-31T10:20:30.123Z'), p_1: 1 },
      },
    },
  },

  {
    // A view body carries the Date as a string literal. Untyped, Postgres
    // reads `'…' + interval` as interval + interval and rejects the view.
    name: 'CREATE_VIEW with DATE_ADD on a Date types the inlined literal',
    method: 'createView',
    query: {
      type: 'CREATE_VIEW',
      view: 'due_dates',
      query: {
        type: 'SELECT',
        table: 'orders',
        columns: ['id'],
        expressions: {
          due: {
            $$_expression: 'DATE_ADD',
            args: {
              date: new Date('2026-01-31T10:20:30.123Z'),
              amount: 1,
              unit: 'MONTHS',
            },
          },
        },
        projection: { '@id': true, '@due': 'due' },
      },
    } satisfies Query<'CREATE_VIEW'>,
    expected: {
      postgres: {
        sql:
          `CREATE VIEW "due_dates" AS SELECT "id" AS "id", ('2026-01-31T10:20:30.123Z'::timestamptz + (1::text || ' ' || 'MONTHS')::interval) AS "due" FROM "orders"`,
        params: {},
      },
      maria: {
        sql:
          "CREATE VIEW `due_dates` AS SELECT `id` AS `id`, TIMESTAMPADD(MONTH, 1, CAST('2026-01-31T10:20:30.123Z' AS DATETIME(6))) AS `due` FROM `orders`",
        params: {},
      },
    },
  },

  {
    // MariaDB takes the unit as a keyword, which cannot be bound, so it is
    // the one dialect that inlines it. SQLite's modifier carries the
    // amount's own sign: a `'+' ||` prefix turns -7 into `+-7 DAYS`, which
    // is not a modifier.
    //
    // Postgres and MariaDB cast DATE_DIFF to a double: it reaches JS as a
    // number, where their BIGINT would be a bigint.
    //
    // DATE_DIFF binds the unit on SQLite and Postgres, so one statement
    // serves all six: MONTHS / YEARS take the calendar branch, the rest
    // divide elapsed time. The Postgres CASE around `to` is there for two
    // DATE columns, whose bare difference is an integer EXTRACT rejects.
    name: 'DATE_ADD / DATE_DIFF with a negative amount',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'createdAt', 'shippedAt'],
      expressions: {
        since: {
          $$_expression: 'DATE_ADD',
          args: { date: '@createdAt', amount: -7, unit: 'DAYS' },
        },
        took: {
          $$_expression: 'DATE_DIFF',
          args: { from: '@createdAt', to: '@shippedAt', unit: 'HOURS' },
        },
      },
      projection: { '@id': true, '@since': 'since', '@took': 'took' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id", strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", :p_0: || ' ' || :p_1:) AS "since", (CASE WHEN :p_2: IN ('MONTHS', 'YEARS') THEN ((CAST(strftime('%Y', "shippedAt") AS INTEGER) * 12 + CAST(strftime('%m', "shippedAt") AS INTEGER)) * 2764800000 + CAST(ROUND((julianday("shippedAt") - julianday("shippedAt", 'start of month')) * 86400000) AS INTEGER)) - ((CAST(strftime('%Y', "createdAt") AS INTEGER) * 12 + CAST(strftime('%m', "createdAt") AS INTEGER)) * 2764800000 + CAST(ROUND((julianday("createdAt") - julianday("createdAt", 'start of month')) * 86400000) AS INTEGER)) ELSE CAST(ROUND((julianday("shippedAt") - julianday("createdAt")) * 86400000) AS INTEGER) END / CASE :p_2: WHEN 'DAYS' THEN 86400000 WHEN 'HOURS' THEN 3600000 WHEN 'MINUTES' THEN 60000 WHEN 'SECONDS' THEN 1000 WHEN 'MONTHS' THEN 2764800000 WHEN 'YEARS' THEN 33177600000 END) AS "took" FROM "orders"`,
        params: { p_0: -7, p_1: 'DAYS', p_2: 'HOURS' },
      },
      postgres: {
        sql:
          `SELECT "id" AS "id", ("createdAt" + (:p_0:::text || ' ' || :p_1:)::interval) AS "since", ` +
          `CAST(CASE :p_2: ` +
          `WHEN 'MONTHS' THEN EXTRACT(YEAR FROM age("shippedAt", "createdAt")) * 12 + EXTRACT(MONTH FROM age("shippedAt", "createdAt")) ` +
          `WHEN 'YEARS' THEN EXTRACT(YEAR FROM age("shippedAt", "createdAt")) ` +
          `ELSE TRUNC(EXTRACT(EPOCH FROM (CASE WHEN TRUE THEN "shippedAt" WHEN FALSE THEN "createdAt" ELSE CAST(NULL AS TIMESTAMP) END - "createdAt")) / CASE :p_2: WHEN 'DAYS' THEN 86400 WHEN 'HOURS' THEN 3600 WHEN 'MINUTES' THEN 60 WHEN 'SECONDS' THEN 1 END) END AS DOUBLE PRECISION) AS "took" FROM "orders"`,
        params: { p_0: -7, p_1: 'DAYS', p_2: 'HOURS' },
      },
      maria: {
        sql:
          'SELECT `id` AS `id`, TIMESTAMPADD(DAY, :p_0:, `createdAt`) AS `since`, ' +
          'CAST(TIMESTAMPDIFF(HOUR, `createdAt`, `shippedAt`) AS DOUBLE) AS `took` FROM `orders`',
        params: { p_0: -7 },
      },
    },
  },

  {
    // Postgres has no `%` and no two-argument ROUND for a double, which is
    // what DATE_DIFF returns, and the translator cannot tell a double
    // column from an integer one. Every operand goes through NUMERIC and
    // comes back a double: `slot` and `tenth` the same as the other two.
    name: 'MODULO / ROUND with a precision over DATE_DIFF',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'createdAt', 'shippedAt'],
      expressions: {
        weekday: {
          $$_expression: 'MODULO',
          args: [{
            $$_expression: 'ADD',
            args: [{
              $$_expression: 'DATE_DIFF',
              args: { from: '@createdAt', to: '@shippedAt', unit: 'DAYS' },
            }, 1],
          }, 7],
        },
        took: {
          $$_expression: 'ROUND',
          args: [{
            $$_expression: 'DATE_DIFF',
            args: { from: '@createdAt', to: '@shippedAt', unit: 'DAYS' },
          }, 1],
        },
        slot: { $$_expression: 'MODULO', args: ['@id', 7] },
        tenth: { $$_expression: 'ROUND', args: ['@id', 1] },
      },
      projection: {
        '@weekday': 'weekday',
        '@took': 'took',
        '@slot': 'slot',
        '@tenth': 'tenth',
      },
    } satisfies Query<'SELECT'>,
    expected: {
      postgres: {
        sql:
          `SELECT CAST((CAST((${PG_DATE_DIFF} + :p_1:) AS NUMERIC) % CAST(:p_2: AS NUMERIC)) AS DOUBLE PRECISION) AS "weekday", ` +
          `CAST(ROUND(CAST(${PG_DATE_DIFF} AS NUMERIC), :p_1:) AS DOUBLE PRECISION) AS "took", ` +
          `CAST((CAST("id" AS NUMERIC) % CAST(:p_2: AS NUMERIC)) AS DOUBLE PRECISION) AS "slot", ` +
          `CAST(ROUND(CAST("id" AS NUMERIC), :p_1:) AS DOUBLE PRECISION) AS "tenth" FROM "orders"`,
        params: { p_0: 'DAYS', p_1: 1, p_2: 7 },
      },
    },
  },
  {
    // DIVIDE and MODULO are the dialect's own `/` and `%`. Postgres has no
    // `%` for a double, so MODULO goes through NUMERIC there.
    name: 'DIVIDE and MODULO',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'total', 'qty'],
      expressions: {
        each: { $$_expression: 'DIVIDE', args: ['@total', '@qty'] },
        rest: { $$_expression: 'MODULO', args: ['@total', 2] },
      },
      projection: { '@each': 'each', '@rest': 'rest' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT ("total" / "qty") AS "each", ("total" % :p_0:) AS "rest" FROM "orders"`,
        params: { p_0: 2 },
      },
      postgres: {
        sql:
          `SELECT ("total" / "qty") AS "each", CAST((CAST("total" AS NUMERIC) % CAST(:p_0: AS NUMERIC)) AS DOUBLE PRECISION) AS "rest" FROM "orders"`,
        params: { p_0: 2 },
      },
      maria: {
        sql:
          `SELECT (\`total\` / \`qty\`) AS \`each\`, (\`total\` % :p_0:) AS \`rest\` FROM \`orders\``,
        params: { p_0: 2 },
      },
    },
  },

  {
    // The unit is a translation-time switch, so nothing is bound, and the
    // auto GROUP BY / ORDER BY repeat the projected body.
    name: 'SELECT DATE_TRUNC — group rows by month',
    method: 'select',
    query: {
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
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", 'start of month') AS "month", COUNT(1) AS "total" FROM "orders" GROUP BY strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", 'start of month') ORDER BY strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", 'start of month') ASC`,
        params: {},
      },
      postgres: {
        sql:
          `SELECT date_trunc('month', "createdAt") AS "month", CAST(COUNT(1) AS DOUBLE PRECISION) AS "total" FROM "orders" GROUP BY date_trunc('month', "createdAt") ORDER BY date_trunc('month', "createdAt") ASC`,
        params: {},
      },
      maria: {
        sql:
          "SELECT CAST(DATE_FORMAT(`createdAt`, '%Y-%m-01') AS DATETIME) AS `month`, CAST(COUNT(1) AS DOUBLE) AS `total` FROM `orders` GROUP BY CAST(DATE_FORMAT(`createdAt`, '%Y-%m-01') AS DATETIME) ORDER BY CAST(DATE_FORMAT(`createdAt`, '%Y-%m-01') AS DATETIME) ASC",
        params: {},
      },
    },
  },

  {
    name: 'SELECT DATE_TRUNC — DAYS on a column, YEARS on a nested NOW',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'createdAt'],
      expressions: {
        day: {
          $$_expression: 'DATE_TRUNC',
          args: { date: '@createdAt', unit: 'DAYS' },
        },
        year: {
          $$_expression: 'DATE_TRUNC',
          args: { date: { $$_expression: 'NOW' }, unit: 'YEARS' },
        },
      },
      projection: { '@day': 'day', '@year': 'year' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT strftime('%Y-%m-%dT%H:%M:%fZ', "createdAt", 'start of day') AS "day", strftime('%Y-%m-%dT%H:%M:%fZ', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'start of year') AS "year" FROM "orders"`,
      },
      postgres: {
        sql:
          `SELECT date_trunc('day', "createdAt") AS "day", date_trunc('year', CURRENT_TIMESTAMP) AS "year" FROM "orders"`,
      },
      maria: {
        sql:
          "SELECT CAST(DATE_FORMAT(`createdAt`, '%Y-%m-%d') AS DATETIME) AS `day`, CAST(DATE_FORMAT(NOW(), '%Y-01-01') AS DATETIME) AS `year` FROM `orders`",
      },
    },
  },

  {
    // SQLite has no DATE type: a Date binds as ISO text at UTC midnight,
    // so CURRENT_DATE renders that text to equal a stored day.
    name: 'SELECT a DATE column equal to CURRENT_DATE',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'orders',
      columns: ['id', 'day'],
      projection: { '@id': true },
      where: { '@day': { $eq: { $$_expression: 'CURRENT_DATE' } } },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT "id" AS "id" FROM "orders" WHERE "day" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', 'start of day')`,
      },
      postgres: {
        sql: 'SELECT "id" AS "id" FROM "orders" WHERE "day" = CURRENT_DATE',
      },
      maria: {
        sql: 'SELECT `id` AS `id` FROM `orders` WHERE `day` = CURRENT_DATE()',
      },
    },
  },

  {
    // updateSet: explicit conflict values; references read the EXISTING
    // row, which Postgres only allows through a table qualifier. `id` and
    // `clicks` are both 1 and still bind once each.
    name: 'UPSERT with updateSet (copied column + existing-row expression)',
    method: 'upsert',
    query: {
      type: 'UPSERT',
      table: 'stats',
      columns: ['id', 'label', 'clicks', 'updatedAt'],
      data: { id: 1, label: 'x', clicks: 1 },
      conflictKeys: ['@id'],
      updateOnConflict: ['@label'],
      updateSet: {
        clicks: { $$_expression: 'ADD', args: ['@clicks', 5] },
        updatedAt: { $$_expression: 'NOW' },
      },
    } satisfies Query<'UPSERT'>,
    expected: {
      sqlite: {
        sql:
          `INSERT INTO "stats" AS __base__ ("id", "label", "clicks") VALUES (:p_0:, :p_1:, :p_2:) ON CONFLICT ("id") DO UPDATE SET "label" = excluded."label", "clicks" = (__base__."clicks" + :p_3:), "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') RETURNING "id", "label", "clicks", "updatedAt"`,
      },
      postgres: {
        sql:
          'INSERT INTO "stats" AS __base__ ("id", "label", "clicks") VALUES (:p_0:, :p_1:, :p_2:) ON CONFLICT ("id") DO UPDATE SET "label" = EXCLUDED."label", "clicks" = (__base__."clicks" + :p_3:), "updatedAt" = CURRENT_TIMESTAMP RETURNING "id", "label", "clicks", "updatedAt"',
      },
      maria: {
        sql:
          'INSERT INTO `stats` (`id`, `label`, `clicks`) VALUES (:p_0:, :p_1:, :p_2:) ON DUPLICATE KEY UPDATE `label` = VALUES(`label`), `clicks` = (`clicks` + :p_3:), `updatedAt` = NOW() RETURNING `id`, `label`, `clicks`, `updatedAt`',
      },
    },
  },
  {
    name: 'UPSERT with an empty updateOnConflict ignores the conflict',
    method: 'upsert',
    query: {
      type: 'UPSERT',
      table: 'stats',
      columns: ['id', 'label'],
      data: { id: 1, label: 'x' },
      conflictKeys: ['@id'],
      updateOnConflict: [],
    } satisfies Query<'UPSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "stats" ("id", "label") VALUES (:p_0:, :p_1:) ON CONFLICT ("id") DO NOTHING RETURNING "id", "label"',
      },
      postgres: {
        sql:
          'INSERT INTO "stats" ("id", "label") VALUES (:p_0:, :p_1:) ON CONFLICT ("id") DO NOTHING RETURNING "id", "label"',
      },
      maria: {
        sql:
          'INSERT INTO `stats` (`id`, `label`) VALUES (:p_0:, :p_1:) ON DUPLICATE KEY UPDATE `id` = `id` RETURNING `id`, `label`',
      },
    },
  },

  // ---------------------------------------------------------------------------
  // UPDATE / DELETE
  // ---------------------------------------------------------------------------
  {
    name: 'UPDATE with WHERE (no RETURNING on any dialect)',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'name'],
      data: { name: 'Jane' },
      where: { '@id': 1 },
    } satisfies Query<'UPDATE'>,
    expected: {
      sqlite: {
        sql: 'UPDATE "users" SET "name" = :p_0: WHERE "id" = :p_1:',
      },
      postgres: {
        sql: 'UPDATE "users" SET "name" = :p_0: WHERE "id" = :p_1:',
      },
      maria: {
        sql: 'UPDATE `users` SET `name` = :p_0: WHERE `id` = :p_1:',
      },
    },
  },
  {
    name: 'DELETE with WHERE (no RETURNING on any dialect)',
    method: 'delete',
    query: {
      type: 'DELETE',
      table: 'users',
      columns: ['id', 'status'],
      where: { '@status': 'inactive' },
    } satisfies Query<'DELETE'>,
    expected: {
      sqlite: {
        sql: 'DELETE FROM "users" WHERE "status" = :p_0:',
      },
      postgres: {
        sql: 'DELETE FROM "users" WHERE "status" = :p_0:',
      },
      maria: {
        sql: 'DELETE FROM `users` WHERE `status` = :p_0:',
      },
    },
  },
  {
    // UPDATE/DELETE never alias their table, so EXISTS correlation always
    // takes the table-name-qualified path there.
    name: 'UPDATE with $exists filter',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'status'],
      data: { status: 'vip' },
      where: {
        $exists: { table: 'orders', on: { '@userId': '@id', '@total': 100 } },
      },
    } satisfies Query<'UPDATE'>,
    expected: {
      sqlite: {
        sql: 'UPDATE "users" SET "status" = :p_0: WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" AND "__exists__"."total" = :p_1:)',
        params: { p_0: 'vip', p_1: 100 },
      },
      postgres: {
        sql: 'UPDATE "users" SET "status" = :p_0: WHERE EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id" AND "__exists__"."total" = :p_1:)',
        params: { p_0: 'vip', p_1: 100 },
      },
      maria: {
        sql: 'UPDATE `users` SET `status` = :p_0: WHERE EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id` AND `__exists__`.`total` = :p_1:)',
        params: { p_0: 'vip', p_1: 100 },
      },
    },
  },
  {
    name: 'UPDATE data with $nexists inside a CASE condition',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      columns: ['id', 'status'],
      data: {
        status: {
          $$_expression: 'CASE',
          args: {
            cases: [{
              when: { $nexists: { table: 'orders', on: { '@userId': '@id' } } },
              then: 'guest',
            }],
            else: 'buyer',
          },
        },
      },
    } satisfies Query<'UPDATE'>,
    expected: {
      sqlite: {
        sql: 'UPDATE "users" SET "status" = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END)',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
      postgres: {
        sql: 'UPDATE "users" SET "status" = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END)',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
      maria: {
        sql: 'UPDATE `users` SET `status` = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`) ' +
          'THEN :p_0: ELSE :p_1: END)',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
    },
  },
  {
    name: 'DELETE with $nexists filter',
    method: 'delete',
    query: {
      type: 'DELETE',
      table: 'users',
      columns: ['id'],
      where: { $nexists: { table: 'orders', on: { '@userId': '@id' } } },
    } satisfies Query<'DELETE'>,
    expected: {
      sqlite: {
        sql: 'DELETE FROM "users" WHERE NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: {},
      },
      postgres: {
        sql: 'DELETE FROM "users" WHERE NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: {},
      },
      maria: {
        sql: 'DELETE FROM `users` WHERE NOT EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: {},
      },
    },
  },

  {
    // As for SELECT: the correlation names the schema-qualified table the
    // way the statement does, in the SET CASE and in the WHERE.
    name: 'UPDATE $exists correlates to a schema-qualified table',
    method: 'update',
    query: {
      type: 'UPDATE',
      table: 'users',
      schema: 'app',
      columns: ['id', 'status'],
      data: {
        status: {
          $$_expression: 'CASE',
          args: {
            cases: [{
              when: { $nexists: { table: 'orders', on: { '@userId': '@id' } } },
              then: 'guest',
            }],
            else: 'buyer',
          },
        },
      },
      where: { $exists: { table: 'bans', on: { '@userId': '@id' } } },
    } satisfies Query<'UPDATE'>,
    expected: {
      sqlite: {
        sql: 'UPDATE "app_users" SET "status" = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) WHERE EXISTS ' +
          '(SELECT 1 FROM "bans" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id")',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
      postgres: {
        sql: 'UPDATE "app"."users" SET "status" = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) WHERE EXISTS ' +
          '(SELECT 1 FROM "bans" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
      maria: {
        sql: 'UPDATE `app`.`users` SET `status` = (CASE WHEN NOT EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`) ' +
          'THEN :p_0: ELSE :p_1: END) WHERE EXISTS ' +
          '(SELECT 1 FROM `bans` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: { p_0: 'guest', p_1: 'buyer' },
      },
    },
  },
  {
    name: 'DELETE $exists correlates to a schema-qualified table',
    method: 'delete',
    query: {
      type: 'DELETE',
      table: 'users',
      schema: 'app',
      columns: ['id'],
      expressions: {
        buyer: {
          $$_expression: 'CASE',
          args: {
            cases: [{
              when: { $exists: { table: 'orders', on: { '@userId': '@id' } } },
              then: 'yes',
            }],
            else: 'no',
          },
        },
      },
      where: {
        '@buyer': 'no',
        $nexists: { table: 'bans', on: { '@userId': '@id' } },
      },
    } satisfies Query<'DELETE'>,
    expected: {
      sqlite: {
        sql: 'DELETE FROM "app_users" WHERE (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) = :p_1: AND NOT EXISTS ' +
          '(SELECT 1 FROM "bans" AS "__exists__" WHERE "__exists__"."userId" = "app_users"."id")',
        params: { p_0: 'yes', p_1: 'no' },
      },
      postgres: {
        sql: 'DELETE FROM "app"."users" WHERE (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM "orders" AS "__exists__" WHERE "__exists__"."userId" = "users"."id") ' +
          'THEN :p_0: ELSE :p_1: END) = :p_1: AND NOT EXISTS ' +
          '(SELECT 1 FROM "bans" AS "__exists__" WHERE "__exists__"."userId" = "users"."id")',
        params: { p_0: 'yes', p_1: 'no' },
      },
      maria: {
        sql: 'DELETE FROM `app`.`users` WHERE (CASE WHEN EXISTS ' +
          '(SELECT 1 FROM `orders` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`) ' +
          'THEN :p_0: ELSE :p_1: END) = :p_1: AND NOT EXISTS ' +
          '(SELECT 1 FROM `bans` AS `__exists__` WHERE `__exists__`.`userId` = `users`.`id`)',
        params: { p_0: 'yes', p_1: 'no' },
      },
    },
  },
  // ---------------------------------------------------------------------------
  // UPSERT — divergent (ON CONFLICT vs ON DUPLICATE KEY)
  // ---------------------------------------------------------------------------
  {
    name: 'UPSERT default updates everything except conflict keys',
    method: 'upsert',
    query: {
      type: 'UPSERT',
      table: 'users',
      columns: ['id', 'name', 'email'],
      data: { id: 1, name: 'John', email: 'j@x.com' },
      conflictKeys: ['@id'],
    } satisfies Query<'UPSERT'>,
    expected: {
      sqlite: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:) ' +
          'ON CONFLICT ("id") DO UPDATE SET "name" = excluded."name", "email" = excluded."email" ' +
          'RETURNING "id", "name", "email"',
      },
      postgres: {
        sql:
          'INSERT INTO "users" ("id", "name", "email") VALUES (:p_0:, :p_1:, :p_2:) ' +
          'ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name", "email" = EXCLUDED."email" ' +
          'RETURNING "id", "name", "email"',
      },
      maria: {
        sql:
          'INSERT INTO `users` (`id`, `name`, `email`) VALUES (:p_0:, :p_1:, :p_2:) ' +
          'ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `email` = VALUES(`email`) ' +
          'RETURNING `id`, `name`, `email`',
      },
    },
  },

  // ---------------------------------------------------------------------------
  // DDL
  // ---------------------------------------------------------------------------
  {
    name: 'CREATE_TABLE with PK + unique',
    method: 'createTable',
    query: {
      type: 'CREATE_TABLE',
      table: 'users',
      columns: {
        id: { type: 'INTEGER', nullable: false },
        email: { type: 'VARCHAR', length: 255, nullable: false },
      },
      primaryKey: ['id'],
      uniqueKeys: { email_uk: ['email'] },
      ifNotExists: true,
    } satisfies Query<'CREATE_TABLE'>,
    expected: {
      sqlite: [{
        sql:
          'CREATE TABLE IF NOT EXISTS "users" ("id" INTEGER NOT NULL, "email" TEXT(255) NOT NULL, PRIMARY KEY ("id"), CONSTRAINT "email_uk" UNIQUE ("email"))',
      }],
      postgres: [{
        sql:
          'CREATE TABLE IF NOT EXISTS "users" ("id" INTEGER NOT NULL, "email" VARCHAR(255) NOT NULL, PRIMARY KEY ("id"), CONSTRAINT "email_uk" UNIQUE ("email"))',
      }],
      maria: [{
        sql:
          'CREATE TABLE IF NOT EXISTS `users` (`id` INT NOT NULL, `email` VARCHAR(255) NOT NULL, PRIMARY KEY (`id`), CONSTRAINT `email_uk` UNIQUE (`email`))',
      }],
    },
  },
  {
    // A column `comment` containing a backslash must not break the DDL.
    // MariaDB emits an inline `COMMENT '…'` and treats backslash as a
    // string-literal escape (NO_BACKSLASH_ESCAPES off), so a trailing
    // backslash would escape the closing quote — the emitter must double
    // it (matches _formatLiteral / _likeEscapeClause). Postgres and SQLite
    // emit the comment as a discarded C-style `/* … */` marker, where the
    // backslash is inert and passes through unchanged.
    name: 'CREATE_TABLE: column comment with a backslash escapes per dialect',
    method: 'createTable',
    query: {
      type: 'CREATE_TABLE',
      table: 'docs',
      columns: {
        id: { type: 'INTEGER', nullable: false },
        note: { type: 'INTEGER', comment: 'C:\\' },
      },
      primaryKey: ['id'],
    } satisfies Query<'CREATE_TABLE'>,
    expected: {
      sqlite: [{
        sql:
          'CREATE TABLE "docs" ("id" INTEGER NOT NULL, "note" INTEGER /* C:\\ */, PRIMARY KEY ("id"))',
      }],
      postgres: [{
        sql:
          'CREATE TABLE "docs" ("id" INTEGER NOT NULL, "note" INTEGER /* C:\\ */, PRIMARY KEY ("id"))',
      }],
      maria: [{
        // Backslash doubled — `'C:\\'` in emitted SQL keeps the literal closed.
        sql:
          "CREATE TABLE `docs` (`id` INT NOT NULL, `note` INT COMMENT 'C:\\\\', PRIMARY KEY (`id`))",
      }],
    },
  },
  {
    name: 'CREATE_TABLE: TIMESTAMPTZ + JSONB render per dialect',
    method: 'createTable',
    query: {
      type: 'CREATE_TABLE',
      table: 'events',
      columns: {
        id: { type: 'INTEGER', nullable: false },
        at: { type: 'TIMESTAMPTZ', nullable: false },
        meta: { type: 'JSONB', nullable: true },
      },
      primaryKey: ['id'],
      ifNotExists: true,
    } satisfies Query<'CREATE_TABLE'>,
    expected: {
      // TIMESTAMPTZ → TEXT / TIMESTAMPTZ / TIMESTAMP(6); JSONB → TEXT / JSONB / JSON
      sqlite: [{
        sql:
          'CREATE TABLE IF NOT EXISTS "events" ("id" INTEGER NOT NULL, "at" TEXT NOT NULL, "meta" TEXT, PRIMARY KEY ("id"))',
      }],
      postgres: [{
        sql:
          'CREATE TABLE IF NOT EXISTS "events" ("id" INTEGER NOT NULL, "at" TIMESTAMPTZ NOT NULL, "meta" JSONB, PRIMARY KEY ("id"))',
      }],
      maria: [{
        sql:
          'CREATE TABLE IF NOT EXISTS `events` (`id` INT NOT NULL, `at` TIMESTAMP(6) NOT NULL, `meta` JSON, PRIMARY KEY (`id`))',
      }],
    },
  },
  {
    // Postgres BIT is a bit string: a number written to it or compared
    // with it fails. SMALLINT holds the 0 or 1 as a number.
    name: 'CREATE_TABLE: BIT is an integer column on SQLite and Postgres',
    method: 'createTable',
    query: {
      type: 'CREATE_TABLE',
      table: 'flags',
      columns: {
        id: { type: 'INTEGER', nullable: false },
        lit: { type: 'BIT', nullable: true },
      },
      primaryKey: ['id'],
    } satisfies Query<'CREATE_TABLE'>,
    expected: {
      sqlite: [{
        sql:
          'CREATE TABLE "flags" ("id" INTEGER NOT NULL, "lit" INTEGER, PRIMARY KEY ("id"))',
      }],
      postgres: [{
        sql:
          'CREATE TABLE "flags" ("id" INTEGER NOT NULL, "lit" SMALLINT, PRIMARY KEY ("id"))',
      }],
    },
  },
  {
    // The headline behavior of the SQLite prefix scheme: `schema` folds
    // into the physical name (table AND the FK's REFERENCES target), so
    // a FK crossing a `schema` boundary is a same-file, physically
    // enforceable reference — not something that has to be skipped the
    // way it did under the old ATTACH-per-schema emulation.
    name:
      'CREATE_TABLE: FK across schema is a same-file, prefixed reference on SQLite',
    method: 'createTable',
    query: {
      type: 'CREATE_TABLE',
      table: 'orders',
      schema: 'sales',
      columns: {
        id: { type: 'INTEGER', nullable: false },
        customerId: { type: 'INTEGER', nullable: false },
      },
      primaryKey: ['id'],
      foreignKeys: {
        customer: {
          columns: ['customerId'],
          references: { table: 'customers', schema: 'crm', columns: ['id'] },
          onDelete: 'CASCADE',
        },
      },
    } satisfies Query<'CREATE_TABLE'>,
    expected: {
      sqlite: [{
        sql:
          'CREATE TABLE "sales_orders" ("id" INTEGER NOT NULL, "customerId" INTEGER NOT NULL, PRIMARY KEY ("id"), CONSTRAINT "customer" FOREIGN KEY ("customerId") REFERENCES "crm_customers" ("id") ON DELETE CASCADE)',
      }],
      postgres: [{
        sql:
          'CREATE TABLE "sales"."orders" ("id" INTEGER NOT NULL, "customerId" INTEGER NOT NULL, PRIMARY KEY ("id"), CONSTRAINT "customer" FOREIGN KEY ("customerId") REFERENCES "crm"."customers" ("id") ON DELETE CASCADE)',
      }],
      maria: [{
        sql:
          'CREATE TABLE `sales`.`orders` (`id` INT NOT NULL, `customerId` INT NOT NULL, PRIMARY KEY (`id`), CONSTRAINT `customer` FOREIGN KEY (`customerId`) REFERENCES `crm`.`customers` (`id`) ON DELETE CASCADE)',
      }],
    },
  },
  {
    // Two logical schemas naming an index the same would collide once
    // both live in the one physical SQLite file — the index name is
    // prefixed exactly like the table is.
    name:
      'CREATE_INDEX / DROP_INDEX with schema prefixes the index name on SQLite',
    method: 'createIndex',
    query: {
      type: 'CREATE_INDEX',
      table: 'users',
      schema: 'tenant_a',
      index: 'idx_email',
      columns: ['@email'],
      unique: true,
    } satisfies Query<'CREATE_INDEX'>,
    expected: {
      sqlite: {
        sql:
          'CREATE UNIQUE INDEX "tenant_a_idx_email" ON "tenant_a_users" ("email")',
      },
      postgres: {
        sql: 'CREATE UNIQUE INDEX "idx_email" ON "tenant_a"."users" ("email")',
      },
      maria: {
        sql: 'CREATE UNIQUE INDEX `idx_email` ON `tenant_a`.`users` (`email`)',
      },
    },
  },
  {
    // MariaDB's grammar is `DROP INDEX index_name ON tbl_name`: only the
    // table takes the schema. Postgres qualifies the index itself.
    name: 'DROP_INDEX with schema qualifies only the table on MariaDB',
    method: 'dropIndex',
    query: {
      type: 'DROP_INDEX',
      table: 'users',
      schema: 'tenant_a',
      index: 'idx_email',
    } satisfies Query<'DROP_INDEX'>,
    expected: {
      sqlite: { sql: 'DROP INDEX "tenant_a_idx_email"' },
      postgres: { sql: 'DROP INDEX "tenant_a"."idx_email"' },
      maria: { sql: 'DROP INDEX `idx_email` ON `tenant_a`.`users`' },
    },
  },
  {
    name: 'DROP_INDEX without schema',
    method: 'dropIndex',
    query: {
      type: 'DROP_INDEX',
      table: 'users',
      index: 'idx_email',
    } satisfies Query<'DROP_INDEX'>,
    expected: {
      sqlite: { sql: 'DROP INDEX "idx_email"' },
      postgres: { sql: 'DROP INDEX "idx_email"' },
      maria: { sql: 'DROP INDEX `idx_email` ON `users`' },
    },
  },
  {
    name: 'ALTER_TABLE: add + drop + rename emits multiple statements',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 'users',
      addColumns: { phone: { type: 'VARCHAR', length: 20 } },
      dropColumns: ['legacy'],
      renameTo: 'app_users',
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      sqlite: [
        { sql: 'ALTER TABLE "users" ADD COLUMN "phone" TEXT(20)' },
        { sql: 'ALTER TABLE "users" DROP COLUMN "legacy"' },
        { sql: 'ALTER TABLE "users" RENAME TO "app_users"' },
      ],
      postgres: [
        { sql: 'ALTER TABLE "users" ADD COLUMN "phone" VARCHAR(20)' },
        { sql: 'ALTER TABLE "users" DROP COLUMN "legacy"' },
        { sql: 'ALTER TABLE "users" RENAME TO "app_users"' },
      ],
      maria: [
        { sql: 'ALTER TABLE `users` ADD COLUMN `phone` VARCHAR(20)' },
        { sql: 'ALTER TABLE `users` DROP COLUMN `legacy`' },
        { sql: 'ALTER TABLE `users` RENAME TO `app_users`' },
      ],
    },
  },
  {
    name: 'ALTER_TABLE: rename + re-add under old name orders rename first',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 'users',
      renameColumns: { status: 'legacy_status' },
      addColumns: { status: { type: 'VARCHAR', length: 20 } },
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      sqlite: [
        {
          sql: 'ALTER TABLE "users" RENAME COLUMN "status" TO "legacy_status"',
        },
        { sql: 'ALTER TABLE "users" ADD COLUMN "status" TEXT(20)' },
      ],
      postgres: [
        {
          sql: 'ALTER TABLE "users" RENAME COLUMN "status" TO "legacy_status"',
        },
        { sql: 'ALTER TABLE "users" ADD COLUMN "status" VARCHAR(20)' },
      ],
      maria: [
        {
          sql: 'ALTER TABLE `users` RENAME COLUMN `status` TO `legacy_status`',
        },
        { sql: 'ALTER TABLE `users` ADD COLUMN `status` VARCHAR(20)' },
      ],
    },
  },
  {
    name:
      'ALTER_TABLE: alterColumns modifies type + nullability (SQLite refuses)',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 'users',
      alterColumns: {
        age: { type: 'BIGINT', nullable: false },
        note: { type: 'VARCHAR', length: 500, nullable: true },
      },
    } satisfies Query<'ALTER_TABLE'>,
    throws: ['sqlite'],
    expected: {
      postgres: [
        {
          sql:
            'ALTER TABLE "users" ALTER COLUMN "age" TYPE BIGINT USING "age"::BIGINT',
        },
        { sql: 'ALTER TABLE "users" ALTER COLUMN "age" SET NOT NULL' },
        {
          sql:
            'ALTER TABLE "users" ALTER COLUMN "note" TYPE VARCHAR(500) USING "note"::VARCHAR(500)',
        },
        { sql: 'ALTER TABLE "users" ALTER COLUMN "note" DROP NOT NULL' },
      ],
      maria: [
        { sql: 'ALTER TABLE `users` MODIFY COLUMN `age` BIGINT NOT NULL' },
        { sql: 'ALTER TABLE `users` MODIFY COLUMN `note` VARCHAR(500)' },
      ],
    },
  },
  {
    name: 'ALTER_TABLE: add + drop foreign keys (SQLite refuses)',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 'posts',
      addForeignKeys: {
        fk_author: {
          columns: ['authorId'],
          references: { table: 'users', columns: ['id'] },
          onDelete: 'CASCADE',
        },
      },
      dropForeignKeys: ['fk_legacy'],
    } satisfies Query<'ALTER_TABLE'>,
    throws: ['sqlite'],
    expected: {
      // Drops FIRST: replacing an FK under the same name must not
      // collide with the constraint it supersedes.
      postgres: [
        { sql: 'ALTER TABLE "posts" DROP CONSTRAINT "fk_legacy"' },
        {
          sql:
            'ALTER TABLE "posts" ADD CONSTRAINT "fk_author" FOREIGN KEY ("authorId") REFERENCES "users" ("id") ON DELETE CASCADE',
        },
      ],
      maria: [
        { sql: 'ALTER TABLE `posts` DROP FOREIGN KEY `fk_legacy`' },
        {
          sql:
            'ALTER TABLE `posts` ADD CONSTRAINT `fk_author` FOREIGN KEY (`authorId`) REFERENCES `users` (`id`) ON DELETE CASCADE',
        },
      ],
    },
  },
  {
    name: 'DROP_TABLE with ifExists',
    method: 'dropTable',
    query: {
      type: 'DROP_TABLE',
      table: 'users',
      ifExists: true,
    } satisfies Query<'DROP_TABLE'>,
    expected: {
      sqlite: { sql: 'DROP TABLE IF EXISTS "users"' },
      postgres: { sql: 'DROP TABLE IF EXISTS "users"' },
      maria: { sql: 'DROP TABLE IF EXISTS `users`' },
    },
  },
  {
    name: 'CREATE_INDEX unique',
    method: 'createIndex',
    query: {
      type: 'CREATE_INDEX',
      index: 'idx_email',
      table: 'users',
      columns: ['@email'],
      unique: true,
      ifNotExists: true,
    } satisfies Query<'CREATE_INDEX'>,
    expected: {
      sqlite: {
        sql:
          'CREATE UNIQUE INDEX IF NOT EXISTS "idx_email" ON "users" ("email")',
      },
      postgres: {
        sql:
          'CREATE UNIQUE INDEX IF NOT EXISTS "idx_email" ON "users" ("email")',
      },
      maria: {
        sql:
          'CREATE UNIQUE INDEX IF NOT EXISTS `idx_email` ON `users` (`email`)',
      },
    },
  },
  {
    // A SQL unique index already lets in any number of NULL rows.
    name: 'CREATE_INDEX unique with nullable columns is a plain unique index',
    method: 'createIndex',
    query: {
      type: 'CREATE_INDEX',
      index: 'idx_email',
      table: 'users',
      columns: ['@email'],
      unique: true,
      nullable: ['@email'],
    } satisfies Query<'CREATE_INDEX'>,
    expected: {
      sqlite: { sql: 'CREATE UNIQUE INDEX "idx_email" ON "users" ("email")' },
      postgres: { sql: 'CREATE UNIQUE INDEX "idx_email" ON "users" ("email")' },
      maria: { sql: 'CREATE UNIQUE INDEX `idx_email` ON `users` (`email`)' },
    },
  },
  {
    name: 'TRUNCATE',
    method: 'truncate',
    query: {
      type: 'TRUNCATE',
      table: 'users',
    } satisfies Query<'TRUNCATE'>,
    expected: {
      postgres: { sql: 'TRUNCATE TABLE "users"' },
      maria: { sql: 'TRUNCATE TABLE `users`' },
      // SQLite has no native TRUNCATE — we emit `DELETE FROM` so the
      // OQL surface is uniform across dialects.
      sqlite: { sql: 'DELETE FROM "users"' },
    },
  },
  {
    name: 'CREATE_SCHEMA — a no-op on sqlite, which has no schema object',
    method: 'createSchema',
    query: {
      type: 'CREATE_SCHEMA',
      schema: 'analytics',
    } satisfies Query<'CREATE_SCHEMA'>,
    // SQLite folds `schema` into every identifier as a prefix instead —
    // there's no separate container to create.
    expected: {
      sqlite: { sql: 'SELECT 1' },
      postgres: { sql: 'CREATE SCHEMA IF NOT EXISTS "analytics"' },
      maria: { sql: 'CREATE DATABASE IF NOT EXISTS `analytics`' },
    },
  },
  {
    name: 'DROP_SCHEMA — a no-op on sqlite, which has no schema object',
    method: 'dropSchema',
    query: {
      type: 'DROP_SCHEMA',
      schema: 'analytics',
    } satisfies Query<'DROP_SCHEMA'>,
    expected: {
      sqlite: { sql: 'SELECT 1' },
      postgres: { sql: 'DROP SCHEMA IF EXISTS "analytics"' },
      maria: { sql: 'DROP DATABASE IF EXISTS `analytics`' },
    },
  },
  {
    // Nothing is dropped by prefix: `analytics_` also starts the names
    // of a schema `analytics_eu`.
    name: 'DROP_SCHEMA cascade — still a no-op on sqlite',
    method: 'dropSchema',
    query: {
      type: 'DROP_SCHEMA',
      schema: 'analytics',
      cascade: true,
    } satisfies Query<'DROP_SCHEMA'>,
    expected: {
      sqlite: { sql: 'SELECT 1' },
      postgres: { sql: 'DROP SCHEMA IF EXISTS "analytics" CASCADE' },
      maria: { sql: 'DROP DATABASE IF EXISTS `analytics`' },
    },
  },

  // ---------------------------------------------------------------------------
  // Round-3 review regressions
  // ---------------------------------------------------------------------------
  {
    // Finding 1: ORDER BY on an aggregate alias in a JOINED select must emit
    // the aggregate BODY, not `__base__."total"` — a column that does not
    // exist on the base table (an execution-time error on every dialect).
    // Mirrors the substitution __buildGroupBy already makes.
    name: 'SELECT ORDER BY aggregate alias with joins emits the aggregate body',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'amount'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      aggregates: { total: { $$_aggregate: 'SUM', column: '@o.@amount' } },
      projection: { '@id': true, '@total': true },
      orderBy: { '@total': 'DESC' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "id", SUM("o"."amount") AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id" ORDER BY SUM("o"."amount") DESC',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id", SUM("o"."amount") AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id" ORDER BY SUM("o"."amount") DESC',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id`, SUM(`o`.`amount`) AS `total` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` GROUP BY __base__.`id` ORDER BY SUM(`o`.`amount`) DESC',
        params: {},
      },
    },
  },
  {
    // Finding 1: a declared EXPRESSION alias in ORDER BY under joins likewise
    // orders by its body, matching the GROUP BY substitution.
    name:
      'SELECT ORDER BY expression + aggregate aliases with joins emit bodies',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      expressions: { upperName: { $$_expression: 'UPPER', args: '@name' } },
      aggregates: { total: { $$_aggregate: 'COUNT' } },
      projection: { '@id': true, '@upperName': true, '@total': true },
      orderBy: { '@upperName': 'ASC', '@total': 'DESC' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "id", UPPER(__base__."name") AS "upperName", COUNT(1) AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id", UPPER(__base__."name") ORDER BY UPPER(__base__."name") ASC, COUNT(1) DESC',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id", UPPER(__base__."name") AS "upperName", CAST(COUNT(1) AS DOUBLE PRECISION) AS "total" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id", UPPER(__base__."name") ORDER BY UPPER(__base__."name") ASC, COUNT(1) DESC',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id`, UPPER(__base__.`name`) AS `upperName`, CAST(COUNT(1) AS DOUBLE) AS `total` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` GROUP BY __base__.`id`, UPPER(__base__.`name`) ORDER BY UPPER(__base__.`name`) ASC, COUNT(1) DESC',
        params: {},
      },
    },
  },
  {
    name: 'SELECT ORDER BY an unprojected joined column',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'name'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'amount', 'status'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      projection: { '@id': true },
      orderBy: { '@o.@amount': 'DESC', '@name': 'ASC' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."id" AS "id" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ORDER BY "o"."amount" DESC, __base__."name" ASC',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" ORDER BY "o"."amount" DESC, __base__."name" ASC',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` ORDER BY `o`.`amount` DESC, __base__.`name` ASC',
        params: {},
      },
    },
  },
  {
    // Grouped by the projected join alias: `status` is projected, so it is
    // in the GROUP BY and orders as itself; `amount` is not, so it orders
    // by the group's MIN.
    name:
      'SELECT ORDER BY an unprojected joined column, alias projected → MIN for ASC',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'amount', 'status'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      projection: { '@id': true, '@o.@status': 'status', '@o': 'orders' },
      orderBy: { '@o.@status': 'ASC', '@o.@amount': 'ASC' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          `SELECT __base__."id" AS "id", "o"."status" AS "status", json_group_array(json_object(:p_0:, CASE typeof("o"."userId") WHEN 'real' THEN json(printf('%!.17g', "o"."userId")) WHEN 'blob' THEN '\\x' || hex("o"."userId") ELSE "o"."userId" END, :p_1:, CASE typeof("o"."amount") WHEN 'real' THEN json(printf('%!.17g', "o"."amount")) WHEN 'blob' THEN '\\x' || hex("o"."amount") ELSE "o"."amount" END, :p_2:, CASE typeof("o"."status") WHEN 'real' THEN json(printf('%!.17g', "o"."status")) WHEN 'blob' THEN '\\x' || hex("o"."status") ELSE "o"."status" END)) AS "orders" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id", "o"."status" ORDER BY "o"."status" ASC, MIN("o"."amount") ASC`,
      },
      postgres: {
        sql:
          'SELECT __base__."id" AS "id", "o"."status" AS "status", jsonb_agg(jsonb_build_object(:p_0:::text, "o"."userId", :p_1:::text, "o"."amount", :p_2:::text, "o"."status")) AS "orders" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."id", "o"."status" ORDER BY "o"."status" ASC, MIN("o"."amount") ASC',
      },
      maria: {
        sql:
          'SELECT __base__.`id` AS `id`, `o`.`status` AS `status`, JSON_ARRAYAGG(JSON_OBJECT(:p_0:, `o`.`userId`, :p_1:, `o`.`amount`, :p_2:, `o`.`status`)) AS `orders` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` GROUP BY __base__.`id`, `o`.`status` ORDER BY `o`.`status` ASC, MIN(`o`.`amount`) ASC',
      },
    },
  },
  {
    name:
      'SELECT ORDER BY an unprojected joined column with aggregates → MAX for DESC',
    method: 'select',
    query: {
      type: 'SELECT',
      table: 'users',
      columns: ['id', 'team'],
      joins: {
        o: {
          table: 'orders',
          columns: ['userId', 'amount', 'status'],
          type: 'LEFT',
          on: { '@o.@userId': '@id' },
        },
      },
      aggregates: { n: { $$_aggregate: 'COUNT' } },
      projection: { '@team': true, '@n': true },
      orderBy: { '@team': 'ASC', '@o.@amount': 'DESC' },
    } satisfies Query<'SELECT'>,
    expected: {
      sqlite: {
        sql:
          'SELECT __base__."team" AS "team", COUNT(1) AS "n" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."team" ORDER BY __base__."team" ASC, MAX("o"."amount") DESC',
        params: {},
      },
      postgres: {
        sql:
          'SELECT __base__."team" AS "team", CAST(COUNT(1) AS DOUBLE PRECISION) AS "n" FROM "users" AS __base__ LEFT JOIN "orders" AS "o" ON "o"."userId" = __base__."id" GROUP BY __base__."team" ORDER BY __base__."team" ASC, MAX("o"."amount") DESC',
        params: {},
      },
      maria: {
        sql:
          'SELECT __base__.`team` AS `team`, CAST(COUNT(1) AS DOUBLE) AS `n` FROM `users` AS __base__ LEFT JOIN `orders` AS `o` ON `o`.`userId` = __base__.`id` GROUP BY __base__.`team` ORDER BY __base__.`team` ASC, MAX(`o`.`amount`) DESC',
        params: {},
      },
    },
  },
  {
    // Finding 4: `having` on COUNT is meaningless (no GROUP BY, no
    // user-referenceable aggregate alias) and was unusable (cryptic throw on
    // SQL, silent drop on Mongo). The validator now rejects it on every
    // dialect with one clear message.
    name: 'COUNT with having is rejected on all SQL dialects',
    method: 'count',
    query: {
      type: 'COUNT',
      table: 'users',
      columns: ['id', 'age'],
      where: { '@age': { $gt: 18 } },
      having: { '@age': { $gt: 1 } },
      // deno-lint-ignore no-explicit-any
    } as any,
    throws: ['sqlite', 'postgres', 'maria'],
  },
  {
    // Finding 5: MariaDB must qualify the RENAME target with the source
    // schema — an unqualified target resolves against the session default
    // database and would relocate the object. SQLite has no rename-only
    // ALTER_VIEW (refuses); Postgres keeps the object in-schema by grammar.
    name: 'ALTER_VIEW rename with schema qualifies the MariaDB target',
    method: 'alterView',
    query: {
      type: 'ALTER_VIEW',
      view: 'v1',
      schema: 's1',
      renameTo: 'v2',
    } satisfies Query<'ALTER_VIEW'>,
    throws: ['sqlite'],
    expected: {
      postgres: [{ sql: 'ALTER VIEW "s1"."v1" RENAME TO "v2"' }],
      maria: [{ sql: 'RENAME TABLE `s1`.`v1` TO `s1`.`v2`' }],
    },
  },
  {
    // Finding 5: same for ALTER TABLE ... RENAME under a schema on MariaDB.
    name: 'ALTER_TABLE rename with schema qualifies the MariaDB target',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 't1',
      schema: 's1',
      renameTo: 't2',
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      // SQLite has no schema to keep the object "in" — the rename stays
      // under the same prefix on both sides instead.
      sqlite: [{ sql: 'ALTER TABLE "s1_t1" RENAME TO "s1_t2"' }],
      postgres: [{ sql: 'ALTER TABLE "s1"."t1" RENAME TO "t2"' }],
      maria: [{ sql: 'ALTER TABLE `s1`.`t1` RENAME TO `s1`.`t2`' }],
    },
  },
  {
    name: 'ALTER_TABLE moveToSchema moves the table without a copy',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 't1',
      schema: 's1',
      moveToSchema: 's2',
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      sqlite: [{ sql: 'ALTER TABLE "s1_t1" RENAME TO "s2_t1"' }],
      postgres: [{ sql: 'ALTER TABLE "s1"."t1" SET SCHEMA "s2"' }],
      maria: [{ sql: 'ALTER TABLE `s1`.`t1` RENAME TO `s2`.`t1`' }],
    },
  },
  {
    name: 'ALTER_TABLE moveToSchema from no schema',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 't1',
      moveToSchema: 's2',
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      sqlite: [{ sql: 'ALTER TABLE "t1" RENAME TO "s2_t1"' }],
      postgres: [{ sql: 'ALTER TABLE "t1" SET SCHEMA "s2"' }],
      maria: [{ sql: 'ALTER TABLE `t1` RENAME TO `s2`.`t1`' }],
    },
  },
  {
    // The move comes after every other change, and on Postgres the
    // rename that follows it addresses the table in its new schema.
    name: 'ALTER_TABLE moveToSchema with renameTo and a column change',
    method: 'alterTable',
    query: {
      type: 'ALTER_TABLE',
      table: 't1',
      schema: 's1',
      dropColumns: ['legacy'],
      renameTo: 't2',
      moveToSchema: 's2',
    } satisfies Query<'ALTER_TABLE'>,
    expected: {
      sqlite: [
        { sql: 'ALTER TABLE "s1_t1" DROP COLUMN "legacy"' },
        { sql: 'ALTER TABLE "s1_t1" RENAME TO "s2_t2"' },
      ],
      postgres: [
        { sql: 'ALTER TABLE "s1"."t1" DROP COLUMN "legacy"' },
        { sql: 'ALTER TABLE "s1"."t1" SET SCHEMA "s2"' },
        { sql: 'ALTER TABLE "s2"."t1" RENAME TO "t2"' },
      ],
      maria: [
        { sql: 'ALTER TABLE `s1`.`t1` DROP COLUMN `legacy`' },
        { sql: 'ALTER TABLE `s1`.`t1` RENAME TO `s2`.`t2`' },
      ],
    },
  },
  {
    // Finding 6: MariaDB FULLTEXT is an index KIND (`CREATE FULLTEXT INDEX`),
    // never a `USING FULLTEXT` clause (a syntax error). SQLite/Postgres have
    // no FULLTEXT method and drop it.
    name: 'CREATE_INDEX FULLTEXT emits CREATE FULLTEXT INDEX on MariaDB',
    method: 'createIndex',
    query: {
      type: 'CREATE_INDEX',
      index: 'idx_body',
      table: 'docs',
      columns: ['@body'],
      method: 'FULLTEXT',
    } satisfies Query<'CREATE_INDEX'>,
    expected: {
      sqlite: { sql: 'CREATE INDEX "idx_body" ON "docs" ("body")' },
      postgres: { sql: 'CREATE INDEX "idx_body" ON "docs" ("body")' },
      maria: { sql: 'CREATE FULLTEXT INDEX `idx_body` ON `docs` (`body`)' },
    },
  },
  {
    // Finding 6 regression: BTREE/HASH still render as a `USING <method>`
    // clause on the dialects that recognise it.
    name: 'CREATE_INDEX BTREE still emits USING BTREE',
    method: 'createIndex',
    query: {
      type: 'CREATE_INDEX',
      index: 'idx_body',
      table: 'docs',
      columns: ['@body'],
      method: 'BTREE',
    } satisfies Query<'CREATE_INDEX'>,
    expected: {
      sqlite: { sql: 'CREATE INDEX "idx_body" ON "docs" ("body")' },
      postgres: {
        sql: 'CREATE INDEX "idx_body" ON "docs" USING BTREE ("body")',
      },
      maria: { sql: 'CREATE INDEX `idx_body` ON `docs` (`body`) USING BTREE' },
    },
  },
  {
    // Finding 8: SQLite's CREATE VIEW grammar has no OR REPLACE — refuse it
    // loudly instead of emitting invalid SQL. Postgres/MariaDB support it.
    name: 'CREATE_VIEW orReplace: SQLite refuses, Postgres/MariaDB emit it',
    method: 'createView',
    query: {
      type: 'CREATE_VIEW',
      view: 'v1',
      orReplace: true,
      query: {
        type: 'SELECT',
        table: 't',
        columns: ['id'],
        projection: { '@id': true },
      },
    } satisfies Query<'CREATE_VIEW'>,
    throws: ['sqlite'],
    expected: {
      postgres: {
        sql: 'CREATE OR REPLACE VIEW "v1" AS SELECT "id" AS "id" FROM "t"',
      },
      maria: {
        sql: 'CREATE OR REPLACE VIEW `v1` AS SELECT `id` AS `id` FROM `t`',
      },
    },
  },
];

// =============================================================================
// Runner
// =============================================================================

function normalize(
  out: TranslatedQuery | TranslatedQuery[],
): TranslatedQuery[] {
  return Array.isArray(out) ? out : [out];
}

function expectedAsArray(
  e: Expected | Expected[] | undefined,
): Expected[] | undefined {
  if (e === undefined) return undefined;
  return Array.isArray(e) ? e : [e];
}

describe('oql.translator.golden', () => {
  for (const c of CASES) {
    describe(c.name, () => {
      for (const dialect of ['sqlite', 'postgres', 'maria'] as const) {
        const shouldThrow = c.throws?.includes(dialect);
        const expected = expectedAsArray(c.expected?.[dialect]);

        it(dialect, () => {
          const t = translators[dialect];
          // deno-lint-ignore no-explicit-any
          const fn = (t as any)[c.method].bind(t);

          if (shouldThrow) {
            asserts.assertThrows(() => fn(c.query));
            return;
          }
          if (!expected) {
            // No expectation declared and not in throws — skip the dialect.
            return;
          }

          const result = normalize(fn(c.query));
          asserts.assertEquals(
            result.length,
            expected.length,
            'statement count mismatch',
          );
          for (let i = 0; i < expected.length; i++) {
            asserts.assertEquals(result[i]!.sql, expected[i]!.sql);
            if (expected[i]!.params !== undefined) {
              asserts.assertEquals(result[i]!.params, expected[i]!.params);
            }
          }
        });
      }
    });
  }
});

/**
 * A bound parameter whose only occurrence is inside a SQL comment is
 * registered but unreachable: an engine that strips comments before
 * substitution, or that validates that every bound parameter is used, sees
 * a parameter that goes nowhere — and `createView` persists the comment
 * into the stored view body. SQLite's `LPAD`/`RPAD` used to do exactly
 * that with the fill argument.
 *
 * This sweeps every golden case rather than the pad emitters alone, so the
 * same mistake cannot reappear in another emitter unnoticed.
 */
describe('oql.translator.golden: no parameter is referenced only in a comment', () => {
  /** Blank out block and line comments, keeping offsets irrelevant. */
  const stripComments = (sql: string): string =>
    sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');

  for (const c of CASES) {
    for (const dialect of ['sqlite', 'postgres', 'maria'] as const) {
      if (c.throws?.includes(dialect)) continue;

      it(`${c.name} (${dialect})`, () => {
        const t = translators[dialect];
        // deno-lint-ignore no-explicit-any
        const fn = (t as any)[c.method].bind(t);
        let out;
        try {
          out = normalize(fn(c.query));
        } catch {
          // Dialects that legitimately reject a case are covered by the
          // main golden suite; nothing to check here.
          return;
        }
        for (const stmt of out) {
          const bare = stripComments(stmt.sql);
          for (const name of Object.keys(stmt.params ?? {})) {
            asserts.assertStringIncludes(
              bare,
              `:${name}:`,
              `param '${name}' is registered but does not appear in ${dialect} SQL outside a comment: ${stmt.sql}`,
            );
          }
        }
      });
    }
  }
});
