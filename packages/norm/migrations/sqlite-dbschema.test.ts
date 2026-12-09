/**
 * SQLite + `dbSchema` end-to-end.
 *
 * SQLite has no native schema object. `dbSchema` is folded into each
 * table's physical name as a `<dbSchema>_<name>` prefix (never a
 * separate ATTACHed file), so a FK crossing a `dbSchema` boundary lives
 * in the same physical database as everything else and is physically
 * enforced — no skip, no warning, unlike the old ATTACH-per-schema
 * emulation this replaces.
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, readTextFile, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { diffSnapshots, dirSource, isRebuild, Migrator } from './mod.ts';
import { runtimeOf } from '../Norm.ts';

const SECRET = 'sqlite-dbschema-secret-abcdef0123456789';

describe('norm.migrations — SQLite dbSchema is a physical name prefix', () => {
  let norm: Norm;
  let dbDir = '';
  let migDir = '';

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-dbschema-db-' });
    migDir = await makeTempDir({ prefix: 'norm-dbschema-mig-' });
    norm = new Norm({
      database: { dialect: 'sqlite', path: dbDir },
      secret: SECRET,
    });
  });
  afterAll(async () => {
    await norm.disconnect().catch(() => {});
    await removeDir(dbDir, { recursive: true }).catch(() => {});
    await removeDir(migDir, { recursive: true }).catch(() => {});
  });

  it('prefixes physical table names, enforces the cross-schema FK, and serves traffic', async () => {
    const Account = Entity('Account', {
      Id: Column.integer(),
      Email: Column.varchar(255),
      JobId: Column.integer().nullable(),
    }, {
      pk: ['Id'],
      dbSchema: 'UserGroup',
      // Crosses a dbSchema boundary — physically enforced now that
      // both tables live in the same file under prefixed names.
      fk: { Job: { model: 'Job', on: { JobId: 'Id' } } },
    });
    const Job = Entity('Job', {
      Id: Column.integer(),
      Label: Column.varchar(120),
    }, { pk: ['Id'], dbSchema: 'Bots' });

    const db = norm.use(Schema('MM', { Account, Job }));
    const mig = new Migrator(db, { dir: migDir, renderSql: true });

    await mig.snapshot();
    const plan = await readTextFile(`${migDir}/0001.sqlite.sql`);
    // No schema object is ever provisioned — no ATTACH, no CREATE SCHEMA.
    asserts.assertEquals(plan.includes('ATTACH'), false);
    asserts.assertEquals(plan.includes('CREATE SCHEMA'), false);
    // Physical names are prefixed …
    asserts.assertMatch(plan, /CREATE TABLE IF NOT EXISTS "UserGroup_Account"/);
    asserts.assertMatch(plan, /CREATE TABLE IF NOT EXISTS "Bots_Job"/);
    // … and the cross-schema FK is a real, physical REFERENCES clause.
    asserts.assertMatch(plan, /REFERENCES "Bots_Job"/);

    // Apply end-to-end: no skip, no warning.
    const r = await mig.apply();
    asserts.assertEquals(r.applied, [1]);
    asserts.assertEquals(r.warnings.length, 0);

    // The entity-level API is unaffected by the physical rename — norm
    // resolves `dbSchema` to the prefixed table under the hood.
    const job = await db.repo('Job').insert({ Id: 7, Label: 'nightly' });
    asserts.assertEquals(job.data[0]!.Label, 'nightly');
    const acc = await db.repo('Account').insert({
      Id: 1,
      Email: 'a@b.c',
      JobId: 7,
    });
    asserts.assertEquals(acc.data[0]!.Email, 'a@b.c');

    // The FK is physically enforced: a JobId with no matching Job row
    // is rejected, not silently accepted.
    await asserts.assertRejects(() =>
      db.repo('Account').insert({ Id: 2, Email: 'x@y.z', JobId: 999 })
    );
  });

  it('a table moved to another dbSchema keeps its rows, index and referencing FK', async () => {
    const dir = await makeTempDir({ prefix: 'norm-dbschema-move-' });
    const db = await makeTempDir({ prefix: 'norm-dbschema-move-db-' });
    const norm = new Norm({
      database: { dialect: 'sqlite', path: db },
      secret: SECRET,
    });
    const shelf = (dbSchema: string) =>
      Entity('Shelf', { Id: Column.integer(), Tag: Column.varchar(9) }, {
        pk: ['Id'],
        dbSchema,
        index: { byTag: ['Tag'] },
      });
    const Book = Entity('Book', {
      Id: Column.integer(),
      ShelfId: Column.integer(),
    }, {
      pk: ['Id'],
      fk: { Shelf: { model: 'Shelf', on: { ShelfId: 'Id' } } },
    });
    const shelves = (dbSchema: string) =>
      Entity('Shelves', { Id: Column.integer() }, {
        type: 'VIEW',
        dbSchema,
        query: {
          type: 'SELECT',
          table: 'Book',
          columns: ['Id'],
          projection: { '@Id': true },
        },
      });
    const schema = (s: string) =>
      Schema('Lib', { Shelf: shelf(s), Book, Shelves: shelves(s) });
    try {
      const v1 = norm.use(schema('Old'));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Shelf').insert({ Id: 1, Tag: 'a' });
      await v1.repo('Book').insert({ Id: 1, ShelfId: 1 });

      const v2 = norm.use(schema('New'));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();

      // Where constraints alter in place: the new namespace is created,
      // the referencing FK steps aside for the rebuild, the view follows.
      const moved = diffSnapshots(
        await dirSource(dir).snapshot(1),
        await dirSource(dir).snapshot(2),
        { dialect: 'postgres' },
      );
      asserts.assertEquals(
        moved.actions.map((a) => isRebuild(a) ? a.kind : a.type),
        [
          'ALTER_TABLE',
          'DROP_VIEW',
          'CREATE_SCHEMA',
          'REBUILD_TABLE',
          'ALTER_TABLE',
          'CREATE_VIEW',
        ],
      );

      await m2.apply();
      asserts.assertEquals((await v2.repo('Shelf').find()).data, [
        { Id: 1, Tag: 'a' },
      ]);
      asserts.assertEquals((await v2.repo('Shelves').find()).data.length, 1);
      await asserts.assertRejects(() =>
        v2.repo('Book').insert({ Id: 2, ShelfId: 99 })
      );
      const names = (await runtimeOf(v2).executor.raw(
        `SELECT name FROM sqlite_master WHERE name LIKE '%Shel%' ORDER BY name`,
      )).data.map((r) => r.name);
      asserts.assertEquals(names, [
        'New_Shelf',
        'New_Shelves',
        'New_ix_Shelf_byTag',
      ]);
    } finally {
      await norm.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(db, { recursive: true });
    }
  });
});
