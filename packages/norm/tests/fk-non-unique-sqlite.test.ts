/**
 * A foreign key onto columns that are not unique is a relation with no
 * database constraint: rows insert, the relation joins both ways, and
 * its declared `onDelete` never runs.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Shelves = Entity('fnu_shelves', {
  id: Column.integer(),
  code: Column.varchar(10),
}, { pk: ['id'] });
const Books = Entity('fnu_books', {
  id: Column.integer(),
  shelfCode: Column.varchar(10),
}, {
  pk: ['id'],
  fk: {
    Shelf: {
      model: 'Shelves',
      on: { shelfCode: 'code' },
      onDelete: 'CASCADE',
    },
  },
  audit: { name: 'FnuBookAudit' },
});
const Library = Schema('FkNonUnique', { Shelves, Books });

describe('norm foreign key onto non-unique columns (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof Library)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-fk-non-unique-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'fk-non-unique-secret',
    });
    db = norm.use(Library);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
    await db.repo('Shelves').insert([
      { id: 1, code: 'A' },
      { id: 2, code: 'A' },
      { id: 3, code: 'B' },
    ]);
    // 'Z' names no shelf: nothing checks the reference.
    await db.repo('Books').insert([
      { id: 10, shelfCode: 'A' },
      { id: 11, shelfCode: 'B' },
      { id: 12, shelfCode: 'Z' },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('joins from the child, eagerly and in a filter', async () => {
    const onA = await db.repo('Books').find({ '@Shelf.@id': 2 });
    asserts.assertEquals(onA.data.map((b) => b.id), [10]);
    const withShelf = await db.repo('Books').find({ '@id': 11 }, {
      project: { '@id': true, '@Shelf': { '@id': true } },
    });
    asserts.assertEquals(withShelf.data, [{ id: 11, Shelf: { id: 3 } }]);
  });

  it('joins from the parent through the reverse relation', async () => {
    const shelves = await db.repo('Shelves').find({ '@Books.@id': 10 }, {
      orderBy: { '@id': 'ASC' },
    });
    asserts.assertEquals(shelves.data.map((s) => s.id), [1, 2]);
  });

  it('a declared onDelete does not run, and the audit replica records nothing', async () => {
    await db.repo('Shelves').delete({ '@code': 'B' });
    asserts.assertEquals(
      (await db.repo('Books').find({ '@id': 11 })).data.length,
      1,
    );
    const versions = await db.raw<{ n: number }>(
      'SELECT COUNT(*) AS n FROM fnu_book_audit WHERE id = 11',
    );
    asserts.assertEquals(Number(versions.data[0]!.n), 1);
  });

  it('truncate({ cascade: true }) on the parent leaves the child and its audit versions', async () => {
    await db.repo('Shelves').truncate({ cascade: true });
    asserts.assertEquals((await db.repo('Shelves').find()).data, []);
    asserts.assertEquals((await db.repo('Books').find()).data.length, 3);
    const open = await db.raw<{ n: number }>(
      `SELECT COUNT(*) AS n FROM fnu_book_audit WHERE "EffectiveTo" > '2090'`,
    );
    asserts.assertEquals(Number(open.data[0]!.n), 3);
  });
});
