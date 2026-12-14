/**
 * Filters through a relation that runs as an EXISTS subquery, on a REAL
 * engine (SQLite, offline): asking for rows with no related row,
 * comparing a related column with a column of the row itself, and a
 * list of JSON values beside another condition on the relation.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  Norm,
  type NormDb,
  NormQueryError,
  Schema,
  use,
} from '../mod.ts';

const Orders = Entity('rf_orders', {
  id: Column.integer(),
  name: Column.varchar(20),
}, { pk: ['id'] });
// `Named` joins on a column that is no key of Orders, so it can match
// several orders: a filter through it runs as EXISTS, like a to-many.
// No engine takes that as a constraint, so the tables are created bare.
const Items = Entity('rf_items', {
  id: Column.integer(),
  orderId: Column.integer().nullable(),
  label: Column.varchar(20).nullable(),
  meta: Column.json().nullable(),
}, {
  pk: ['id'],
  fk: {
    Order: { model: 'Orders', on: { orderId: 'id' }, reverseAs: 'Items' },
    Named: { model: 'Orders', on: { label: 'name' }, reverseAs: 'Labelled' },
  },
});

function registry() {
  return use(Schema('RelationFilter', { Orders, Items }));
}

describe('norm filters through an EXISTS relation (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let queries = 0;
  const orders = () => db.repo('Orders');
  const ids = (rows: ReadonlyArray<{ id: number }>) =>
    rows.map((row) => row.id).sort();

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-relation-filter-db-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('RelationFilter', { Orders, Items }));
    await norm.connect();
    await db.raw(
      'CREATE TABLE rf_orders (id INTEGER PRIMARY KEY, name VARCHAR(20))',
    );
    await db.raw(
      'CREATE TABLE rf_items (id INTEGER PRIMARY KEY, "orderId" INTEGER, label VARCHAR(20), meta TEXT)',
    );
    await orders().insert([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
      { id: 3, name: 'c' },
      { id: 4, name: 'd' },
    ]);
    await db.repo('Items').insert([
      { id: 1, orderId: 1, label: 'a', meta: { a: 1 } },
      { id: 2, orderId: 1, label: 'x', meta: { a: 2 } },
      { id: 3, orderId: 2, label: 'a' },
      { id: 4, orderId: 2, label: null },
      { id: 5, orderId: 3, label: '@name' },
    ]);
    norm.on('query', () => void queries++);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
  });

  it('$null: true on the related primary key returns the rows with no related row', async () => {
    const none = { '@Items.@id': { $null: true } } as const;
    const found = await orders().find(none, { total: true });
    asserts.assertEquals(ids(found.data), [4]);
    asserts.assertEquals(found.total, 1);
    asserts.assertEquals((await orders().count(none)).count, 1);
  });

  it('a bare null on the related primary key returns the rows with no related row', async () => {
    // Typed filters take no bare null; an untyped caller can pass one.
    const none = { '@Items.@id': null } as never;
    asserts.assertEquals(ids((await orders().find(none)).data), [4]);
    asserts.assertEquals((await orders().count(none)).count, 1);
  });

  it('$null: false on the related primary key returns the rows with one or more', async () => {
    const found = await orders().find({ '@Items.@id': { $null: false } });
    asserts.assertEquals(ids(found.data), [1, 2, 3]);
  });

  it('$null on another related column stays a condition on the related rows', async () => {
    const found = await orders().find({ '@Items.@label': { $null: true } });
    asserts.assertEquals(ids(found.data), [2]);
  });

  it('no related row combines with other conditions as a joined relation would', async () => {
    const both = await orders().find({
      '@Items.@id': { $null: true },
      '@Items.@label': 'a',
    });
    asserts.assertEquals(both.data, []);
    const either = await orders().find({
      $or: [{ '@Items.@id': { $null: true } }, { '@Items.@label': 'x' }],
    });
    asserts.assertEquals(ids(either.data), [1, 4]);
  });

  it('$null: true through a to-one relation that can match several rows', async () => {
    const found = await db.repo('Items').find({
      '@Named.@id': { $null: true },
    });
    asserts.assertEquals(ids(found.data), [2, 4, 5]);
  });

  it('a value naming a column of the row compares with that column', async () => {
    for (
      const filter of [
        { '@Items.@label': '@name' },
        { '@Items.@label': { $eq: '@name' } },
        { '@Items.@label': '@name', '@Items.@id': 1 },
      ] as const
    ) {
      asserts.assertEquals(ids((await orders().find(filter)).data), [1]);
    }
    asserts.assertEquals(
      (await orders().find({ '@Items.@label': '@name', '@Items.@id': 2 })).data,
      [],
    );
    asserts.assertEquals(
      (await orders().count({ '@Items.@label': '@name' })).count,
      1,
    );
  });

  it('a LITERAL value stays text', async () => {
    const found = await orders().find({
      '@Items.@label': { $eq: { $$_expression: 'LITERAL', args: '@name' } },
    });
    asserts.assertEquals(ids(found.data), [3]);
  });

  it('a list of JSON values and another condition on the relation meet one related row', async () => {
    for (
      const [filter, expected] of [
        [{ '@Items.@id': 2, '@Items.@meta': { $in: [{ a: 1 }] } }, []],
        [{ '@Items.@id': 2, '@Items.@meta': { $in: [{ a: 2 }, { a: 9 }] } }, [
          1,
        ]],
        [{ '@Items.@id': 2, '@Items.@meta': [{ a: 1 }] }, []],
        [{ '@Items.@id': 2, '@Items.@meta': { $nin: [{ a: 2 }] } }, []],
        [{ '@Items.@id': 2, '@Items.@meta': { $nin: [{ a: 1 }] } }, [1]],
      ] as Array<[Record<string, unknown>, number[]]>
    ) {
      const found = await orders().find(filter as never);
      asserts.assertEquals(ids(found.data), expected, JSON.stringify(filter));
    }
  });

  it('a pattern operand that names no relation column is text, as when the relation joins', async () => {
    const joined = {
      project: { '@id': true, '@Items': { '@id': true } },
    } as const;
    const cases: Array<[Record<string, unknown>, number[]]> = [
      [{ '@Items.@label': { $nlike: '@Items.@nope' } }, [1, 2, 3]],
      [{ '@Items.@label': { $contains: '@Foo.@bar', $ne: 'x' } }, []],
    ];
    for (const [filter, expected] of cases) {
      asserts.assertEquals(ids((await orders().find(filter)).data), expected);
      asserts.assertEquals(
        ids((await orders().find(filter, joined)).data),
        expected,
      );
    }
  });

  it('refuses a comparison EXISTS cannot express, before any query is sent', async () => {
    for (
      const filter of [
        { '@Items.@label': { $ne: '@name' } },
        { '@Items.@label': { $in: ['@name', 'x'] } },
        { '@Items.@orderId': '@name' },
      ]
    ) {
      const before = queries;
      const err = await asserts.assertRejects(
        () => orders().find(filter as never),
        NormQueryError,
      );
      asserts.assertEquals(err.context.code, 'INVALID_PROJECTION');
      asserts.assertEquals(queries, before);
    }
  });
});

// A keyed digest as the related primary key, in the `legacyHashes`
// window, where a condition on it also matches the unkeyed form.
const Keys = Entity('rf_keys', {
  token: Column.hash('SHA-256', { keyed: true }),
  orderId: Column.integer().nullable(),
}, {
  pk: ['token'],
  fk: { Order: { model: 'Orders', on: { orderId: 'id' }, reverseAs: 'Keys' } },
});

function keysRegistry() {
  return use(Schema('RelationKeys', { Orders, Keys }));
}

describe('norm filters through an EXISTS relation keyed by a digest (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof keysRegistry>>;
  let norm: Norm;
  let dbDir = '';
  const ids = (rows: ReadonlyArray<{ id: number }>) =>
    rows.map((row) => row.id).sort();

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-relation-keys-db-' });
    norm = new Norm({
      database: { dialect: 'sqlite', path: dbDir },
      secret: 'relation-keys-secret-0123456789abcdef',
      hashPepper: 'relation-keys-pepper-0123456789abcdef',
      legacyHashes: true,
    });
    db = norm.use(Schema('RelationKeys', { Orders, Keys }));
    await norm.connect();
    await db.raw(
      'CREATE TABLE rf_orders (id INTEGER PRIMARY KEY, name VARCHAR(20))',
    );
    await db.raw(
      'CREATE TABLE rf_keys (token TEXT PRIMARY KEY, "orderId" INTEGER)',
    );
    await db.repo('Orders').insert([
      { id: 1, name: 'a' },
      { id: 2, name: 'b' },
    ]);
    await db.repo('Keys').insert({ token: 'secret-1', orderId: 1 });
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
  });

  it('$null on the related key asks whether a related row exists', async () => {
    const orders = db.repo('Orders');
    for (
      const [filter, want] of [
        [{ '@Keys.@token': { $null: true } }, [2]],
        [{ '@Keys.@token': { $null: false } }, [1]],
        [{ '@Keys.@token': 'secret-1' }, [1]],
      ] as const
    ) {
      asserts.assertEquals(ids((await orders.find(filter)).data), [...want]);
    }
  });
});
