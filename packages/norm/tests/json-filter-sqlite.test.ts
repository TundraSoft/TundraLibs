/**
 * Whole-value filters on a `Column.json()` column, on a REAL engine
 * (SQLite, offline). SQLite holds JSON as text, so a match is a match
 * of the stored text.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema, use } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Docs = Entity('jf_docs', {
  id: Column.integer(),
  meta: Column.json().nullable(),
}, { pk: ['id'] });

function registry() {
  return use(Schema('JsonFilter', { Docs }));
}

describe('norm JSON whole-value filter (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  const plan = { plan: 'pro', seats: 3 };
  const odd = { '@id': '@id', $ref: 'x' };

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-json-filter-db-' });
    migDir = await makeTempDir({ prefix: 'norm-json-filter-mig-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('JsonFilter', { Docs }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Docs').insert([
      { id: 1, meta: plan },
      { id: 2, meta: { plan: 'free' } },
      { id: 3, meta: { plan: 'pro', seats: 3, tags: ['a', { b: 1 }] } },
      { id: 4, meta: odd },
      { id: 5, meta: {} },
      { id: 6, meta: null },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  for (
    const [what, filter, expected] of [
      ['an object as the value', { '@meta': plan }, [1]],
      ['$eq', { '@meta': { $eq: plan } }, [1]],
      ['$ne, which leaves NULL out', { '@meta': { $ne: plan } }, [2, 3, 4, 5]],
      [
        'a nested value',
        { '@meta': { plan: 'pro', seats: 3, tags: ['a', { b: 1 }] } },
        [3],
      ],
      ['keys that look like a column and an operator', { '@meta': odd }, [4]],
      ['the empty object', { '@meta': {} }, [5]],
      ['$in', { '@meta': { $in: [plan, { plan: 'free' }] } }, [1, 2]],
      ['a list as the value', { '@meta': [plan, { plan: 'free' }] }, [1, 2]],
      ['$nin', { '@meta': { $nin: [plan, { plan: 'free' }] } }, [3, 4, 5]],
      [
        '$in beside a caller $and',
        { '@meta': { $in: [plan, odd] }, $and: [{ '@id': { $gt: 1 } }] },
        [4],
      ],
      ['$null, as before', { '@meta': { $null: true } }, [6]],
    ] as Array<[string, Record<string, unknown>, number[]]>
  ) {
    it(`find() matches ${what}`, async () => {
      const res = await db.repo('Docs').find(filter as never, {
        orderBy: { '@id': 'ASC' },
      });
      asserts.assertEquals(res.data.map((r) => r.id), expected);
    });
  }

  it('count(), update() and delete() take the same filter', async () => {
    const docs = db.repo('Docs');
    const free = { '@meta': { plan: 'free' } } as never;
    asserts.assertEquals((await docs.count(free)).count, 1);
    asserts.assertEquals(
      (await docs.update({ meta: { plan: 'trial' } }, free)).count,
      1,
    );
    const trial = { '@meta': { plan: 'trial' } } as never;
    asserts.assertEquals((await docs.delete(trial)).count, 1);
    asserts.assertEquals((await docs.getByPK({ id: 2 })).data, null);
  });
});

type Plan = { plan: string; seats?: number };
const Accounts = Entity('jf_accounts', {
  id: Column.integer(),
  settings: Column.json<Plan>().nullable(),
}, { pk: ['id'] });
const Users = Entity('jf_users', {
  id: Column.integer(),
  accountId: Column.integer(),
  prefs: Column.json<{ theme: string }>().nullable(),
}, {
  pk: ['id'],
  fk: { Account: { model: 'Accounts', on: { accountId: 'id' } } },
});

function shaped() {
  return use(Schema('JsonShaped', { Accounts, Users }));
}

describe('norm JSON whole-value filter on a column with a shape (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof shaped>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-json-shaped-db-' });
    migDir = await makeTempDir({ prefix: 'norm-json-shaped-mig-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('JsonShaped', { Accounts, Users }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Accounts').insert([
      { id: 1, settings: { plan: 'pro', seats: 3 } },
      { id: 2, settings: { plan: 'free' } },
      { id: 3, settings: null },
    ]);
    await db.repo('Users').insert([
      { id: 1, accountId: 1, prefs: { theme: 'dark' } },
      { id: 2, accountId: 2, prefs: null },
      { id: 3, accountId: 3, prefs: { theme: 'light' } },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  // No cast anywhere below: each filter is checked against the repo's
  // own filter type before it runs.
  it('find() takes every whole-value form the filter type accepts', async () => {
    const accounts = db.repo('Accounts');
    const ids = async (res: Promise<{ data: Array<{ id: number }> }>) =>
      (await res).data.map((r) => r.id).sort();
    const pro = { plan: 'pro', seats: 3 };
    const free = { plan: 'free' };
    asserts.assertEquals(await ids(accounts.find({ '@settings': pro })), [1]);
    asserts.assertEquals(
      await ids(accounts.find({ '@settings': { $eq: free } })),
      [2],
    );
    asserts.assertEquals(
      await ids(accounts.find({ '@settings': { $ne: free } })),
      [1],
    );
    asserts.assertEquals(
      await ids(accounts.find({ '@settings': { $in: [pro, free] } })),
      [1, 2],
    );
    asserts.assertEquals(
      await ids(accounts.find({ '@settings': { $nin: [free] } })),
      [1],
    );
    asserts.assertEquals(
      await ids(accounts.find({ '@settings': { $null: true } })),
      [3],
    );
  });

  it('find() takes the same forms through a relation', async () => {
    const ids = async (res: Promise<{ data: Array<{ id: number }> }>) =>
      (await res).data.map((r) => r.id).sort();
    asserts.assertEquals(
      await ids(
        db.repo('Users').find({ '@Account.@settings': { plan: 'free' } }),
      ),
      [2],
    );
    asserts.assertEquals(
      await ids(
        db.repo('Users').find({ '@Account.@settings': { $null: true } }),
      ),
      [3],
    );
    asserts.assertEquals(
      await ids(
        db.repo('Accounts').find({
          '@Users.@prefs': { $in: [{ theme: 'light' }] },
        }),
      ),
      [3],
    );
  });
});
