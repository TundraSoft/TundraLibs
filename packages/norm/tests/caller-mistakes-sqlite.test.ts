/**
 * Caller mistakes on a REAL engine (SQLite, offline): each is a
 * `NormQueryError` with a code, raised before a query is sent.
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
import { Migrator } from '../migrations/mod.ts';

const Orders = Entity('cm_orders', {
  id: Column.integer(),
  name: Column.varchar(20),
  settings: Column.json<{ plan: string }>().nullable(),
}, { pk: ['id'] });
const Items = Entity('cm_items', {
  id: Column.integer(),
  orderId: Column.integer(),
  label: Column.varchar(20),
  touched: Column.timestamptz().nullable()
    .defaultOnUpdate({ $$_expression: 'NOW' }),
}, {
  pk: ['id'],
  fk: { Order: { model: 'Orders', on: { orderId: 'id' }, reverseAs: 'Items' } },
});

function registry() {
  return use(Schema('CallerMistakes', { Orders, Items }));
}

describe('norm caller mistakes (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  let queries = 0;
  const orders = () => db.repo('Orders');

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-caller-mistakes-db-' });
    migDir = await makeTempDir({ prefix: 'norm-caller-mistakes-mig-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('CallerMistakes', { Orders, Items }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await orders().insert({ id: 1, name: 'a' });
    await db.repo('Items').insert({ id: 1, orderId: 1, label: 'x' });
    norm.on('query', () => void queries++);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  const empty = { '@id': { $in: [] } };
  const through = { '@Items.@label': 'x' } as never;
  for (
    const [what, code, run] of [
      ['insert() of no rows', 'EMPTY_PAYLOAD', () => orders().insert([])],
      [
        'upsert() of no rows',
        'EMPTY_PAYLOAD',
        () => orders().upsert([], { conflictKeys: ['id'] }),
      ],
      [
        'update() with no column to set',
        'EMPTY_PAYLOAD',
        () => orders().update({}, { '@id': 1 }),
      ],
      [
        'updateByPK() with no column to set',
        'EMPTY_PAYLOAD',
        () => orders().updateByPK({}, { id: 1 }),
      ],
      ['an empty $in list', 'INVALID_FILTER', () => orders().find(empty)],
      [
        'an empty $nin list',
        'INVALID_FILTER',
        () => orders().find({ '@id': { $nin: [] } }),
      ],
      [
        'an empty list as the value',
        'INVALID_FILTER',
        () => orders().find({ '@id': [] }),
      ],
      [
        'an empty list inside $or',
        'INVALID_FILTER',
        () => orders().count({ $or: [{ '@id': 1 }, empty] }),
      ],
      [
        'an empty list on update()',
        'INVALID_FILTER',
        () => orders().update({ name: 'b' }, empty),
      ],
      [
        'an empty list on delete()',
        'INVALID_FILTER',
        () => orders().delete(empty),
      ],
      [
        'a relation key on update()',
        'INVALID_FILTER',
        () => orders().update({ name: 'b' }, through),
      ],
      [
        'a relation key on delete()',
        'INVALID_FILTER',
        () => orders().delete({ $or: [{ '@id': 9 }, through] }),
      ],
      [
        'an unknown relation key on update()',
        'UNKNOWN_RELATION',
        () => orders().update({ name: 'b' }, { '@Nope.@label': 'x' } as never),
      ],
      [
        'an unknown relation key on delete()',
        'UNKNOWN_RELATION',
        () => orders().delete({ '@Nope.@label': 'x' } as never),
      ],
      [
        'a JSON path key on update()',
        'UNKNOWN_RELATION',
        () => orders().update({ name: 'b' }, { '@settings.@plan': 'x' }),
      ],
      [
        'a JSON path key on delete()',
        'UNKNOWN_RELATION',
        () =>
          orders().delete({ $or: [{ '@id': 9 }, { '@settings.@plan': 'x' }] }),
      ],
      [
        'a negative limit',
        'INVALID_PAGING',
        () => orders().find(undefined, { limit: -1 }),
      ],
      [
        'a fractional limit',
        'INVALID_PAGING',
        () => orders().find(undefined, { limit: 1.5 }),
      ],
      [
        'a negative offset',
        'INVALID_PAGING',
        () => orders().find(undefined, { offset: -1 }),
      ],
      [
        'a fractional offset on findOne()',
        'INVALID_PAGING',
        () => orders().findOne(undefined, { offset: 0.5 }),
      ],
      [
        'an offset given as text',
        'INVALID_PAGING',
        () => orders().find(undefined, { offset: '1' as never }),
      ],
    ] as Array<[string, string, () => Promise<unknown>]>
  ) {
    it(`refuses ${what} as ${code}, before any query is sent`, async () => {
      const before = queries;
      const err = await asserts.assertRejects(run, NormQueryError);
      asserts.assertEquals(err.context.code, code);
      asserts.assertEquals(queries, before);
    });
  }

  it('words an unknown relation key the same on find(), update() and delete()', async () => {
    for (const key of ['@Nope.@label', '@settings.@plan']) {
      const filter = { [key]: 'x' } as never;
      const messages = [];
      for (
        const run of [
          () => orders().find(filter),
          () => orders().update({ name: 'b' }, filter),
          () => orders().delete(filter),
        ]
      ) {
        const err = await asserts.assertRejects(run, NormQueryError);
        messages.push(err.message);
      }
      asserts.assertEquals(messages[1], messages[0]);
      asserts.assertEquals(messages[2], messages[0]);
    }
  });

  it('still runs an update() whose only column is a defaultOnUpdate', async () => {
    const res = await db.repo('Items').update({}, { '@id': 1 });
    asserts.assertEquals(res.count, 1);
    const row = (await db.repo('Items').getByPK({ id: 1 })).data!;
    asserts.assertInstanceOf(row.touched, Date);
  });

  it('still reads every row on limit 0', async () => {
    const res = await orders().find(undefined, { limit: 0, offset: 0 });
    asserts.assertEquals(res.count, 1);
  });

  it('still compares two columns of the entity itself on update() and delete()', async () => {
    const items = db.repo('Items');
    await items.insert({ id: 2, orderId: 1, label: 'y' });
    const updated = await items.update({ label: 'own' }, { '@id': '@orderId' });
    asserts.assertEquals(updated.count, 1);
    asserts.assertEquals((await items.getByPK({ id: 1 })).data!.label, 'own');
    const deleted = await items.delete({ '@id': { $ne: '@orderId' } });
    asserts.assertEquals(deleted.count, 1);
    asserts.assertEquals((await items.getByPK({ id: 2 })).data, null);
  });

  it('compares a value spelled like a relation column as text on update() and delete()', async () => {
    await orders().insert({ id: 3, name: '@Items.@label' });
    const updated = await orders().update({ name: 'was text' }, {
      '@name': '@Items.@label',
    });
    asserts.assertEquals(updated.count, 1);
    asserts.assertEquals(
      (await orders().getByPK({ id: 3 })).data!.name,
      'was text',
    );
    await orders().update({ name: '@Items.@label' }, { '@id': 3 });
    const deleted = await orders().delete({ '@name': '@Items.@label' });
    asserts.assertEquals(deleted.count, 1);
  });

  it('takes a LITERAL spelled like a relation column as text', async () => {
    const text = {
      $eq: { $$_expression: 'LITERAL' as const, args: '@Items.@label' },
    };
    await orders().insert({ id: 2, name: '@Items.@label' });
    const found = await orders().find({ '@name': text });
    asserts.assertEquals(found.data.map((row) => row.id), [2]);
    asserts.assertEquals((await orders().delete({ '@name': text })).count, 1);
  });

  it('matches a pattern spelled like a relation column that names none as text on find()', async () => {
    await orders().insert([
      { id: 4, name: '@Items.@nope' },
      { id: 5, name: '@Nope.@x' },
    ]);
    const ids = async (filter: unknown) =>
      (await orders().find(filter as never)).data.map((row) => row.id);
    asserts.assertEquals(await ids({ '@name': { $like: '@Items.@nope' } }), [
      4,
    ]);
    asserts.assertEquals(await ids({ '@name': { $startsWith: '@Nope.@x' } }), [
      5,
    ]);
    const error = await asserts.assertRejects(
      () => ids({ '@name': { $like: '@Items.@label' } }),
      NormQueryError,
      'not projected',
    );
    asserts.assertEquals(error.code, 'INVALID_PROJECTION');
    await orders().delete({ '@id': { $in: [4, 5] } });
  });
});
