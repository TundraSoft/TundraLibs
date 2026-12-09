/**
 * A renamed local projection on a REAL engine (SQLite, offline): the
 * value comes back as the column's type, under the new key.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema, use } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Flags = Entity('pr_flags', {
  id: Column.integer(),
  flag: Column.boolean(),
  big: Column.bigint(),
  meta: Column.json().nullable(),
  day: Column.date(),
  clock: Column.time(),
  at: Column.timestamptz(),
}, { pk: ['id'] });

function registry() {
  return use(Schema('ProjectionRename', { Flags }));
}

describe('norm renamed projections (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  const at = new Date('2026-03-04T05:06:07.000Z');

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-projection-rename-db-' });
    migDir = await makeTempDir({ prefix: 'norm-projection-rename-mig-' });
    norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    db = norm.use(Schema('ProjectionRename', { Flags }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Flags').insert({
      id: 1,
      flag: true,
      big: 5n,
      meta: { k: 1 },
      day: at,
      clock: '05:06:07',
      at,
    });
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('returns a renamed column as the type the unrenamed one has', async () => {
    const plain = (await db.repo('Flags').find({ '@id': 1 })).data[0]!;
    const renamed = (await db.repo('Flags').find({ '@id': 1 }, {
      project: {
        '@flag': 'on',
        '@big': 'b',
        '@meta': 'm',
        '@day': 'd',
        '@clock': 'c',
        '@at': 'made',
      },
    })).data[0]!;
    asserts.assertEquals(renamed, {
      on: true,
      b: 5n,
      m: { k: 1 },
      d: new Date('2026-03-04T00:00:00.000Z'),
      c: '05:06:07',
      made: at,
    });
    asserts.assertEquals(Object.values(renamed), [
      plain.flag,
      plain.big,
      plain.meta,
      plain.day,
      plain.clock,
      plain.at,
    ]);
  });

  it('reads a column renamed to another column name by its own type', async () => {
    const row = (await db.repo('Flags').find({ '@id': 1 }, {
      project: { '@id': 'flag', '@big': 'at' },
    })).data[0]!;
    asserts.assertEquals(row, { flag: 1, at: 5n });
  });
});
