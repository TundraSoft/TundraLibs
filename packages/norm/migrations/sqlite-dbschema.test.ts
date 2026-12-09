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
import { SQLiteEngine } from '@tundralibs/drivers/sqlite';
import { registerEngine, resolveEngineFactory } from '../engines/mod.ts';
import {
  buildSnapshot,
  diffSnapshots,
  dirSource,
  isRebuild,
  type MigrationAction,
  Migrator,
} from './mod.ts';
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

  // Turso and D1 report no transactions; `false` stands in for them.
  // Such an engine cannot rebuild a referenced table, so the move must
  // not be one.
  for (const transactions of [true, false]) {
    it(`a table moved to another dbSchema is renamed in place and keeps its rows, index and referencing FK (transactions: ${transactions})`, async () => {
      const dir = await makeTempDir({ prefix: 'norm-dbschema-move-' });
      const db = await makeTempDir({ prefix: 'norm-dbschema-move-db-' });
      const engine = new SQLiteEngine('dbschema-move', { path: db });
      await engine.connect();
      const stock = resolveEngineFactory('sqlite');
      registerEngine(
        'sqlite',
        () =>
          Object.create(engine, {
            Capabilities: {
              value: { ...engine.Capabilities, transactions },
            },
          }) as never,
      );
      const norm = new Norm({
        database: { dialect: 'sqlite', path: db },
        secret: SECRET,
      });
      registerEngine('sqlite', stock as never);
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
            table: 'Shelf',
            schema: dbSchema,
            columns: ['Id'],
            projection: { '@Id': true },
          },
        });
      const schema = (s: string) =>
        Schema('Lib', { Shelf: shelf(s), Book, Shelves: shelves(s) });
      const names = async () =>
        (await runtimeOf(norm.use(schema('Old'))).executor.raw(
          `SELECT name FROM sqlite_master WHERE name LIKE '%Shel%' ORDER BY name`,
        )).data.map((r) => r.name);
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
        const s1 = await dirSource(dir).snapshot(1);
        const s2 = await dirSource(dir).snapshot(2);
        const move: MigrationAction = {
          type: 'ALTER_TABLE',
          table: 'Shelf',
          schema: 'Old',
          moveToSchema: 'New',
        };

        // The namespace is created first and the table moves into it.
        // The FK in Book follows the table: nothing is planned for it.
        const pg = diffSnapshots(s1, s2, { dialect: 'postgres' }).actions;
        asserts.assertEquals(pg.map((a) => isRebuild(a) ? a.kind : a.type), [
          'DROP_VIEW',
          'CREATE_SCHEMA',
          'ALTER_TABLE',
          'CREATE_VIEW',
        ]);
        asserts.assertEquals(pg[2], move);

        // SQLite folds the dbSchema into the index name too, so the
        // index is dropped under the old prefix and created under the
        // new one.
        const lite = diffSnapshots(s1, s2, {
          dialect: 'sqlite',
          inPlaceAlter: false,
        }).actions;
        asserts.assertEquals(lite.slice(1, 4), [
          move,
          {
            type: 'DROP_INDEX',
            index: 'ix_Shelf_byTag',
            table: 'Shelf',
            schema: 'Old',
            ifExists: true,
          },
          {
            type: 'CREATE_INDEX',
            index: 'ix_Shelf_byTag',
            table: 'Shelf',
            schema: 'New',
            columns: ['@Tag'],
            ifNotExists: true,
          },
        ]);
        asserts.assertEquals(
          [lite[0]!, lite[4]!].map((a) => isRebuild(a) ? a.kind : a.type),
          ['DROP_VIEW', 'CREATE_VIEW'],
        );
        asserts.assertEquals(lite.length, 5);

        await m2.apply();
        asserts.assertEquals((await v2.repo('Shelf').find()).data, [
          { Id: 1, Tag: 'a' },
        ]);
        asserts.assertEquals(
          (await v2.repo('Shelves').find()).data.length,
          1,
        );
        await asserts.assertRejects(() =>
          v2.repo('Book').insert({ Id: 2, ShelfId: 99 })
        );
        await v2.repo('Book').insert({ Id: 3, ShelfId: 1 });
        asserts.assertEquals(await names(), [
          'New_Shelf',
          'New_Shelves',
          'New_ix_Shelf_byTag',
        ]);

        await m2.rollback();
        asserts.assertEquals(await names(), [
          'Old_Shelf',
          'Old_Shelves',
          'Old_ix_Shelf_byTag',
        ]);
        asserts.assertEquals((await v1.repo('Shelf').find()).data, [
          { Id: 1, Tag: 'a' },
        ]);
        await asserts.assertRejects(() =>
          v1.repo('Book').insert({ Id: 2, ShelfId: 99 })
        );
      } finally {
        await norm.disconnect();
        await removeDir(dir, { recursive: true });
        await removeDir(db, { recursive: true });
      }
    });
  }

  it('a move combined with other changes to the same table', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Owners = Entity('owners', { id: Column.integer() }, { pk: ['id'] });
    const pets = (name: string, dbSchema?: string, note = false) =>
      Entity(name, {
        id: Column.integer(),
        ownerId: Column.integer(),
        ...(note ? { note: Column.varchar(9).nullable() } : {}),
      }, {
        pk: ['id'],
        ...(dbSchema !== undefined ? { dbSchema } : {}),
        fk: { Owner: { model: 'Owners', on: { ownerId: 'id' } } },
        index: { byOwner: ['ownerId'] },
      });
    const snap = (Pets: ReturnType<typeof pets>) =>
      buildSnapshot({ Owners, Pets }, ts);
    const fk = {
      columns: ['ownerId'],
      references: { table: 'owners', columns: ['id'] },
    };

    // Column change: after the move, addressed to the new namespace.
    asserts.assertEquals(
      diffSnapshots(snap(pets('pets', 'a')), snap(pets('pets', 'b', true)), {
        dialect: 'postgres',
      }).actions,
      [
        { type: 'CREATE_SCHEMA', schema: 'b' },
        { type: 'ALTER_TABLE', table: 'pets', schema: 'a', moveToSchema: 'b' },
        {
          type: 'ALTER_TABLE',
          table: 'pets',
          schema: 'b',
          addColumns: { note: { type: 'VARCHAR', length: 9, nullable: true } },
        },
      ],
    );

    // Rename: one action; the FK and the index, both named after the
    // table, leave under the old name and come back under the new one.
    asserts.assertEquals(
      diffSnapshots(snap(pets('pets', 'a')), snap(pets('animals', 'b')), {
        dialect: 'postgres',
      }).actions,
      [
        {
          type: 'ALTER_TABLE',
          table: 'pets',
          schema: 'a',
          dropForeignKeys: ['fk_pets_Owner'],
        },
        { type: 'CREATE_SCHEMA', schema: 'b' },
        {
          type: 'ALTER_TABLE',
          table: 'pets',
          schema: 'a',
          renameTo: 'animals',
          moveToSchema: 'b',
        },
        {
          type: 'DROP_INDEX',
          index: 'ix_pets_byOwner',
          table: 'animals',
          schema: 'b',
          ifExists: true,
        },
        {
          type: 'ALTER_TABLE',
          table: 'animals',
          schema: 'b',
          addForeignKeys: { fk_animals_Owner: fk },
        },
        {
          type: 'CREATE_INDEX',
          index: 'ix_animals_byOwner',
          table: 'animals',
          schema: 'b',
          columns: ['@ownerId'],
          ifNotExists: true,
        },
      ],
    );

    // OQL cannot move a table out of every schema: still a rebuild.
    for (const dialect of ['postgres', 'maria', 'sqlite'] as const) {
      asserts.assertEquals(
        diffSnapshots(snap(pets('pets', 'a')), snap(pets('pets')), {
          dialect,
          inPlaceAlter: dialect !== 'sqlite',
        }).actions.map((a) => isRebuild(a) ? a.kind : a.type),
        ['REBUILD_TABLE'],
      );
    }
  });

  it('a moved table that is rebuilt anyway takes the tables that reference it along where FKs do not alter in place', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Book = Entity('Book', {
      Id: Column.integer(),
      ShelfId: Column.integer(),
    }, {
      pk: ['Id'],
      fk: { Shelf: { model: 'Shelf', on: { ShelfId: 'Id' } } },
    });
    const snap = (dbSchema: string, length: number) =>
      buildSnapshot({
        Book,
        Shelf: Entity('Shelf', {
          Id: Column.integer(),
          Tag: Column.varchar(length),
        }, { pk: ['Id'], dbSchema }),
      }, ts);
    const rebuilt = (inPlaceAlter: boolean) =>
      diffSnapshots(snap('Old', 9), snap('New', 20), {
        dialect: inPlaceAlter ? 'postgres' : 'sqlite',
        inPlaceAlter,
      }).actions.filter(isRebuild).map((a) => a.entityKey);
    // The rebuild creates Shelf under its new name and drops the old
    // table; SQLite cannot re-point Book's FK without rebuilding Book.
    asserts.assertEquals(rebuilt(false), ['Book', 'Shelf']);
    asserts.assertEquals(rebuilt(true), []);
  });
});
