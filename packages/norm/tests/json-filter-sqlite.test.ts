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
