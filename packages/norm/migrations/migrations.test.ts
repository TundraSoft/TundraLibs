/**
 * Migration subsystem — integration on REAL SQLite (DDL actually
 * runs; repos verify the shape) + pure diff/version/hash units.
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import {
  deleteFile,
  makeTempDir,
  pathExists,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { SQLiteEngine } from '@tundralibs/drivers/sqlite';
import type { EngineQueryResult } from '@tundralibs/drivers';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Guardian } from '@tundralibs/guardian';
import { registerEngine, resolveEngineFactory } from '../engines/mod.ts';
import { NormMigrationError } from '../errors/mod.ts';
import { snapshot as logicalSnapshot } from '../definition/mod.ts';
import {
  buildSnapshot,
  diffSnapshots,
  dirSource,
  FileLock,
  isRebuild,
  memorySource,
  type MigrationAction,
  type MigrationLock,
  type MigrationSnapshot,
  Migrator,
  renderPlan,
  type SnapEntity,
  snapshotHash,
  TableLock,
} from './mod.ts';
import { formatVersionFilename, parseVersion } from './version.ts';
import { checkpointUnits } from './progress.ts';
import { fnv1a64 } from './snapshot.ts';
import { runtimeOf } from '../Norm.ts';
import type { Executor } from '../executor.ts';

const SECRET = 'migrations-test-secret';

/**
 * Construct a Norm bound to a SPECIFIC engine instance. These tests are
 * built around the engine object itself — fault-injecting SQLite subclasses
 * ({@link FlakySQLiteEngine}, {@link ClaimsAdvisoryLockEngine}), a
 * monkey-patched `transaction`, and pairs of handles that must share ONE
 * physical `:memory:`/file database (crash-recovery, secret-vs-no-secret).
 * `new Norm({ engine })` is gone, so pin the sqlite factory to `engine` for
 * the single synchronous `new Norm` call — there is no `await` between the
 * pin and its restore, so it cannot bleed into another test — then restore
 * the stock factory. The `database.path` below is ignored (the factory
 * returns `engine` as-is); the engine carries its own real path.
 */
function normOn(
  engine: { readonly Engine?: string },
  secret?: string,
): Norm {
  const stock = resolveEngineFactory('sqlite');
  registerEngine('sqlite', () => engine as never);
  try {
    return new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
      ...(secret !== undefined ? { secret } : {}),
    });
  } finally {
    registerEngine('sqlite', stock as never);
  }
}

/** DDL type tags of a planned step (rebuilds tagged 'REBUILD_TABLE'). */
function ddlTypes(qs: ReadonlyArray<MigrationAction>): string[] {
  return qs.map((q) => (isRebuild(q) ? q.kind : q.type));
}

// ── Schema v1 ─────────────────────────────────────────────────────────
const UsersV1 = Entity('users', {
  id: Column.integer(),
  email: Column.varchar(255).beforeWrite((v) => v.toLowerCase())
    .encrypt().hash(),
  password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
  // Nullable: rollbacks RE-ADD dropped columns, and no dialect can
  // add a NOT NULL column to a populated table without a DDL default
  // (which norm never emits — defaults are system-generated).
  displayName: Column.varchar(120).nullable(),
}, {
  pk: ['id'],
  index: { byName: ['displayName'] },
  unique: { email: ['email_hash'] },
});

// ── Schema v2: rename column, add column + index ─────────────────────
const UsersV2 = Entity('users', {
  id: Column.integer(),
  email: Column.varchar(255).beforeWrite((v) => v.toLowerCase())
    .encrypt().hash(),
  password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
  fullName: Column.varchar(120).nullable().renamedFrom('displayName'),
  bio: Column.text().nullable(),
}, {
  pk: ['id'],
  index: { byName: ['fullName'] },
  unique: { email: ['email_hash'] },
});

// ── Schema v3: type change (SQLite: applied via table REBUILD) ──────
const UsersV3 = Entity('users', {
  id: Column.bigint(), // INTEGER → BIGINT: in-place alter
  email: Column.varchar(255).encrypt().hash(),
  password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
  fullName: Column.varchar(120).nullable(),
  bio: Column.text().nullable(),
}, {
  pk: ['id'],
  index: { byName: ['fullName'] },
  unique: { email: ['email_hash'] },
});

describe('norm.migrations (real SQLite end to end)', () => {
  let dbDir = '';
  let migDir = '';
  let engine: SQLiteEngine;

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-mig-db-' });
    migDir = await makeTempDir({ prefix: 'norm-mig-files-' });
    engine = new SQLiteEngine('mig-test', { path: dbDir });
    await engine.connect();
  });
  afterAll(async () => {
    await engine.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('diff warns on NOT NULL column adds (apply-time hazard, never silent)', () => {
    const before = buildSnapshot(
      { U: Entity('u', { id: Column.integer() }, { pk: ['id'] }) },
      '2026-01-01T00:00:00.000Z',
    );
    const after = buildSnapshot(
      {
        U: Entity('u', {
          id: Column.integer(),
          need: Column.varchar(10),
          ok: Column.varchar(10).nullable(),
        }, { pk: ['id'] }),
      },
      '2026-01-01T00:00:00.000Z',
    );
    const d = diffSnapshots(before, after);
    asserts.assertEquals(d.warnings.length, 1);
    asserts.assertStringIncludes(d.warnings[0]!, 'U.need');
    asserts.assertStringIncludes(d.warnings[0]!, 'NOT NULL');
    asserts.assertStringIncludes(d.warnings[0]!, "will fail if 'u' has rows");

    const [mongo] = diffSnapshots(before, after, { dialect: 'mongo' })
      .warnings;
    asserts.assertStringIncludes(mongo!, 'U.need: MongoDB has no NOT NULL');
    asserts.assertStringIncludes(mongo!, 'cannot fail');
    asserts.assertStringIncludes(mongo!, "documents already in 'u' have no");
    asserts.assertStringIncludes(mongo!, 'and a write that sets it to null.');
  });

  it('FK referential actions reach the CREATE TABLE DDL on every SQL dialect', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Users = Entity('users', { id: Column.integer() }, { pk: ['id'] });
    const Profiles = Entity('profiles', {
      userId: Column.integer(),
    }, {
      pk: ['userId'],
      fk: {
        User: {
          model: 'Users',
          on: { userId: 'id' },
          onDelete: 'CASCADE',
          onUpdate: 'NO_ACTION',
        },
      },
    });
    const snap = buildSnapshot({ Users, Profiles }, ts);
    // Snapshot carries the actions (DDL-relevant → hashed).
    asserts.assertEquals(
      snap.entities.Profiles!.foreignKeys!.User!.onDelete,
      'CASCADE',
    );
    // A change in action alone must move the drift hash.
    const noAct = buildSnapshot({
      Users,
      Profiles: Entity('profiles', { userId: Column.integer() }, {
        pk: ['userId'],
        fk: { User: { model: 'Users', on: { userId: 'id' } } },
      }),
    }, ts);
    asserts.assertNotEquals(snap.hash, noAct.hash);

    // Rendered DDL contains ON DELETE / ON UPDATE on all 3 SQL dialects.
    const diff = diffSnapshots(null, snap);
    for (const dialect of ['sqlite', 'postgres', 'maria'] as const) {
      const plan = renderPlan(1, dialect, diff.actions);
      const create = plan.statements.find((s) => s.includes('profiles'))!;
      asserts.assertStringIncludes(create, 'ON DELETE CASCADE');
      asserts.assertStringIncludes(create, 'ON UPDATE NO ACTION');
    }
  });

  it('a new table lists its columns as declared, and their order alone is no change', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const id = Column.integer();
    const zip = Column.varchar(10);
    const email = Column.varchar(50).encrypt().hash();
    const age = Column.integer().nullable();
    const snap = (cols: Parameters<typeof Entity>[1]) =>
      buildSnapshot({ People: Entity('people', cols, { pk: ['id'] }) }, ts);
    const declared = snap({ id, zip, email, age });

    const [create] = diffSnapshots(null, declared).actions;
    asserts.assert(
      create !== undefined && 'type' in create &&
        create.type === 'CREATE_TABLE',
    );
    asserts.assertEquals(
      Object.keys(create.columns).filter((c) => c !== 'email_hash'),
      ['id', 'zip', 'email', 'age'],
    );
    asserts.assert('email_hash' in create.columns);

    // Files written before the order was kept list the columns by name.
    const byName = snap({ age, email, id, zip });
    asserts.assertEquals(byName.hash, declared.hash);
    asserts.assertEquals(diffSnapshots(byName, declared).actions, []);
    asserts.assertEquals(diffSnapshots(declared, byName).actions, []);

    const [alter] = diffSnapshots(
      byName,
      snap({ id, zip, city: age, email, area: age, age }),
    ).actions;
    asserts.assert(
      alter !== undefined && 'type' in alter && alter.type === 'ALTER_TABLE',
    );
    asserts.assertEquals(Object.keys(alter.addColumns ?? {}), ['city', 'area']);
  });

  it('a FK that points at a rebuilt table is dropped before the rebuild and added after', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const fk = { Parent: { model: 'Parents', on: { parentId: 'id' } } };
    const child = (table: string, note: ReturnType<typeof Column.varchar>) =>
      Entity(table, {
        id: Column.integer(),
        parentId: Column.integer(),
        note,
      }, { pk: ['id'], fk });
    const parents = (name: ReturnType<typeof Column.varchar>) =>
      Entity('parents', { id: Column.integer(), name }, { pk: ['id'] });
    const prev = buildSnapshot({
      Parents: parents(Column.varchar(200)),
      Plain: child('plain', Column.varchar(200)),
      Rebuilt: child('rebuilt', Column.varchar(200)),
    }, ts);
    // A crypto flip rebuilds on every dialect: Parents and Rebuilt.
    const curr = buildSnapshot({
      Parents: parents(Column.varchar(200).encrypt()),
      Plain: child('plain', Column.varchar(200)),
      Rebuilt: child('rebuilt', Column.varchar(200).encrypt()),
      Fresh: child('fresh', Column.varchar(200)),
    }, ts);

    const { actions } = diffSnapshots(prev, curr, { dialect: 'postgres' });
    const sql = renderPlan(2, 'postgres', actions).statements;
    const at = (needle: string) => sql.findIndex((s) => s.includes(needle));
    const lastDrop = sql.findLastIndex((s) => s.includes('DROP TABLE'));
    for (const table of ['plain', 'rebuilt']) {
      const drop = at(`DROP CONSTRAINT "fk_${table}_Parent"`);
      asserts.assert(drop >= 0 && drop < at('RENAME TO'), table);
    }
    for (const table of ['plain', 'rebuilt', 'fresh']) {
      asserts.assert(
        at(`ADD CONSTRAINT "fk_${table}_Parent"`) > lastDrop,
        table,
      );
    }
    // Neither new table carries the constraint inline.
    for (const s of sql.filter((s) => s.startsWith('CREATE TABLE'))) {
      asserts.assert(!s.includes('REFERENCES'), s);
    }

    // Without in-place ALTER the plan is unchanged; the rebuild only
    // records who references it, for the Migrator.
    const lite = diffSnapshots(prev, curr, {
      dialect: 'sqlite',
      inPlaceAlter: false,
    }).actions.filter(isRebuild);
    asserts.assertEquals(
      lite.find((r) => r.entityKey === 'Parents')!.referencedBy,
      ['Fresh', 'Plain', 'Rebuilt'],
    );
  });

  it('a FK crossing dbSchema is kept (not skipped) on every SQL dialect, including SQLite', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Bots = Entity('job', { id: Column.integer() }, {
      pk: ['id'],
      dbSchema: 'Bots',
    });
    const Account = Entity('account', {
      id: Column.integer(),
      jobId: Column.integer(),
    }, {
      pk: ['id'],
      dbSchema: 'UserGroup',
      fk: { Job: { model: 'Bots', on: { jobId: 'id' } } },
    });
    const snap = buildSnapshot({ Bots, Account }, ts);

    // SQLite folds `dbSchema` into the physical table name as a prefix
    // (never a separate ATTACHed file), so the cross-schema FK lives in
    // the same physical database as everything else and is kept, exactly
    // like Postgres/MariaDB.
    for (const dialect of ['sqlite', 'postgres', 'maria'] as const) {
      const diff = diffSnapshots(null, snap, { dialect });
      const created = diff.actions.find(
        (a) =>
          !isRebuild(a) && a.type === 'CREATE_TABLE' && a.table === 'account',
      );
      asserts.assertExists(
        (created as { foreignKeys?: unknown })?.foreignKeys,
      );
      asserts.assertEquals(diff.warnings.length, 0);
    }

    // The rendered SQLite plan REFERENCES the prefixed physical name —
    // `Bots_job`, not a dot-qualified `"Bots"."job"` ATTACH reference.
    const sqliteDiff = diffSnapshots(null, snap, { dialect: 'sqlite' });
    const plan = renderPlan(1, 'sqlite', sqliteDiff.actions);
    const create = plan.statements.find((s) => s.includes('account'))!;
    asserts.assertStringIncludes(create, 'REFERENCES "Bots_job"');

    // Omitting `dialect` entirely (historical default) skips nothing.
    const noDialectDiff = diffSnapshots(null, snap);
    asserts.assertEquals(noDialectDiff.warnings.length, 0);
  });

  it('MongoDB: every FK is skipped, not just cross-dbSchema ones', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Users = Entity('users', { id: Column.integer() }, { pk: ['id'] });
    const Posts = Entity('posts', {
      id: Column.integer(),
      userId: Column.integer(),
    }, {
      pk: ['id'],
      fk: { Author: { model: 'Users', on: { userId: 'id' } } },
    });
    const snap = buildSnapshot({ Users, Posts }, ts);
    const diff = diffSnapshots(null, snap, { dialect: 'mongo' });
    const created = diff.actions.find(
      (a) => !isRebuild(a) && a.type === 'CREATE_TABLE' && a.table === 'posts',
    );
    asserts.assertEquals(
      (created as { foreignKeys?: unknown })?.foreignKeys,
      undefined,
    );
    asserts.assertEquals(diff.warnings.length, 1);
    asserts.assertStringIncludes(
      diff.warnings[0]!,
      "Entity('posts').fk.Author",
    );
    asserts.assertStringIncludes(diff.warnings[0]!, 'no physical foreign-key');
  });

  it('MongoDB: a new dbSchema plans no CREATE_SCHEMA and no warning, as on SQLite', () => {
    const Item = Entity('item', { id: Column.integer() }, {
      pk: ['id'],
      dbSchema: 'billing',
    });
    const snap = buildSnapshot({ Item }, '2026-01-01T00:00:00.000Z');
    const diff = diffSnapshots(null, snap, { dialect: 'mongo' });
    asserts.assertEquals(
      diff.actions.map((a) => (a as { type: string }).type),
      ['CREATE_TABLE'],
    );
    // The dbSchema is a prefix on the collection name: nothing is skipped.
    asserts.assertEquals(diff.warnings, []);
    asserts.assertEquals(
      (diff.actions[0] as { schema?: string }).schema,
      'billing',
    );
    // The SQL dialects that own a schema object still provision it.
    asserts.assertEquals(
      (diffSnapshots(null, snap, { dialect: 'postgres' }).actions[0] as {
        type: string;
      }).type,
      'CREATE_SCHEMA',
    );
  });

  it('a FK to a VIEW gets no physical constraint: create, later add, and rebuild', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-viewfk-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-viewfk-db-' });
    const engine2 = new SQLiteEngine('mig-viewfk', { path: dbDir2 });
    await engine2.connect();
    const Base = Entity('base', { id: Column.integer() }, { pk: ['id'] });
    const Live = Entity('live_base', { id: Column.integer() }, {
      type: 'VIEW',
      query: {
        type: 'SELECT',
        table: 'base',
        columns: ['id'],
        projection: { '@id': true },
      },
    });
    const child = (wide: boolean, linked = true) =>
      Entity('child', {
        id: Column.integer(),
        baseId: wide ? Column.bigint() : Column.integer(),
      }, {
        pk: ['id'],
        ...(linked
          ? { fk: { Link: { model: 'Live', on: { baseId: 'id' } } } }
          : {}),
      });
    const ts = '2026-01-01T00:00:00.000Z';
    const snapOf = (c: ReturnType<typeof child>) =>
      buildSnapshot({ Base, Live, Child: c }, ts);
    try {
      // The key added by ALTER on a later version is skipped too, and a
      // version that only repeats it does not warn again.
      const added = diffSnapshots(
        snapOf(child(false, false)),
        snapOf(child(false)),
        {
          dialect: 'postgres',
        },
      );
      asserts.assertEquals(added.actions, []);
      asserts.assertEquals(added.warnings.length, 1);
      asserts.assertEquals(
        diffSnapshots(snapOf(child(false)), snapOf(child(false))).warnings,
        [],
      );

      const norm = normOn(engine2, SECRET);
      const v1 = norm.use(
        Schema('App', { Base, Live, Child: child(false) }),
      );
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      const first = await m1.apply();
      asserts.assertEquals(first.warnings.length, 1);
      asserts.assertStringIncludes(
        first.warnings[0]!,
        "Entity('Child').fk.Link",
      );
      asserts.assertStringIncludes(first.warnings[0]!, 'VIEW');
      await v1.repo('Base').insert({ id: 1 });
      await v1.repo('Child').insert({ id: 1, baseId: 1 });

      // INTEGER → BIGINT rebuilds the child on SQLite.
      const v2 = norm.use(Schema('App', { Base, Live, Child: child(true) }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const [step] = await m2.plan();
      asserts.assertEquals(ddlTypes(step!.queries), ['REBUILD_TABLE']);
      await m2.apply();
      await v2.repo('Child').insert({ id: 2, baseId: 1 });
      asserts.assertEquals((await v2.repo('Child').find()).data.length, 2);
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('a FK to columns that are not unique gets no physical constraint: create, later add, and rebuild', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-loosefk-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-loosefk-db-' });
    const engine2 = new SQLiteEngine('mig-loosefk', { path: dbDir2 });
    await engine2.connect();
    const Shelf = Entity('shelf', {
      id: Column.integer(),
      code: Column.varchar(10),
    }, { pk: ['id'] });
    const book = (wide: boolean, linked = true) =>
      Entity('book', {
        id: Column.integer(),
        shelfCode: Column.varchar(10),
        pages: wide ? Column.bigint() : Column.integer(),
      }, {
        pk: ['id'],
        ...(linked
          ? {
            fk: {
              Link: {
                model: 'Shelf',
                on: { shelfCode: 'code' },
                onDelete: 'CASCADE',
              },
            },
          }
          : {}),
      });
    const ts = '2026-01-01T00:00:00.000Z';
    const snapOf = (b: ReturnType<typeof book>) =>
      buildSnapshot({ Shelf, Book: b }, ts);
    try {
      // The key added by ALTER on a later version is skipped too, and a
      // version that only repeats it does not warn again.
      const added = diffSnapshots(
        snapOf(book(false, false)),
        snapOf(book(false)),
        { dialect: 'postgres' },
      );
      asserts.assertEquals(added.actions, []);
      asserts.assertEquals(added.warnings.length, 1);
      asserts.assertEquals(
        diffSnapshots(snapOf(book(false)), snapOf(book(false))).warnings,
        [],
      );

      const norm = normOn(engine2, SECRET);
      const v1 = norm.use(Schema('App', { Shelf, Book: book(false) }));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      const [created] = await m1.plan();
      asserts.assertEquals(
        created!.queries.some((q) => 'foreignKeys' in q),
        false,
      );
      const first = await m1.apply();
      asserts.assertEquals(first.warnings.length, 1);
      asserts.assertStringIncludes(
        first.warnings[0]!,
        "Entity('Book').fk.Link",
      );
      asserts.assertStringIncludes(first.warnings[0]!, 'not a primary key');
      await v1.repo('Shelf').insert([{ id: 1, code: 'A' }, {
        id: 2,
        code: 'A',
      }]);
      await v1.repo('Book').insert({ id: 1, shelfCode: 'A', pages: 10 });

      // INTEGER → BIGINT rebuilds the child on SQLite.
      const v2 = norm.use(Schema('App', { Shelf, Book: book(true) }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const [step] = await m2.plan();
      asserts.assertEquals(ddlTypes(step!.queries), ['REBUILD_TABLE']);
      await m2.apply();
      await v2.repo('Book').insert({ id: 2, shelfCode: 'A', pages: 20 });
      asserts.assertEquals((await v2.repo('Book').find()).data.length, 2);
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('a FK onto a unique group holds a constraint in any column order, and gains or loses it with the group', () => {
    const shelf = (unique: boolean) =>
      Entity('shelf', {
        id: Column.integer(),
        code: Column.varchar(10),
        area: Column.varchar(10),
      }, {
        pk: ['id'],
        ...(unique ? { unique: { spot: ['code', 'area'] } } : {}),
      });
    const Book = Entity('book', {
      id: Column.integer(),
      shelfArea: Column.varchar(10),
      shelfCode: Column.varchar(10),
    }, {
      pk: ['id'],
      fk: {
        Link: { model: 'Shelf', on: { shelfArea: 'area', shelfCode: 'code' } },
      },
    });
    const snapOf = (unique: boolean) =>
      buildSnapshot(
        { Book, Shelf: shelf(unique) },
        '2026-01-01T00:00:00.000Z',
      );
    const shape = (qs: ReadonlyArray<MigrationAction>) =>
      qs.map((q) =>
        [
          ...ddlTypes([q]),
          ...Object.keys(q).filter((k) => k.endsWith('ForeignKeys')),
        ].join(' ')
      );
    const opts = { dialect: 'postgres' } as const;

    const created = diffSnapshots(null, snapOf(true), opts);
    asserts.assertEquals(created.warnings, []);
    asserts.assertEquals(
      created.actions.some((q) => 'foreignKeys' in q),
      true,
    );

    // The constraint is added after the index it needs.
    const gained = diffSnapshots(snapOf(false), snapOf(true), opts);
    asserts.assertEquals(gained.warnings, []);
    asserts.assertEquals(shape(gained.actions), [
      'CREATE_INDEX',
      'ALTER_TABLE addForeignKeys',
    ]);

    const lost = diffSnapshots(snapOf(true), snapOf(false), opts);
    asserts.assertEquals(lost.warnings.length, 1);
    asserts.assertEquals(shape(lost.actions), [
      'ALTER_TABLE dropForeignKeys',
      'DROP_INDEX',
    ]);
  });

  it('a FK crossing dbSchema is dropped via ALTER on SQLite too, like any other FK', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Bots = Entity('job', { id: Column.integer() }, {
      pk: ['id'],
      dbSchema: 'Bots',
    });
    const withFk = Entity('account', {
      id: Column.integer(),
      jobId: Column.integer(),
    }, {
      pk: ['id'],
      dbSchema: 'UserGroup',
      fk: { Job: { model: 'Bots', on: { jobId: 'id' } } },
    });
    const withoutFk = Entity('account', {
      id: Column.integer(),
      jobId: Column.integer(),
    }, { pk: ['id'], dbSchema: 'UserGroup' });

    const before = buildSnapshot({ Bots, Account: withFk }, ts);
    const after = buildSnapshot({ Bots, Account: withoutFk }, ts);
    const diff = diffSnapshots(before, after, {
      dialect: 'sqlite',
      inPlaceAlter: true,
    });
    const alter = diff.actions.find(
      (a) => !isRebuild(a) && a.type === 'ALTER_TABLE' && a.table === 'account',
    );
    asserts.assertEquals(
      (alter as { dropForeignKeys?: string[] })?.dropForeignKeys,
      ['fk_account_Job'],
    );
  });

  it('a FK added LATER to an existing table (ALTER, not CREATE) crossing dbSchema is added on SQLite too', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Bots = Entity('job', { id: Column.integer() }, {
      pk: ['id'],
      dbSchema: 'Bots',
    });
    const withoutFk = Entity('account', {
      id: Column.integer(),
      jobId: Column.integer(),
    }, { pk: ['id'], dbSchema: 'UserGroup' });
    const withFk = Entity('account', {
      id: Column.integer(),
      jobId: Column.integer(),
    }, {
      pk: ['id'],
      dbSchema: 'UserGroup',
      fk: { Job: { model: 'Bots', on: { jobId: 'id' } } },
    });

    const before = buildSnapshot({ Bots, Account: withoutFk }, ts);
    const after = buildSnapshot({ Bots, Account: withFk }, ts);
    const diff = diffSnapshots(before, after, {
      dialect: 'sqlite',
      inPlaceAlter: true,
    });
    const alter = diff.actions.find(
      (a) => !isRebuild(a) && a.type === 'ALTER_TABLE' && a.table === 'account',
    );
    asserts.assertExists(
      (alter as { addForeignKeys?: unknown })?.addForeignKeys,
    );
    asserts.assertEquals(diff.warnings.length, 0);
  });

  it('materialized views flow snapshot → CREATE/DROP actions', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const mkView = (materialized: boolean) =>
      Entity('daily', { day: Column.varchar(10) }, {
        type: 'VIEW',
        ...(materialized ? { materialized: true } : {}),
        query: {
          type: 'SELECT',
          table: 'visits',
          columns: ['day'],
          projection: { '@day': true },
        },
      });
    const withMv = buildSnapshot({ Daily: mkView(true) }, ts);
    asserts.assertEquals(withMv.entities.Daily!.materialized, true);

    // Fresh create carries the flag through to the DDL action.
    const created = diffSnapshots(null, withMv);
    const create = created.actions.find((a) =>
      !isRebuild(a) && a.type === 'CREATE_VIEW'
    ) as Record<string, unknown>;
    asserts.assertEquals(create.materialized, true);

    // Dropping it (reverse diff) marks the DROP too — Postgres needs
    // DROP MATERIALIZED VIEW.
    const gone = diffSnapshots(withMv, {
      format: 1,
      generatedAt: ts,
      hash: '',
      entities: {},
    }, { allowDrop: true });
    const drop = gone.actions.find((a) =>
      !isRebuild(a) && a.type === 'DROP_VIEW'
    ) as Record<string, unknown>;
    asserts.assertEquals(drop.materialized, true);

    // The flag participates in the drift hash (DDL-relevant).
    const plain = buildSnapshot({ Daily: mkView(false) }, ts);
    asserts.assertNotEquals(withMv.hash, plain.hash);

    // Flipping the flag recreates the view; the DROP names the kind the
    // view has today.
    for (const [from, to] of [[plain, withMv], [withMv, plain]] as const) {
      const flip = diffSnapshots(from, to).actions as Record<
        string,
        unknown
      >[];
      asserts.assertEquals(
        flip.map((a) => [a.type, a.materialized === true]),
        [['DROP_VIEW', from === withMv], ['CREATE_VIEW', to === withMv]],
      );
    }
  });

  it('logical and physical snapshot exporters agree on DDL-relevant facts', () => {
    // definition/snapshot.ts (logical inspection) and
    // migrations/snapshot.ts (physical wire format) are separate
    // projections of the SAME facts. A DDL-relevant property added to
    // one but not the other MUST fail here.
    const registry = { Users: UsersV2 };
    const logical = logicalSnapshot(registry).entities;
    const physical = buildSnapshot(registry, '2026-01-01T00:00:00.000Z')
      .entities;

    asserts.assertEquals(Object.keys(logical), Object.keys(physical));
    for (const key of Object.keys(logical)) {
      const l = logical[key]!;
      const p = physical[key]!;
      asserts.assertEquals(l.kind, p.kind);
      asserts.assertEquals(l.name, p.name);
      // Same column set (both exclude virtual masks; physical only
      // re-projects types, never adds/drops columns).
      asserts.assertEquals(
        Object.keys(l.columns).sort(),
        Object.keys(p.columns).sort(),
      );
      // Same crypto markers + rename hints per column.
      for (const col of Object.keys(l.columns)) {
        const lc = l.columns[col]!;
        const pc = p.columns[col]!;
        asserts.assertEquals(lc.encrypt, pc.encrypt, `${key}.${col} encrypt`);
        asserts.assertEquals(lc.hash, pc.hash, `${key}.${col} hash`);
        asserts.assertEquals(lc.hashed, pc.hashed, `${key}.${col} hashed`);
        asserts.assertEquals(
          lc.renamedFrom,
          pc.renamedFrom,
          `${key}.${col} renamedFrom`,
        );
      }
      // Same structural facts.
      asserts.assertEquals(l.primaryKeys, p.primaryKeys);
      asserts.assertEquals(l.indexes ?? {}, p.indexes ?? {});
      asserts.assertEquals(l.uniques ?? {}, p.uniques ?? {});
      asserts.assertEquals(
        (l as { renamedFrom?: string }).renamedFrom,
        (p as { renamedFrom?: string }).renamedFrom,
      );
      asserts.assertEquals(
        (l as { materialized?: true }).materialized,
        (p as { materialized?: true }).materialized,
      );
      // FK aliases + local column pairs (targets differ BY DESIGN:
      // entity keys logically, physical tables in the wire format).
      asserts.assertEquals(
        Object.keys(l.foreignKeys ?? {}).sort(),
        Object.keys(p.foreignKeys ?? {}).sort(),
      );
    }
  });

  it('version filenames parse and format round-trip', () => {
    asserts.assertEquals(formatVersionFilename(1), '0001.json');
    asserts.assertEquals(parseVersion('0001.json'), 1);
    asserts.assertEquals(parseVersion('12.JSON'), 12);
    asserts.assertEquals(parseVersion('snapshot.txt'), null);
    asserts.assertEquals(parseVersion('0000.json'), null);
  });

  it('v1: snapshot → plan → apply creates tables, siblings, digest cols, indexes', async () => {
    const norm = normOn(engine, SECRET);
    const db = norm.use(Schema('App', { Users: UsersV1 }));
    // renderSql: true → reviewable `.sql` plans ride along with the snapshot.
    const mig = new Migrator(db, { dir: migDir, renderSql: true });

    const s = await mig.snapshot();
    asserts.assertEquals(s, {
      version: 1,
      path: `${migDir}/0001.json`,
      written: true,
    });
    // Reviewable plan artifacts rode along — one per SQL dialect,
    // hash-stamped, containing the real DDL.
    for (const d of ['sqlite', 'postgres', 'maria']) {
      const text = await readTextFile(`${migDir}/0001.${d}.sql`);
      asserts.assertStringIncludes(text, '-- plan-hash: ');
      asserts.assertStringIncludes(text, 'CREATE TABLE');
      asserts.assertStringIncludes(text, 'users');
    }
    // Idempotent: same schema → nothing new.
    asserts.assertEquals((await mig.snapshot()).written, false);

    const plan = await mig.plan();
    asserts.assertEquals(plan.length, 1);
    const types = ddlTypes(plan[0]!.queries);
    asserts.assertEquals(types[0], 'CREATE_TABLE');
    asserts.assertEquals(
      types.filter((t) => t === 'CREATE_INDEX').length,
      2, // ix_users_byName + ux_users_email (sibling digest!)
    );

    const r = await mig.apply();
    asserts.assertEquals(r.applied, [1]);

    // The MIGRATED schema serves real traffic: encrypted email +
    // digest password + hashed filters, no hand-written DDL anywhere.
    const ins = await db.repo('Users').insert({
      id: 1,
      email: 'Ada@Test.dev',
      password: 'hunter2boat',
      displayName: 'Ada',
    });
    asserts.assertEquals(ins.data[0]!.email, 'ada@test.dev');
    asserts.assertMatch(ins.data[0]!.password, /^[0-9a-f]{64}$/);
    const found = await db.repo('Users').findOne({
      '@password': 'hunter2boat',
    } as never);
    asserts.assertEquals(found.data?.id, 1);
    // The unique index on the SIBLING digest is live.
    await asserts.assertRejects(() =>
      db.repo('Users').insert({
        id: 2,
        email: 'ADA@TEST.DEV',
        password: 'hunter2boat',
        displayName: 'Imposter',
      })
    );

    const st = await mig.status();
    asserts.assertEquals(st, {
      dbVersion: 1,
      fsVersion: 1,
      pending: [],
      hashOk: true,
      editedPending: [],
    });
  });

  it('v2: renamedFrom renames the column (data survives), add column + reindex', async () => {
    const norm = normOn(engine, SECRET);
    const db = norm.use(Schema('App', { Users: UsersV2 }));
    // Trailing slashes on `dir` are normalised away — this version continues
    // the same migration chain as v1 above (which passed the bare `migDir`),
    // so it only reaches version 2 if the two spellings resolve identically.
    const mig = new Migrator(db, { dir: `${migDir}///` });

    asserts.assertEquals((await mig.snapshot()).version, 2);
    const [step] = await mig.plan();
    const alter = step!.queries.find((q) =>
      !isRebuild(q) && q.type === 'ALTER_TABLE'
    ) as Record<string, unknown> | undefined;
    asserts.assertEquals(alter?.renameColumns, { displayName: 'fullName' });
    asserts.assertEquals(Object.keys(alter?.addColumns ?? {}), ['bio']);
    asserts.assertEquals(alter?.dropColumns, undefined); // rename, not drop

    const r = await mig.apply();
    asserts.assertEquals(r.applied, [2]);

    // Ada survived the rename with her name intact.
    const ada = await db.repo('Users').getByPK({ id: 1 });
    asserts.assertEquals(ada.data?.fullName, 'Ada');
    asserts.assertEquals(ada.data?.bio, null);
  });

  it('dryRun plans without executing; forgotten renames surface as blocked drops', async () => {
    const Dropped = Entity('users', {
      id: Column.integer(),
      email: Column.varchar(255).encrypt().hash(),
      password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
      handle: Column.varchar(120).nullable(), // fullName gone, NO hint
      bio: Column.text().nullable(),
    }, {
      pk: ['id'],
      index: { byName: ['handle'] },
      unique: { email: ['email_hash'] },
    });
    const norm = normOn(engine, SECRET);
    const db = norm.use(Schema('App', { Users: Dropped }));
    const mig = new Migrator(db, { dir: migDir });
    asserts.assertEquals((await mig.snapshot()).version, 3);

    const dry = await mig.apply({ dryRun: true });
    asserts.assertEquals(dry.applied, []);
    // fullName would be DROPPED — allowDrop:false blocks it LOUDLY.
    asserts.assertEquals(
      dry.plannedQueries![0]!.blockedDrops.includes('Users.fullName'),
      true,
    );
    // Nothing executed, nothing recorded.
    asserts.assertEquals((await mig.status()).dbVersion, 2);
    // Roll the accidental snapshot forward by rolling the FILE back:
    // simplest here is applying it with drops allowed…
    const applied = await mig.apply({ allowDrop: true });
    asserts.assertEquals(applied.applied, [3]);
  });

  it('rollback replays the reverse diff and prunes history', async () => {
    const norm = normOn(engine, SECRET);
    const db = norm.use(Schema('App', { Users: UsersV2 }));
    const mig = new Migrator(db, { dir: migDir });

    const back = await mig.rollback({ to: 2 });
    asserts.assertEquals(back.reverted, [3]);
    asserts.assertEquals((await mig.status()).dbVersion, 2);
    // fullName is BACK (v3 dropped it; the reverse diff re-adds it).
    const ada = await db.repo('Users').getByPK({ id: 1 });
    asserts.assertEquals('fullName' in (ada.data ?? {}), true);

    const hist = await mig.history();
    asserts.assertEquals(hist.map((h) => h.version), [2, 1]);
    asserts.assertEquals(hist[0]!.hash.length, 16);

    // Invalid targets are loud.
    await asserts.assertRejects(
      () => mig.rollback({ to: 5 }),
      NormMigrationError,
    );
  });

  it('SQLite type change applies via table REBUILD — data survives', async () => {
    // Own dir AND own database: history lives in the database.
    const dir = await makeTempDir({ prefix: 'norm-mig-typechange-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-typechange-db-' });
    const engine2 = new SQLiteEngine('mig-tc', { path: dbDir2 });
    await engine2.connect();
    try {
      const norm = normOn(engine2, SECRET);
      const dbV2 = norm.use(Schema('App', { Users: UsersV2 }));
      const v2 = new Migrator(dbV2, { dir });
      asserts.assertEquals((await v2.snapshot()).version, 1);
      await v2.apply();
      await dbV2.repo('Users').insert({
        id: 7,
        email: 'Rebuild@Test.dev',
        password: 'hunter2boat',
        fullName: 'Rebuilt Row',
      });

      // id INTEGER → BIGINT: no in-place column alter on SQLite, so
      // the plan is ONE composite rebuild (structural — crypto
      // markers unchanged, rows copy via INSERT…SELECT).
      const dbV3 = norm.use(Schema('App', { Users: UsersV3 }));
      const v3 = new Migrator(dbV3, { dir });
      asserts.assertEquals((await v3.snapshot()).version, 2);
      const [step] = await v3.plan();
      asserts.assertEquals(ddlTypes(step!.queries), ['REBUILD_TABLE']);
      const rebuild = step!.queries.find(isRebuild)!;
      asserts.assertEquals(rebuild.transform, false);

      const applied = await v3.apply();
      asserts.assertEquals(applied.applied, [2]);
      // The row survived the rebuild — decryptable, digest intact.
      const rows = await dbV3.repo('Users').find();
      asserts.assertEquals(rows.data.length, 1);
      asserts.assertEquals(rows.data[0]!.email, 'rebuild@test.dev');
      asserts.assertEquals(rows.data[0]!.fullName, 'Rebuilt Row');
      // The rebuilt table serves NEW traffic (indexes + digest live).
      const found = await dbV3.repo('Users').findOne({
        '@password': 'hunter2boat',
      } as never);
      asserts.assertEquals(found.data?.fullName, 'Rebuilt Row');
      // The aside table is gone: a SECOND rebuild-free apply cycle
      // works and status is clean.
      asserts.assertEquals((await v3.status()).dbVersion, 2);
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('a rebuilt parent keeps its child rows and their foreign keys (SQLite)', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-rebuild-fk-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-rebuild-fk-db-' });
    const engine2 = new SQLiteEngine('mig-rfk', { path: dbDir2 });
    await engine2.connect();
    const ParentsV1 = Entity('parents', {
      id: Column.integer(),
      name: Column.varchar(40),
    }, { pk: ['id'] });
    // id INTEGER → BIGINT forces a rebuild on SQLite.
    const ParentsV2 = Entity('parents', {
      id: Column.bigint(),
      name: Column.varchar(40),
    }, { pk: ['id'] });
    const Children = Entity('children', {
      id: Column.integer(),
      parentId: Column.integer(),
    }, {
      pk: ['id'],
      fk: {
        Parent: {
          model: 'Parents',
          on: { parentId: 'id' },
          onDelete: 'CASCADE',
        },
      },
    });
    try {
      const norm = normOn(engine2, SECRET);
      const v1 = norm.use(
        Schema('App', { Parents: ParentsV1, Children }),
      );
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Parents').insert({ id: 1, name: 'a' });
      await v1.repo('Children').insert({ id: 1, parentId: 1 });

      const v2 = norm.use(
        Schema('App', { Parents: ParentsV2, Children }),
      );
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const [step] = await m2.plan();
      asserts.assertEquals(ddlTypes(step!.queries), ['REBUILD_TABLE']);
      await m2.apply();

      // The child row was not cascade-deleted with the aside table,
      // and the child still references the live parent.
      asserts.assertEquals((await v2.repo('Children').find()).data.length, 1);
      await v2.repo('Children').insert({ id: 2, parentId: 1 });
      // Foreign keys are enforced again after the rebuild.
      await asserts.assertRejects(() =>
        v2.repo('Children').insert({ id: 3, parentId: 99 })
      );
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('a rebuild that would orphan rows is refused (FOREIGN_KEY_VIOLATION)', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-rebuild-orphan-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-rebuild-orphan-db-' });
    const engine2 = new SQLiteEngine('mig-orphan', { path: dbDir2 });
    await engine2.connect();
    const Parents = Entity('parents', { id: Column.integer() }, { pk: ['id'] });
    const columns = { id: Column.integer(), parentId: Column.integer() };
    const Loose = Entity('children', columns, { pk: ['id'] });
    // Adding a foreign key forces a rebuild on SQLite.
    const Bound = Entity('children', columns, {
      pk: ['id'],
      fk: { Parent: { model: 'Parents', on: { parentId: 'id' } } },
    });
    try {
      const norm = normOn(engine2, SECRET);
      const v1 = norm.use(Schema('App', { Parents, Children: Loose }));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Children').insert({ id: 1, parentId: 99 });

      const v2 = norm.use(Schema('App', { Parents, Children: Bound }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const err = await asserts.assertRejects(
        () => m2.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'FOREIGN_KEY_VIOLATION');
      asserts.assertEquals((await m2.status()).dbVersion, 1);
      asserts.assertEquals(
        (await engine2.execute({ sql: 'PRAGMA foreign_keys' })).data,
        [{ foreign_keys: 1 }],
      );
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('an engine with no session refuses to rebuild a referenced table (REBUILD_REFERENCED)', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-rebuild-ref-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-rebuild-ref-db-' });
    const engine2 = new SQLiteEngine('mig-ref', { path: dbDir2 });
    await engine2.connect();
    // Turso and D1 report no transactions; stand in for them here.
    const stateless = Object.create(engine2, {
      Capabilities: {
        value: { ...engine2.Capabilities, transactions: false },
      },
    });
    const Children = Entity('children', {
      id: Column.integer(),
      parentId: Column.integer(),
    }, {
      pk: ['id'],
      fk: {
        Parent: {
          model: 'Parents',
          on: { parentId: 'id' },
          onDelete: 'CASCADE',
        },
      },
    });
    const parents = (name: ReturnType<typeof Column.varchar>) =>
      Entity('parents', { id: Column.integer(), name }, { pk: ['id'] });
    try {
      const norm = normOn(stateless, SECRET);
      const v1 = norm.use(
        Schema('App', { Parents: parents(Column.varchar(200)), Children }),
      );
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Parents').insert({ id: 1, name: 'a' });
      await v1.repo('Children').insert({ id: 1, parentId: 1 });

      const v2 = norm.use(
        Schema('App', {
          Parents: parents(Column.varchar(200).encrypt()),
          Children,
        }),
      );
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const err = await asserts.assertRejects(
        () => m2.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'REBUILD_REFERENCED');
      asserts.assertEquals((await m2.status()).dbVersion, 1);
      asserts.assertEquals((await v1.repo('Children').find()).data.length, 1);
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('an engine with no session rebuilds a child after the unique index its new foreign key needs', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-late-rebuild-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-late-rebuild-db-' });
    const engine2 = new SQLiteEngine('mig-late-rebuild', { path: dbDir2 });
    await engine2.connect();
    // Turso and D1 report no transactions and keep foreign keys on.
    const stateless = Object.create(engine2, {
      Capabilities: {
        value: { ...engine2.Capabilities, transactions: false },
      },
    });
    // `Orders` sorts before `Users`, so pass 4 meets the child first.
    const Orders = Entity('orders', {
      id: Column.integer(),
      userCode: Column.varchar(10),
    }, {
      pk: ['id'],
      fk: { User: { model: 'Users', on: { userCode: 'code' } } },
    });
    const users = (unique: boolean) =>
      Entity('users', {
        id: Column.integer(),
        code: Column.varchar(10),
      }, { pk: ['id'], ...(unique ? { unique: { code: ['code'] } } : {}) });
    try {
      const norm = normOn(stateless, SECRET);
      const v1 = norm.use(Schema('App', { Orders, Users: users(false) }));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 1, code: 'u1' });
      await v1.repo('Orders').insert({ id: 1, userCode: 'u1' });

      const v2 = norm.use(Schema('App', { Orders, Users: users(true) }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      const plan = (await m2.plan())[0]!.queries;
      const rebuildAt = plan.findIndex((q) => 'kind' in q);
      const indexAt = plan.findIndex((q) =>
        !('kind' in q) && q.type === 'CREATE_INDEX'
      );
      asserts.assert(indexAt >= 0 && indexAt < rebuildAt);
      asserts.assertEquals((await m2.apply()).applied, [2]);
      asserts.assertEquals(
        (await engine2.execute({ sql: 'PRAGMA foreign_key_list(orders)' }))
          .data.map((r) => r.to),
        ['code'],
      );
      asserts.assertEquals((await v2.repo('Orders').find()).data.length, 1);
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('an engine with no session drops a parent table without deleting the child rows', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-drop-parent-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-drop-parent-db-' });
    const engine2 = new SQLiteEngine('mig-drop-parent', { path: dbDir2 });
    await engine2.connect();
    // Turso and D1 report no transactions; stand in for them here.
    const stateless = Object.create(engine2, {
      Capabilities: {
        value: { ...engine2.Capabilities, transactions: false },
      },
    });
    const Parents = Entity('parents', { id: Column.integer() }, { pk: ['id'] });
    const columns = { id: Column.integer(), parentId: Column.integer() };
    const Bound = Entity('children', columns, {
      pk: ['id'],
      fk: {
        Parent: {
          model: 'Parents',
          on: { parentId: 'id' },
          onDelete: 'CASCADE',
        },
      },
    });
    const Loose = Entity('children', columns, { pk: ['id'] });
    try {
      const norm = normOn(stateless, SECRET);
      const v1 = norm.use(Schema('App', { Parents, Children: Bound }));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Parents').insert({ id: 1 });
      await v1.repo('Children').insert([
        { id: 1, parentId: 1 },
        { id: 2, parentId: 1 },
      ]);

      const v2 = norm.use(Schema('App', { Children: Loose }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      await m2.apply({ allowDrop: true });
      asserts.assertEquals((await m2.status()).dbVersion, 2);
      asserts.assertEquals((await v2.repo('Children').find()).data.length, 2);
      asserts.assertEquals(
        (await engine2.execute({
          sql: "SELECT name FROM sqlite_master WHERE name = 'parents'",
        })).data,
        [],
      );
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  it('an engine with no session keeps a view working over a rebuilt table', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-view-rebuild-' });
    const dbDir2 = await makeTempDir({ prefix: 'norm-mig-view-rebuild-db-' });
    const engine2 = new SQLiteEngine('mig-view-rebuild', { path: dbDir2 });
    await engine2.connect();
    // Turso and D1 report no transactions; stand in for them here.
    const stateless = Object.create(engine2, {
      Capabilities: {
        value: { ...engine2.Capabilities, transactions: false },
      },
    });
    const users = (length: number) =>
      Entity('users', {
        id: Column.integer(),
        name: Column.varchar(length),
      }, { pk: ['id'] });
    const Names = Entity('user_names', { name: Column.varchar(80) }, {
      type: 'VIEW',
      query: {
        type: 'SELECT',
        table: 'users',
        columns: ['name'],
        projection: { '@name': true },
      },
    });
    try {
      const norm = normOn(stateless, SECRET);
      const v1 = norm.use(Schema('App', { Users: users(40), Names }));
      const m1 = new Migrator(v1, { dir });
      await m1.snapshot();
      await m1.apply();
      await v1.repo('Users').insert({ id: 1, name: 'Ada' });

      // A length change is a rebuild on SQLite.
      const v2 = norm.use(Schema('App', { Users: users(80), Names }));
      const m2 = new Migrator(v2, { dir });
      await m2.snapshot();
      await m2.apply();
      asserts.assertEquals(
        (await v2.repo('Names').find()).data,
        [{ name: 'Ada' }],
      );
    } finally {
      await engine2.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir2, { recursive: true });
    }
  });

  for (const tenant of [false, true]) {
    it(
      `an engine with no session copies a table with a key to itself parent first${
        tenant ? ', by a primary key of two columns' : ''
      }`,
      async () => {
        const dir = await makeTempDir({ prefix: 'norm-mig-self-fk-' });
        const dbDir2 = await makeTempDir({ prefix: 'norm-mig-self-fk-db-' });
        const engine2 = new SQLiteEngine('mig-self-fk', { path: dbDir2 });
        await engine2.connect();
        // Turso and D1 report no transactions; stand in for them here.
        const stateless = Object.create(engine2, {
          Capabilities: {
            value: { ...engine2.Capabilities, transactions: false },
          },
        });
        const nodes = (encrypt: boolean) =>
          Entity('nodes', {
            Tenant: Column.integer(),
            Id: Column.integer(),
            ParentId: Column.integer().nullable(),
            Note: encrypt ? Column.varchar(20).encrypt() : Column.varchar(20),
          }, {
            pk: tenant ? ['Tenant', 'Id'] : ['Id'],
            fk: {
              Parent: {
                model: 'Nodes',
                on: tenant
                  ? { Tenant: 'Tenant', ParentId: 'Id' }
                  : { ParentId: 'Id' },
              },
            },
          });
        // 1 → 2 → 3, then 4 ⇄ 5, then 6 → 6. The copy writes one row per
        // page, and each page is one INSERT the server checks.
        const ROWS = [[1, 2], [2, 3], [3, null], [4, 5], [5, 4], [6, 6]];
        const norm = normOn(stateless, SECRET);
        const open = (encrypt: boolean) =>
          norm.use(Schema('App', { Nodes: nodes(encrypt) }));
        const check = async (encrypt: boolean) => {
          const rows = await open(encrypt).repo('Nodes').find({}, {
            orderBy: { '@Id': 'ASC' },
          });
          asserts.assertEquals(
            rows.data.map((r) => [r.Id, r.ParentId, r.Note]),
            ROWS.map(([id, parent]) => [id, parent, `n${id}`]),
          );
          asserts.assertEquals(
            (await engine2.execute({ sql: 'PRAGMA foreign_key_check' })).data,
            [],
          );
          await asserts.assertRejects(() =>
            open(encrypt).repo('Nodes').insert({
              Tenant: 1,
              Id: 9,
              ParentId: 99,
              Note: 'x',
            })
          );
        };
        try {
          const m1 = new Migrator(open(false), { dir, rebuildChunkSize: 1 });
          await m1.snapshot();
          await m1.apply();
          for (const [id] of ROWS) {
            await open(false).repo('Nodes').insert({
              Tenant: 1,
              Id: id!,
              ParentId: null,
              Note: `n${id}`,
            });
          }
          for (const [id, parent] of ROWS) {
            await engine2.execute({
              sql:
                `UPDATE "nodes" SET "ParentId" = ${parent} WHERE "Id" = ${id}`,
            });
          }
          await check(false);

          const m2 = new Migrator(open(true), { dir, rebuildChunkSize: 1 });
          await m2.snapshot();
          await m2.apply();
          await check(true);
          await m2.rollback();
          await check(false);
        } finally {
          await engine2.disconnect();
          await removeDir(dir, { recursive: true });
          await removeDir(dbDir2, { recursive: true });
        }
      },
    );
  }

  it('table rename via STABLE KEY: RENAME TO + index re-name; blocked drops refuse apply', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-tblrename-' });
    const dbDir4 = await makeTempDir({ prefix: 'norm-mig-tblrename-db-' });
    const engine4 = new SQLiteEngine('mig-tr', { path: dbDir4 });
    await engine4.connect();
    try {
      const norm = normOn(engine4, SECRET);
      const V1 = Entity('folks', {
        id: Column.integer(),
        tag: Column.varchar(20).nullable(),
      }, { pk: ['id'], index: { byTag: ['tag'] } });
      const m1 = new Migrator(norm.use(Schema('A', { Folks: V1 })), { dir });
      await m1.snapshot();
      await m1.apply();
      const db1 = norm.use(Schema('A', { Folks: V1 }));
      await db1.repo('Folks').insert({ id: 1, tag: 'keep' });

      // SAME entity key, new physical name — no hint needed: the key
      // IS identity, so this diffs as a RENAME, and the table-name-
      // embedding index is re-created under the new name.
      const V2 = Entity('people', {
        id: Column.integer(),
        tag: Column.varchar(20).nullable(),
      }, { pk: ['id'], index: { byTag: ['tag'] } });
      const db2 = norm.use(Schema('A', { Folks: V2 }));
      const m2 = new Migrator(db2, { dir });
      await m2.snapshot();
      const [step] = await m2.plan();
      const types = ddlTypes(step!.queries);
      asserts.assertEquals(types.includes('ALTER_TABLE'), true);
      const names = step!.queries.map((q) =>
        (q as unknown as { index?: string }).index
      );
      asserts.assertEquals(names.includes('ix_folks_byTag'), true); // drop old
      asserts.assertEquals(names.includes('ix_people_byTag'), true); // new
      await m2.apply();
      const row = await db2.repo('Folks').getByPK({ id: 1 });
      asserts.assertEquals(row.data?.tag, 'keep'); // data survived

      // Forgotten rename (drop without hint): apply now REFUSES
      // instead of recording the version with the drop skipped.
      const V3 = Entity('people', {
        id: Column.integer(),
        label: Column.varchar(20).nullable(), // tag gone, no hint
      }, { pk: ['id'], index: { byTag: ['label'] } });
      const m3 = new Migrator(norm.use(Schema('A', { Folks: V3 })), { dir });
      await m3.snapshot();
      const err = await asserts.assertRejects(
        () => m3.apply(),
        NormMigrationError,
      );
      asserts.assertStringIncludes(err.message, 'drops are blocked');
      asserts.assertEquals((await m3.status()).dbVersion, 2); // NOT recorded
      await m3.apply({ allowDrop: true }); // explicit opt-in works
    } finally {
      await engine4.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir4, { recursive: true });
    }
  });

  it('a renamed table takes its FK constraints to the new name, so a later drop finds them', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const Owners = Entity('owners', { id: Column.integer() }, { pk: ['id'] });
    const pets = (name: string, linked = true) =>
      Entity(name, { id: Column.integer(), ownerId: Column.integer() }, {
        pk: ['id'],
        ...(linked
          ? { fk: { Owner: { model: 'Owners', on: { ownerId: 'id' } } } }
          : {}),
      });
    const v1 = buildSnapshot({ Owners, Pets: pets('pets') }, ts);
    const v2 = buildSnapshot({ Owners, Pets: pets('animals') }, ts);
    const v3 = buildSnapshot({ Owners, Pets: pets('animals', false) }, ts);

    asserts.assertEquals(
      diffSnapshots(v1, v2, { dialect: 'postgres' }).actions,
      [
        {
          type: 'ALTER_TABLE',
          table: 'pets',
          dropForeignKeys: ['fk_pets_Owner'],
        },
        { type: 'ALTER_TABLE', table: 'pets', renameTo: 'animals' },
        {
          type: 'ALTER_TABLE',
          table: 'animals',
          addForeignKeys: {
            fk_animals_Owner: {
              columns: ['ownerId'],
              references: { table: 'owners', columns: ['id'] },
            },
          },
        },
      ],
    );
    asserts.assertEquals(
      diffSnapshots(v2, v3, { dialect: 'postgres' }).actions,
      [{
        type: 'ALTER_TABLE',
        table: 'animals',
        dropForeignKeys: ['fk_animals_Owner'],
      }],
    );
    // Without in-place constraint ALTER the rename stays a plain rename.
    asserts.assertEquals(
      diffSnapshots(v1, v2, { dialect: 'sqlite', inPlaceAlter: false })
        .actions,
      [{ type: 'ALTER_TABLE', table: 'pets', renameTo: 'animals' }],
    );
  });

  it('crypto-marker flip REBUILDS: email decrypted to plaintext, data survives', async () => {
    const PlainEmail = Entity('users', {
      id: Column.integer(),
      email: Column.varchar(255), // encrypt+hash REMOVED
      password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
      fullName: Column.varchar(120).nullable(),
      bio: Column.text().nullable(),
    }, {
      pk: ['id'],
      index: { byName: ['fullName'] },
    });
    const dir = await makeTempDir({ prefix: 'norm-mig-crypto-' });
    const dbDir3 = await makeTempDir({ prefix: 'norm-mig-crypto-db-' });
    const engine3 = new SQLiteEngine('mig-cr', { path: dbDir3 });
    await engine3.connect();
    try {
      const norm = normOn(engine3, SECRET);
      const dbV2 = norm.use(Schema('App', { Users: UsersV2 }));
      const v2 = new Migrator(dbV2, { dir });
      await v2.snapshot();
      await v2.apply();
      await dbV2.repo('Users').insert({
        id: 9,
        email: 'Secret@Test.dev',
        password: 'hunter2boat',
        fullName: 'Decrypt Me',
      });
      // 7 filler rows + rebuildChunkSize 3 push the copy across
      // MULTIPLE chunks — the transform must page, not slurp. (Small
      // numbers: every encrypted cell costs a full PBKDF2.)
      await dbV2.repo('Users').insert(
        Array.from({ length: 7 }, (_, i) => ({
          id: 100 + i,
          email: `U${i}@Filler.dev`,
          password: 'hunter2boat',
          fullName: `Filler ${i}`,
        })),
      );

      const dbPlain = norm.use(Schema('App', { Users: PlainEmail }));
      const mig = new Migrator(dbPlain, { dir, rebuildChunkSize: 3 });
      await mig.snapshot();
      // The flip is a TRANSFORMING rebuild (per-row decrypt), and the
      // dropped `email_hash` sibling + unique index stay drop-gated.
      const [step] = await mig.plan();
      asserts.assertEquals(step!.blockedDrops, ['Users.email_hash']);
      await asserts.assertRejects(() => mig.apply(), NormMigrationError);
      const applied = await mig.apply({ allowDrop: true });
      asserts.assertEquals(applied.applied, [2]);

      // ALL 505 rows survived the chunked copy — none dropped or
      // duplicated at the page boundary.
      const total = await dbPlain.repo('Users').count();
      asserts.assertEquals(total.count, 8);
      // Email is REALLY plaintext at rest now: the plain repo (no
      // decrypt marker) reads it verbatim, lowercased from v2's
      // beforeWrite at insert time.
      const rows = await dbPlain.repo('Users').find({ '@id': 9 } as never);
      asserts.assertEquals(rows.data.length, 1);
      asserts.assertEquals(rows.data[0]!.email, 'secret@test.dev');
      // Both sides of the chunk boundary decrypted correctly.
      const first = await dbPlain.repo('Users').getByPK({ id: 100 });
      asserts.assertEquals(first.data?.email, 'u0@filler.dev');
      const last = await dbPlain.repo('Users').getByPK({ id: 106 });
      asserts.assertEquals(last.data?.email, 'u6@filler.dev');
      // Copied-verbatim digest column still answers hashed filters.
      const found = await dbPlain.repo('Users').findOne({
        '@password': 'hunter2boat',
      } as never);
      asserts.assertEquals(found.data?.id, 9);

      // Rollback reverses the flip through the SAME rebuild engine:
      // plaintext → encrypted, and the dropped `email_hash` sibling
      // is re-added AND backfilled from the plaintext.
      const back = await mig.rollback({ to: 1 });
      asserts.assertEquals(back.reverted, [2]);
      const ada = await dbV2.repo('Users').getByPK({ id: 9 });
      asserts.assertEquals(ada.data?.email, 'secret@test.dev'); // decrypts
      const byEmail = await dbV2.repo('Users').findOne({
        '@email': 'secret@test.dev',
      } as never);
      asserts.assertEquals(byEmail.data?.id, 9); // sibling digest is LIVE
      // Sibling backfill crossed the chunk boundary too.
      const lastBack = await dbV2.repo('Users').findOne({
        '@email': 'u6@filler.dev',
      } as never);
      asserts.assertEquals(lastBack.data?.id, 106);
    } finally {
      await engine3.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir3, { recursive: true });
    }
  });

  it('apply()/rollback() DISARM the version transaction timeout; the knob re-imposes a ceiling (regression)', async () => {
    // The atomic apply wraps a whole version — all its DDL plus the
    // chunked crypto REBUILD copy — in ONE ex.transaction(). With no
    // options the driver's request-scale transactionTimeout (120s) would
    // auto-roll-back a long rebuild mid-copy, so a large migration could
    // NEVER apply. The version transaction must open with the auto-
    // rollback timer DISARMED (timeout 0) by default; transactionTimeoutMs
    // re-imposes a ceiling.
    const dir = await makeTempDir({ prefix: 'norm-mig-txto-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-txto-db-' });
    const engine = new SQLiteEngine('mig-txto', { path: dbDir });
    // Capture the options every version transaction is opened with.
    const txTimeouts: unknown[] = [];
    const origTx = engine.transaction.bind(engine);
    // deno-lint-ignore no-explicit-any
    (engine as any).transaction = (arg1: any, arg2: any) => {
      if (typeof arg1 === 'function') txTimeouts.push(arg2?.timeout);
      return origTx(arg1, arg2);
    };
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      // The version ran in a transaction, and every one disarmed the timer.
      asserts.assertNotEquals(txTimeouts.length, 0);
      for (const t of txTimeouts) asserts.assertEquals(t, 0);

      // An EXPLICIT 0 — the value the JSDoc and NORM-Migrations.md both
      // hand users — must mean exactly what omitting it means. Matching
      // only `undefined` sent 0 through the `Math.max(1, …)` clamp and
      // armed a ONE-SECOND auto-rollback, killing every version whose
      // DDL ran past a second (and every retry identically).
      txTimeouts.length = 0;
      const migZero = new Migrator(db, { dir, transactionTimeoutMs: 0 });
      await migZero.apply(); // nothing pending; re-run is a no-op…
      const migZero2 = new Migrator(db, { dir, transactionTimeoutMs: 0 });
      await migZero2.rollback({ to: 0 });
      asserts.assertNotEquals(txTimeouts.length, 0);
      for (const t of txTimeouts) asserts.assertEquals(t, 0);
      // Negative / non-finite are the same defect class: disarmed, never
      // clamped up to 1s.
      txTimeouts.length = 0;
      const migNeg = new Migrator(db, { dir, transactionTimeoutMs: -5_000 });
      await migNeg.apply();
      asserts.assertNotEquals(txTimeouts.length, 0);
      for (const t of txTimeouts) asserts.assertEquals(t, 0);

      // The knob forwards a ceiling (ms → whole seconds).
      txTimeouts.length = 0;
      const dbV2 = norm.use(Schema('App', { Users: UsersV2 }));
      const migCeil = new Migrator(dbV2, { dir, transactionTimeoutMs: 5_000 });
      await migCeil.snapshot();
      await migCeil.apply();
      asserts.assertNotEquals(txTimeouts.length, 0);
      for (const t of txTimeouts) asserts.assertEquals(t, 5);

      // A sub-second positive value still floors at the driver's unit.
      txTimeouts.length = 0;
      const migSub = new Migrator(dbV2, { dir, transactionTimeoutMs: 250 });
      await migSub.rollback({ to: 1 });
      asserts.assertNotEquals(txTimeouts.length, 0);
      for (const t of txTimeouts) asserts.assertEquals(t, 1);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('a long single step re-stamps the file lock mid-step, not only between versions (regression)', async () => {
    // The lock's stale TTL is refreshed by touch(). Before the fix it was
    // touched ONLY between versions, so a version whose chunked rebuild
    // ran past the TTL looked abandoned — and on advisory-lock-less
    // engines (Mongo/SQLite) the file lock is the ONLY guard, so a
    // contender could reclaim it and run the same version concurrently. A
    // chunked rebuild copy must now touch the lock PER CHUNK.
    const PlainEmail = Entity('users', {
      id: Column.integer(),
      email: Column.varchar(255), // encrypt+hash REMOVED → transforming rebuild
      password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
      fullName: Column.varchar(120).nullable(),
      bio: Column.text().nullable(),
    }, {
      pk: ['id'],
      index: { byName: ['fullName'] },
    });
    const dir = await makeTempDir({ prefix: 'norm-mig-touch-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-touch-db-' });
    const engine = new SQLiteEngine('mig-touch', { path: dbDir });
    await engine.connect();
    const origTouch = FileLock.prototype.touch;
    let touches = 0;
    try {
      const norm = normOn(engine, SECRET);
      const dbV2 = norm.use(Schema('App', { Users: UsersV2 }));
      const v2 = new Migrator(dbV2, { dir });
      await v2.snapshot();
      await v2.apply();
      // 8 rows with rebuildChunkSize 3 → the copy pages across 3 chunks.
      await dbV2.repo('Users').insert(
        Array.from({ length: 8 }, (_, i) => ({
          id: 100 + i,
          email: `U${i}@Filler.dev`,
          password: 'hunter2boat',
          fullName: `Filler ${i}`,
        })),
      );

      const dbPlain = norm.use(Schema('App', { Users: PlainEmail }));
      const mig = new Migrator(dbPlain, { dir, rebuildChunkSize: 3 });
      await mig.snapshot();

      // Count every touch() during the transforming-rebuild apply.
      // deno-lint-ignore no-explicit-any
      FileLock.prototype.touch = function (this: any) {
        touches++;
        return origTouch.call(this);
      };
      const applied = await mig.apply({ allowDrop: true });
      asserts.assertEquals(applied.applied, [2]);
      // A single-version apply touches ONCE between versions; the chunked
      // rebuild adds a touch per chunk, so the total must exceed one.
      asserts.assert(
        touches > 1,
        `expected mid-step lock touches during the rebuild, got ${touches}`,
      );
    } finally {
      FileLock.prototype.touch = origTouch;
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('a chunked rebuild under a TableLock does not stall on its own transaction (regression)', async () => {
    // A `source:` Migrator on SQLite locks with a TableLock. Its per-chunk
    // touch() used to write OUTSIDE the open migration transaction, which
    // on SQLite waits for that very transaction: the rebuild stalled for
    // minutes. The touch must now run inside the transaction.
    const PlainEmail = Entity('users', {
      id: Column.integer(),
      email: Column.varchar(255), // encrypt+hash REMOVED → transforming rebuild
      password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
      fullName: Column.varchar(120).nullable(),
      bio: Column.text().nullable(),
    }, {
      pk: ['id'],
      index: { byName: ['fullName'] },
    });
    const dir = await makeTempDir({ prefix: 'norm-mig-tlock-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-tlock-db-' });
    const engine = new SQLiteEngine('mig-tlock', { path: dbDir });
    await engine.connect();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const norm = normOn(engine, SECRET);
      const dbV2 = norm.use(Schema('App', { Users: UsersV2 }));
      await new Migrator(dbV2, { dir }).snapshot();
      await new Migrator(dbV2, { source: dirSource(dir) }).apply();
      await dbV2.repo('Users').insert(
        Array.from({ length: 4 }, (_, i) => ({
          id: 100 + i,
          email: `U${i}@Filler.dev`,
          password: 'hunter2boat',
          fullName: `Filler ${i}`,
        })),
      );
      const dbPlain = norm.use(Schema('App', { Users: PlainEmail }));
      await new Migrator(dbPlain, { dir }).snapshot();
      const mig = new Migrator(dbPlain, {
        source: dirSource(dir),
        rebuildChunkSize: 2,
      });
      const stalled = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('rebuild stalled on its TableLock touch')),
          10_000,
        );
      });
      const applied = await Promise.race([
        mig.apply({ allowDrop: true }),
        stalled,
      ]);
      asserts.assertEquals(applied.applied, [2]);
      asserts.assertEquals((await dbPlain.repo('Users').count()).count, 4);
    } finally {
      clearTimeout(timer);
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('with renderSql: apply verifies the artifact — tamper refused, renderPlans repairs', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-artifact-' });
    const dbDir5 = await makeTempDir({ prefix: 'norm-mig-artifact-db-' });
    const engine5 = new SQLiteEngine('mig-art', { path: dbDir5 });
    await engine5.connect();
    try {
      const norm = normOn(engine5, SECRET);
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      // renderSql: true → the review gate is on (artifacts written + verified).
      const mig = new Migrator(db, { dir, renderSql: true });
      await mig.snapshot();

      // Tamper: the reviewed artifact no longer matches the plan → refused.
      const artifact = `${dir}/0001.sqlite.sql`;
      const original = await readTextFile(artifact);
      await writeTextFile(
        artifact,
        original.replace(/-- plan-hash: \S+/, '-- plan-hash: deadbeef'),
      );
      const err = await asserts.assertRejects(
        () => mig.apply(),
        NormMigrationError,
      );
      asserts.assertStringIncludes(err.message, 'does not match');
      asserts.assertEquals((await mig.status()).dbVersion, 0); // nothing ran

      // renderPlans() regenerates the correct artifact; apply proceeds.
      const rendered = await mig.renderPlans();
      asserts.assertEquals(rendered[0]!.version, 1);
      asserts.assertEquals(rendered[0]!.files.length, 3);
      const r = await mig.apply();
      asserts.assertEquals(r.applied, [1]);
    } finally {
      await engine5.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir5, { recursive: true });
    }
  });

  it('SQL is opt-in: apply runs straight from the JSON when no artifacts exist', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-nosql-' });
    const dbDir7 = await makeTempDir({ prefix: 'norm-mig-nosql-db-' });
    const engine7 = new SQLiteEngine('mig-nosql', { path: dbDir7 });
    await engine7.connect();
    try {
      const db = normOn(engine7, SECRET)
        .use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir }); // renderSql default off → JSON only
      await mig.snapshot();

      // No `.sql` artifact was written…
      await asserts.assertRejects(
        () => readTextFile(`${dir}/0001.sqlite.sql`),
      );
      // …yet apply executes the freshly-computed plan from the JSON snapshot.
      const r = await mig.apply();
      asserts.assertEquals(r.applied, [1]);
      asserts.assertEquals((await mig.status()).dbVersion, 1);
    } finally {
      await engine7.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir7, { recursive: true });
    }
  });

  it('digest algorithm changes still throw at diff time — one-way', () => {
    const ts = '2026-01-01T00:00:00.000Z';
    const before = buildSnapshot({
      U: Entity('u', {
        id: Column.integer(),
        pw: Column.hash('SHA-256'),
      }, { pk: ['id'] }),
    }, ts);
    const after = buildSnapshot({
      U: Entity('u', {
        id: Column.integer(),
        pw: Column.hash('SHA-512'),
      }, { pk: ['id'] }),
    }, ts);
    const err = asserts.assertThrows(
      () => diffSnapshots(before, after),
      NormMigrationError,
    );
    asserts.assertStringIncludes(err.message, 'one-way');
  });
});

// ── FileLock (single-machine mutex) ──────────────────────────────────
describe('norm.migrations FileLock', () => {
  const LOCK = 'migrator.lock';

  it('acquire writes the token, release removes it, re-acquire works', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-' });
    try {
      const lock = new FileLock(dir);
      await lock.acquire();
      // The read-back settled on OUR token (lines 47-57).
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
      const token = await readTextFile(`${dir}/${LOCK}`);
      asserts.assertEquals(token.length > 0, true);

      await lock.release();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);

      // Re-acquire on the same lock instance succeeds.
      await lock.acquire();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
      await lock.release();
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('a held lock makes a second contender time out (LOCK_TIMEOUT)', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-to-' });
    try {
      const held = new FileLock(dir);
      await held.acquire();
      const other = new FileLock(dir);
      const err = await asserts.assertRejects(
        () => other.acquire(60),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertStringIncludes(err.message, 'within 60ms');
      await held.release();
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('release only deletes OUR lock — a non-holder leaves it alone', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-hold-' });
    try {
      const holder = new FileLock(dir);
      await holder.acquire();
      // Never acquired ⇒ release is a no-op; must not delete the file.
      const bystander = new FileLock(dir);
      await bystander.release();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
      await holder.release();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('concurrent acquires: the read-back window admits exactly one', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-race-' });
    try {
      const a = new FileLock(dir);
      const b = new FileLock(dir);
      const settled = await Promise.allSettled([
        a.acquire(400),
        b.acquire(400),
      ]);
      const won = settled.filter((r) => r.status === 'fulfilled').length;
      asserts.assertEquals(won, 1); // mutual exclusion held
      // The winner still holds the file; release both (the loser's is a
      // no-op).
      await Promise.all([a.release(), b.release()]);
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

// ── Cheap error branches ─────────────────────────────────────────────
describe('norm.migrations (error branches)', () => {
  it('plan/status/rollback fail loudly when an applied snapshot file is gone', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-gone-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-gone-db-' });
    const engine = new SQLiteEngine('mig-gone', { path: dbDir });
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      // The applied snapshot file vanishes (edited history / bad restore).
      await deleteFile(`${dir}/0001.json`);

      // Fresh migrators so the in-run memo can't mask the deletion.
      const planErr = await asserts.assertRejects(
        () => new Migrator(db, { dir }).plan(),
        NormMigrationError,
      );
      asserts.assertEquals(planErr.code, 'MISSING_SNAPSHOT');

      const st = await new Migrator(db, { dir }).status();
      asserts.assertEquals(st.hashOk, false); // applied file gone

      const rbErr = await asserts.assertRejects(
        () => new Migrator(db, { dir }).rollback({ to: 0 }),
        NormMigrationError,
      );
      asserts.assertEquals(rbErr.code, 'MISSING_SNAPSHOT');
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('a transforming rebuild without a secret refuses (MISSING_SECRET)', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-nosecret-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-nosecret-db-' });
    const engine = new SQLiteEngine('mig-nosecret', { path: dbDir });
    await engine.connect();
    try {
      // v1: encrypted email, WITH a secret — write one row at rest.
      const normEnc = normOn(engine, SECRET);
      const dbEnc = normEnc.use(Schema('App', { Users: UsersV1 }));
      const migEnc = new Migrator(dbEnc, { dir });
      await migEnc.snapshot();
      await migEnc.apply();
      await dbEnc.repo('Users').insert({
        id: 1,
        email: 'a@b.dev',
        password: 'hunter2boat',
        displayName: 'A',
      });

      // v2: email encrypt() REMOVED (a per-row decrypt rebuild), but the
      // Norm has NO secret — the rebuild can't recover the plaintext.
      const PlainEmail = Entity('users', {
        id: Column.integer(),
        email: Column.varchar(255), // encrypt+hash dropped
        password: Column.hash('SHA-256').guard(Guardian.string().minLength(8)),
        displayName: Column.varchar(120).nullable(),
      }, { pk: ['id'], index: { byName: ['displayName'] } });
      const normPlain = normOn(engine); // no secret
      const dbPlain = normPlain.use(Schema('App', { Users: PlainEmail }));
      const migPlain = new Migrator(dbPlain, { dir });
      await migPlain.snapshot();
      const err = await asserts.assertRejects(
        () => migPlain.apply({ allowDrop: true }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'MISSING_SECRET');
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('renaming a VIEW is refused at diff time (UNSUPPORTED_RENAME)', () => {
    const view = (name: string, renamedFrom?: string): SnapEntity => ({
      kind: 'VIEW',
      name,
      columns: { id: { type: 'INTEGER' } },
      query: { type: 'SELECT', table: 'base' },
      ...(renamedFrom !== undefined ? { renamedFrom } : {}),
    });
    const before: MigrationSnapshot = {
      format: 1,
      generatedAt: '',
      hash: 'h1',
      entities: { VOld: view('v_old') },
    };
    // The new view is keyed differently and hints at the old physical
    // name → the diff detects a VIEW rename, which it cannot emit.
    const after: MigrationSnapshot = {
      format: 1,
      generatedAt: '',
      hash: 'h2',
      entities: { VNew: view('v_new', 'v_old') },
    };
    const err = asserts.assertThrows(
      () => diffSnapshots(before, after),
      NormMigrationError,
    );
    asserts.assertEquals(err.code, 'UNSUPPORTED_RENAME');
    asserts.assertStringIncludes(err.message, 'not supported on views');
  });
});

// ── Drift: the hash is recomputed from the snapshot's content ────────
describe('norm.migrations drift check recomputes the hash', () => {
  const Events = Entity('events', {
    id: Column.integer(),
    at: Column.varchar(32),
  }, { pk: ['id'] });
  /** A VIEW whose filter holds a `Date` — a Date and its JSON form (an
   * ISO string) are different values to a hash taken in memory. */
  const Recent = Entity('recent_events', { id: Column.integer() }, {
    type: 'VIEW',
    query: {
      type: 'SELECT',
      table: 'events',
      columns: ['id', 'at'],
      projection: { '@id': true },
      where: { '@at': { $gt: new Date('2026-01-01T00:00:00.000Z') } },
    },
  });
  /** What 1.15 and earlier wrote as the hash of `{ Events, Recent }`:
   * taken over the in-memory snapshot, the Date hashed as `{}`. */
  const DATE_VIEW_HASH_PRE_JSON_FORM = 'e41423c78efe2b47';

  async function withDb(
    tag: string,
    run: (norm: Norm, dir: string) => Promise<void>,
  ): Promise<void> {
    const dir = await makeTempDir({ prefix: `norm-mig-${tag}-` });
    const dbDir = await makeTempDir({ prefix: `norm-mig-${tag}-db-` });
    const engine = new SQLiteEngine(`mig-${tag}`, { path: dbDir });
    await engine.connect();
    try {
      await run(normOn(engine, SECRET), dir);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  }
  const hashOk = async (db: object, dir: string): Promise<boolean> =>
    (await new Migrator(db, { dir }).status()).hashOk;

  it('a schema with no Date or undefined in a view query hashes as it always has', () => {
    const Posts = Entity('posts', {
      id: Column.integer(),
      userId: Column.integer(),
      title: Column.varchar(200).renamedFrom('heading'),
      price: Column.decimal(10, 2).nullable(),
    }, {
      pk: ['id'],
      dbSchema: 'blog',
      fk: {
        Author: { model: 'Users', on: { userId: 'id' }, onDelete: 'CASCADE' },
      },
      index: { byTitle: ['title'] },
    });
    const Titles = Entity('post_titles', { title: Column.varchar(200) }, {
      type: 'VIEW',
      materialized: true,
      query: {
        type: 'SELECT',
        table: 'posts',
        columns: ['title', 'price'],
        projection: { '@title': true },
        where: { '@price': { $gt: 10 } },
      },
    });
    const snap = buildSnapshot(
      { Users: UsersV1, Posts, Titles },
      '2026-01-01T00:00:00.000Z',
    );
    // Pinned from the 1.15.1 hash function: snapshots already on disk
    // and in _norm_migrations must keep verifying.
    asserts.assertEquals(snap.hash, 'fa74bc2f95fbec41');
  });

  it('rollback() refuses a snapshot its reverse diff reads that drifted, and reverts nothing', async () => {
    // The applied head, then the version the rollback goes back to.
    for (const edited of [2, 1]) {
      await withDb(`rollback-drift-${edited}`, async (norm, dir) => {
        await new Migrator(norm.use(Schema('App', { Users: UsersV1 })), {
          dir,
        }).snapshot();
        const db = norm.use(Schema('App', { Users: UsersV2 }));
        const mig = new Migrator(db, { dir });
        await mig.snapshot();
        await mig.apply();
        const path = `${dir}/000${edited}.json`;
        const snap = JSON.parse(await readTextFile(path)) as MigrationSnapshot;
        (snap.entities.Users as unknown as Record<string, unknown>).note = 1;
        await writeTextFile(path, JSON.stringify(snap, null, 2));

        const err = await asserts.assertRejects(
          () => new Migrator(db, { dir }).rollback(),
          NormMigrationError,
        );
        asserts.assertEquals(err.code, 'DRIFT');
        asserts.assertStringIncludes(err.message, `snapshot ${edited} `);
        asserts.assertEquals((await mig.history()).map((h) => h.version), [
          2,
          1,
        ]);
      });
    }
  });

  it('rollback() reads the applied head after it takes its locks', async () => {
    await withDb('rollback-race', async (norm, dir) => {
      const table = (name: string) =>
        Entity(name, { id: Column.integer() }, { pk: ['id'] });
      const v1 = norm.use(Schema('App', { One: table('one') }));
      const v2 = norm.use(
        Schema('App', { One: table('one'), Two: table('two') }),
      );
      const v3 = norm.use(Schema('App', {
        One: table('one'),
        Two: table('two'),
        Three: table('three'),
      }));
      for (const db of [v1, v2]) {
        await new Migrator(db, { dir }).snapshot();
        await new Migrator(db, { dir }).apply();
      }
      await new Migrator(v3, { dir }).snapshot();
      // Another migrator applies v3 while this rollback waits for its lock.
      let raced = false;
      const lock: MigrationLock = {
        acquire: async () => {
          if (raced) return;
          raced = true;
          await new Migrator(v3, { dir }).apply();
        },
        touch: () => Promise.resolve(true),
        release: () => Promise.resolve(),
      };
      const mig = new Migrator(v3, { source: dirSource(dir), lock });
      asserts.assertEquals((await mig.rollback()).reverted, [3]);
      asserts.assertEquals((await mig.history()).map((h) => h.version), [
        2,
        1,
      ]);
    });
  });

  it('rollback() refuses a target whose snapshot is missing, and drops nothing', async () => {
    await withDb('rollback-target', async (norm, dir) => {
      const table = (name: string) =>
        Entity(name, { id: Column.integer() }, { pk: ['id'] });
      const entities: Record<string, ReturnType<typeof table>> = {};
      let db!: object;
      for (const name of ['one', 'two', 'three']) {
        entities[name] = table(name);
        db = norm.use(Schema('App', { ...entities }));
        await new Migrator(db, { dir }).snapshot();
      }
      await new Migrator(db, { dir }).apply();
      const tables = async () =>
        (await runtimeOf(db).executor.raw(
          `SELECT name FROM sqlite_master WHERE type = 'table' ` +
            `AND name IN ('one', 'two', 'three') ORDER BY name`,
        )).data.map((r) => r.name);
      const before = await tables();

      for (const [missing, to] of [[2, 2], [1, 1]] as const) {
        await deleteFile(`${dir}/000${missing}.json`);
        const err = await asserts.assertRejects(
          () => new Migrator(db, { dir }).rollback({ to }),
          NormMigrationError,
        );
        asserts.assertEquals([err.code, err.context.version], [
          'MISSING_SNAPSHOT',
          to,
        ]);
        asserts.assertEquals(await tables(), before);
        asserts.assertEquals(
          (await new Migrator(db, { dir }).history()).map((h) => h.version),
          [3, 2, 1],
        );
      }
    });
  });

  it('an edited applied snapshot is drift and apply() refuses', async () => {
    await withDb('edited', async (norm, dir) => {
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      asserts.assertEquals(await hashOk(db, dir), true);

      // Edit the content, leave the file's `hash` field alone.
      const path = `${dir}/0001.json`;
      const original = await readTextFile(path);
      const edited = JSON.parse(original) as MigrationSnapshot;
      (edited.entities.Users!.columns.displayName as { length: number })
        .length = 60;
      await writeTextFile(path, JSON.stringify(edited, null, 2));

      asserts.assertEquals(await hashOk(db, dir), false);
      const err = await asserts.assertRejects(
        () => new Migrator(db, { dir }).apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'DRIFT');
      asserts.assertStringIncludes(err.message, 'was the file edited?');
      const dry = await asserts.assertRejects(
        () => new Migrator(db, { dir }).apply({ dryRun: true }),
        NormMigrationError,
      );
      asserts.assertEquals(dry.code, 'DRIFT');

      // A file that agrees with itself but not with the database is
      // told apart from an edit.
      await writeTextFile(
        path,
        JSON.stringify({ ...edited, hash: snapshotHash(edited.entities) }),
      );
      const replaced = await asserts.assertRejects(
        () => new Migrator(db, { dir }).apply(),
        NormMigrationError,
      );
      asserts.assertEquals(replaced.code, 'DRIFT');
      asserts.assertStringIncludes(replaced.message, 'disagree');

      await writeTextFile(path, original);
      asserts.assertEquals(await hashOk(db, dir), true);
    });
  });

  it('an edited pending snapshot is refused before any statement runs and listed by status()', async () => {
    await withDb('pending', async (norm, dir) => {
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      await new Migrator(db, { dir }).snapshot();
      await new Migrator(db, { dir }).apply();
      const next = norm.use(Schema('App', { Users: UsersV1, Events }));
      await new Migrator(next, { dir }).snapshot();

      // Edit the pending content, leave the file's `hash` field alone.
      const path = `${dir}/0002.json`;
      const original = await readTextFile(path);
      const edited = JSON.parse(original) as MigrationSnapshot;
      (edited.entities.Events!.columns.at as { length: number }).length = 64;
      await writeTextFile(path, JSON.stringify(edited, null, 2));

      for (const opts of [{}, { dryRun: true }]) {
        const err = await asserts.assertRejects(
          () => new Migrator(next, { dir }).apply(opts),
          NormMigrationError,
        );
        asserts.assertEquals(err.code, 'DRIFT');
        asserts.assertStringIncludes(
          err.message,
          'Pending snapshot 2 no longer matches its own hash',
        );
      }
      const tables = await db.raw(
        `SELECT name FROM sqlite_master WHERE name = 'events'`,
      );
      asserts.assertEquals(tables.data, []);
      asserts.assertEquals(await new Migrator(next, { dir }).status(), {
        dbVersion: 1,
        fsVersion: 2,
        pending: [2],
        hashOk: true,
        editedPending: [2],
      });

      await writeTextFile(path, original);
      asserts.assertEquals(
        (await new Migrator(next, { dir }).status()).editedPending,
        [],
      );
      asserts.assertEquals(
        (await new Migrator(next, { dir }).apply()).applied,
        [2],
      );
    });
  });

  it('one long-lived Migrator sees a snapshot edited after its last call', async () => {
    await withDb('longlived', async (norm, dir) => {
      const db = norm.use(Schema('App', { Users: UsersV1, Events }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      asserts.assertEquals((await mig.status()).hashOk, true);

      const path = `${dir}/0001.json`;
      const edited = JSON.parse(await readTextFile(path)) as MigrationSnapshot;
      (edited.entities.Events!.columns.at as { length: number }).length = 64;
      await writeTextFile(path, JSON.stringify(edited, null, 2));

      asserts.assertEquals((await mig.status()).hashOk, false);
      const err = await asserts.assertRejects(
        () => mig.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'DRIFT');
    });
  });

  for (const call of ['apply', 'rollback'] as const) {
    it(`${call}() reads snapshots again after waiting for a call on the same Migrator`, async () => {
      await withDb(`waited-${call}`, async (norm, dir) => {
        await new Migrator(norm.use(Schema('App', { Users: UsersV1 })), {
          dir,
        }).snapshot();
        const db = norm.use(Schema('App', { Users: UsersV1, Events }));
        await new Migrator(db, { dir }).snapshot();
        // The first call stops after each version's transaction.
        let pausing = true;
        const stops: Array<() => void> = [];
        let stopped!: () => void;
        let atStop = new Promise<void>((r) => stopped = r);
        const rt = runtimeOf(db) as { executor: Executor };
        const real = rt.executor;
        rt.executor = {
          ...real,
          transaction: async (fn, opts) => {
            const out = await real.transaction(fn, opts);
            if (pausing) {
              await new Promise<void>((r) => {
                stops.push(r);
                stopped();
              });
            }
            return out;
          },
        };
        const resume = () => {
          atStop = new Promise<void>((r) => stopped = r);
          stops.shift()!();
        };
        const mig = new Migrator(db, { dir });
        const first = mig.apply();
        await atStop;
        // The second call waits for the lock while the first reads
        // snapshot 2 again for version 2, which is then edited.
        const second = mig[call]().then(() => undefined, (e) => e);
        resume();
        await atStop;
        const path = `${dir}/0002.json`;
        const edited = JSON.parse(
          await readTextFile(path),
        ) as MigrationSnapshot;
        (edited.entities.Events!.columns.at as { length: number }).length = 64;
        await writeTextFile(path, JSON.stringify(edited, null, 2));
        pausing = false;
        resume();
        asserts.assertEquals((await first).applied, [1, 2]);
        const err = await second;
        asserts.assertInstanceOf(err, NormMigrationError);
        asserts.assertEquals([err.code, err.context.version], ['DRIFT', 2]);
      });
    });
  }

  it('status() and plan() on a fresh database create no history table', async () => {
    await withDb('readonly', async (norm, dir) => {
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      asserts.assertEquals((await mig.status()).pending, [1]);
      asserts.assertEquals((await mig.plan()).length, 1);
      const tables = await db.raw(
        `SELECT name FROM sqlite_master WHERE name = '_norm_migrations'`,
      );
      asserts.assertEquals(tables.data, []);
      asserts.assertEquals((await mig.apply()).applied, [1]);
      asserts.assertEquals((await mig.status()).dbVersion, 1);
    });
  });

  it('a view whose filter holds a Date verifies after a reload from disk', async () => {
    await withDb('dateview', async (norm, dir) => {
      const db = norm.use(Schema('App', { Events, Recent }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const onDisk = await dirSource(dir).snapshot(1);
      asserts.assertEquals(snapshotHash(onDisk.entities), onDisk.hash);
      const fresh = new Migrator(db, { dir });
      asserts.assertEquals((await fresh.status()).hashOk, true);
      asserts.assertEquals((await fresh.snapshot()).written, false);
      asserts.assertEquals((await fresh.apply()).applied, []);
    });
  });

  it('a Date-holding view snapshot written before the JSON-form hash drifts once, and the documented repair clears it', async () => {
    await withDb('olddate', async (norm, dir) => {
      const db = norm.use(Schema('App', { Events, Recent }));
      await new Migrator(db, { dir }).snapshot();
      // Rewrite the file the way 1.15 wrote it.
      const source = dirSource(dir);
      const written = await source.snapshot(1);
      const old = { ...written, hash: DATE_VIEW_HASH_PRE_JSON_FORM };
      await source.writeSnapshot(1, old);
      // Still pending: refused with the pointer to the repair.
      const pending = await asserts.assertRejects(
        () => new Migrator(db, { dir }).apply(),
        NormMigrationError,
      );
      asserts.assertEquals(pending.code, 'DRIFT');
      asserts.assertStringIncludes(pending.message, 'Pending snapshot 1');
      asserts.assertStringIncludes(pending.message, 'one-time repair');
      // Applied by 1.15: the old hash is in the file and _norm_migrations.
      await source.writeSnapshot(1, written);
      await new Migrator(db, { dir }).apply();
      await source.writeSnapshot(1, old);
      await db.raw(
        `UPDATE _norm_migrations SET hash = '${old.hash}' WHERE version = 1`,
      );

      const stale = new Migrator(db, { dir });
      asserts.assertEquals((await stale.status()).hashOk, false);
      const err = await asserts.assertRejects(
        () => stale.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'DRIFT');
      // The schema did not change, so no new version is minted.
      asserts.assertEquals((await stale.snapshot()).written, false);

      // The repair in NORM-Migrations.md.
      const snap = await source.snapshot(1);
      const hash = snapshotHash(snap.entities);
      await source.writeSnapshot(1, { ...snap, hash });
      await db.raw(
        `UPDATE _norm_migrations SET hash = '${hash}' WHERE version = 1`,
      );
      asserts.assertEquals(await hashOk(db, dir), true);
    });
  });
});

// ── Lock lifecycle: a failure NEVER strands migrator.lock ────────────
//
// apply()/rollback() take the on-disk file lock and THEN the server-side
// advisory lock. When the advisory lock is contended it throws
// LOCK_TIMEOUT; if that throw escapes before the try/finally, the file
// lock is orphaned and every later run on this host fails until someone
// deletes migrator.lock by hand.
//
// The failure is injected honestly: a SQLite engine that CLAIMS the
// advisoryLock capability. Norm's executor has no SQLite advisory-lock
// implementation, so `advisoryLock()` throws exactly as a contended
// pg_advisory_lock / GET_LOCK would.
class ClaimsAdvisoryLockEngine extends SQLiteEngine {
  public override readonly Capabilities = {
    pooledConnections: false,
    transactions: true,
    preparedStatements: true,
    advisoryLock: false,
    inPlaceAlter: false,
    referentialActions: true,
    parameterReplacement: { prefix: ':', suffix: '' },
  };

  /** Flip BEFORE constructing the Norm that should see it — the
   * executor snapshots capabilities when it wraps the engine. */
  public claimAdvisoryLock(): void {
    (this.Capabilities as { advisoryLock: boolean }).advisoryLock = true;
  }
}

describe('norm.migrations lock lifecycle', () => {
  const LOCK = 'migrator.lock';

  it('apply(): an advisory-lock failure releases the file lock', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-lockleak-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-lockleak-db-' });
    const engine = new ClaimsAdvisoryLockEngine('mig-lockleak', {
      path: dbDir,
    });
    await engine.connect();
    try {
      // Pending work exists, so apply() gets past the empty-plan short
      // circuit and actually reaches the advisory lock.
      engine.claimAdvisoryLock();
      const norm = normOn(engine, SECRET);
      const db = norm.use(Schema('App', { Users: UsersV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();

      const err = await asserts.assertRejects(
        () => mig.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertStringIncludes(err.message, 'advisory lock');

      // THE regression: the file lock must not outlive the failure.
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('rollback(): an advisory-lock failure releases the file lock', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-rblockleak-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-rblockleak-db-' });
    const engine = new ClaimsAdvisoryLockEngine('mig-rblockleak', {
      path: dbDir,
    });
    await engine.connect();
    try {
      // Apply v1 normally (advisoryLock still false) so rollback has an
      // applied head to revert.
      const good = normOn(engine, SECRET);
      const goodDb = good.use(Schema('App', { Users: UsersV1 }));
      const goodMig = new Migrator(goodDb, { dir });
      await goodMig.snapshot();
      await goodMig.apply();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);

      // Now the same database, seen through an executor that believes it
      // has advisory locks.
      engine.claimAdvisoryLock();
      const bad = normOn(engine, SECRET);
      const badDb = bad.use(Schema('App', { Users: UsersV1 }));
      const badMig = new Migrator(badDb, { dir });

      const err = await asserts.assertRejects(
        () => badMig.rollback({ to: 0 }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertStringIncludes(err.message, 'advisory lock');
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('a source Migrator on an SQL engine with no advisory lock takes a TableLock', async () => {
    const dbDir = await makeTempDir({ prefix: 'norm-mig-srclock-db-' });
    const engine = new SQLiteEngine('mig-srclock', { path: dbDir });
    await engine.connect();
    // Neon: Postgres dialect, no session, no advisory lock.
    const neonLike = Object.create(engine, {
      Dialect: { value: 'postgres' },
      Capabilities: { value: { ...engine.Capabilities, transactions: false } },
    });
    try {
      const db = normOn(neonLike).use(
        Schema('App', {
          Items: Entity('items', { id: Column.integer() }, { pk: ['id'] }),
        }),
      );
      const source = memorySource({
        snapshots: {
          1: buildSnapshot(runtimeOf(db).registry, '2026-01-01T00:00:00.000Z'),
        },
      });
      const other = new TableLock(db);
      await other.acquire();
      const err = await asserts.assertRejects(
        () => new Migrator(db, { source }).apply({ lockTimeoutMs: 200 }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      await other.release();
      asserts.assertEquals(
        (await new Migrator(db, { source }).apply()).applied,
        [1],
      );
    } finally {
      await engine.disconnect();
      await removeDir(dbDir, { recursive: true });
    }
  });
});

// ── FileLock TTL / stale-owner reclaim ───────────────────────────────
describe('norm.migrations FileLock (stale reclaim)', () => {
  const LOCK = 'migrator.lock';

  it('a lock older than the TTL is reclaimed', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-stale-' });
    try {
      // A crashed run's leftovers: stamped an hour ago.
      await writeTextFile(
        `${dir}/${LOCK}`,
        JSON.stringify({
          token: 'dead-owner',
          stampedAt: Date.now() - 3_600_000,
          owner: 'crashed-pod/1',
        }),
      );
      const lock = new FileLock(dir, 60_000); // 1-minute TTL
      await lock.acquire(500); // reclaims instead of timing out
      asserts.assertEquals(lock.held, true);
      await lock.release();
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('a FRESH lock held by another owner is NOT reclaimed', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-fresh-' });
    try {
      await writeTextFile(
        `${dir}/${LOCK}`,
        JSON.stringify({
          token: 'live-owner',
          stampedAt: Date.now(),
          owner: 'live-pod/2',
        }),
      );
      const lock = new FileLock(dir, 60_000);
      const err = await asserts.assertRejects(
        () => lock.acquire(120),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertStringIncludes(err.message, 'live-pod/2');
      // The live holder's file is untouched.
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('touch() re-stamps a held lock so a long run is never reclaimed', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-touch-' });
    try {
      const holder = new FileLock(dir, 60_000);
      await holder.acquire();
      // Backdate the stamp as if the run had been going for an hour.
      const raw = JSON.parse(await readTextFile(`${dir}/${LOCK}`));
      await writeTextFile(
        `${dir}/${LOCK}`,
        JSON.stringify({ ...raw, stampedAt: Date.now() - 3_600_000 }),
      );
      // Stale right now — a contender would reclaim it.
      await holder.touch();
      const contender = new FileLock(dir, 60_000);
      const err = await asserts.assertRejects(
        () => contender.acquire(120),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      await holder.release();
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('an unparseable (pre-JSON) lock file falls back to mtime, so a fresh one holds', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-legacy-' });
    try {
      // Bare-token format written by an older norm — just created, so
      // its mtime keeps it alive.
      await writeTextFile(`${dir}/${LOCK}`, 'legacy-bare-token');
      const lock = new FileLock(dir, 60_000);
      const err = await asserts.assertRejects(
        () => lock.acquire(120),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      // With a zero TTL the same legacy file IS reclaimable.
      const reclaimer = new FileLock(dir, 0);
      await reclaimer.acquire(500);
      asserts.assertEquals(reclaimer.held, true);
      await reclaimer.release();
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

// ── Mid-plan DDL failure: atomic where possible, retryable elsewhere ─
//
// A version's plan is many statements; the version is only recorded
// after ALL of them succeed. Statement k failing used to leave 1..k-1
// applied and the version unrecorded, so the retry re-emitted them —
// and ADD COLUMN / ADD CONSTRAINT carry no IF NOT EXISTS, so it died
// with "already exists" and only manual DROPs could recover.

/** Real SQLite that refuses DDL touching a chosen table, on demand. */
class FlakySQLiteEngine extends SQLiteEngine {
  /** Physical table whose CREATE should blow up (null = none). */
  public failCreateOf: string | null = null;
  /** Physical table whose ALTER should blow up (null = none). */
  public failAlterOf: string | null = null;
  /** Physical table whose INSERT should blow up (null = none). */
  public failInsertOf: string | null = null;
  /** Column whose ADD COLUMN statement should blow up (null = none). */
  public failAddColumn: string | null = null;

  public override insert<
    R extends Record<string, unknown> = Record<string, unknown>,
  >(
    q: Parameters<SQLiteEngine['insert']>[0],
    transactionId?: string,
  ): Promise<EngineQueryResult<R>> {
    if (q.table === this.failInsertOf) {
      return Promise.reject(new Error(`injected INSERT failure: ${q.table}`));
    }
    return super.insert<R>(q, transactionId);
  }

  public override createTable(
    q: Parameters<SQLiteEngine['createTable']>[0],
    transactionId?: string,
  ): ReturnType<SQLiteEngine['createTable']> {
    if (q.table === this.failCreateOf) {
      return Promise.reject(new Error(`injected CREATE failure: ${q.table}`));
    }
    return super.createTable(q, transactionId);
  }

  public override async alterTable(
    q: Parameters<SQLiteEngine['alterTable']>[0],
    transactionId?: string,
  ): ReturnType<SQLiteEngine['alterTable']> {
    if (q.table === this.failAlterOf) {
      throw new Error(`injected ALTER failure: ${q.table}`);
    }
    const adds = Object.keys(q.addColumns ?? {});
    const at = adds.indexOf(this.failAddColumn ?? '');
    if (at >= 0) {
      // As the engine does: the statements before the failing one land.
      for (const col of adds.slice(0, at)) {
        await super.alterTable({
          ...q,
          addColumns: { [col]: q.addColumns![col]! },
        }, transactionId);
      }
      throw new Error(`injected ADD COLUMN failure: ${this.failAddColumn}`);
    }
    return super.alterTable(q, transactionId);
  }
}

/** Does a physical table exist in this SQLite database? */
async function tableExists(
  db: { raw: (sql: string, p?: Record<string, unknown>) => Promise<unknown> },
  name: string,
): Promise<boolean> {
  const res = await db.raw(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' ` +
      `AND name = :t:`,
    { t: name },
  ) as { data: Array<{ n: unknown }> };
  return Number(res.data[0]?.n ?? 0) > 0;
}

// Two independent tables, so one version's plan is >1 CREATE and the
// FIRST can land before the SECOND fails.
const AccountsV1 = Entity('accounts', {
  id: Column.integer(),
  label: Column.varchar(80).nullable(),
}, { pk: ['id'] });
const LedgerV1 = Entity('ledger', {
  id: Column.integer(),
  note: Column.varchar(80).nullable(),
}, { pk: ['id'] });

// v2 adds one column to EACH table — two separate ALTER TABLE actions.
const AccountsV2 = Entity('accounts', {
  id: Column.integer(),
  label: Column.varchar(80).nullable(),
  currency: Column.varchar(3).nullable(),
}, { pk: ['id'] });
const LedgerV2 = Entity('ledger', {
  id: Column.integer(),
  note: Column.varchar(80).nullable(),
  amount: Column.integer().nullable(),
}, { pk: ['id'] });

describe('norm.migrations mid-plan failure (transactional DDL)', () => {
  it('rolls the whole version back — no half-applied schema, no history row', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-atomic-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-atomic-db-' });
    const engine = new FlakySQLiteEngine('mig-atomic', { path: dbDir });
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(
        Schema('App', { Accounts: AccountsV1, Ledger: LedgerV1 }),
      );
      const mig = new Migrator(db, { dir });
      await mig.snapshot();

      // SQLite reports transactionalDdl — the whole plan is one tx.
      const steps = await mig.plan();
      asserts.assertEquals(steps.length, 1);
      asserts.assertEquals(steps[0]!.queries.length > 1, true);

      engine.failCreateOf = 'ledger';
      await asserts.assertRejects(() => mig.apply());
      engine.failCreateOf = null;

      // 'accounts' was created BEFORE 'ledger' failed — it must be gone.
      asserts.assertEquals(await tableExists(db, 'accounts'), false);
      asserts.assertEquals(await tableExists(db, 'ledger'), false);
      asserts.assertEquals((await mig.history()).length, 0);
      asserts.assertEquals((await mig.status()).dbVersion, 0);

      // …and a straight retry now succeeds, no manual cleanup.
      const res = await mig.apply();
      asserts.assertEquals(res.applied, [1]);
      asserts.assertEquals(await tableExists(db, 'accounts'), true);
      asserts.assertEquals(await tableExists(db, 'ledger'), true);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('the history row commits WITH its DDL — a failed record rolls the DDL back too', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-atomic2-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-atomic2-db-' });
    const engine = new FlakySQLiteEngine('mig-atomic2', { path: dbDir });
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(Schema('App', { Accounts: AccountsV1 }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      asserts.assertEquals(await tableExists(db, 'accounts'), true);

      // v2's ALTER succeeds but recording it in _norm_migrations does
      // not — the nastiest shape of the bug, because the schema moved
      // and the database says it didn't.
      const norm2 = normOn(engine, SECRET);
      const db2 = norm2.use(Schema('App', { Accounts: AccountsV2 }));
      const mig2 = new Migrator(db2, { dir });
      await mig2.snapshot();
      engine.failInsertOf = '_norm_migrations';
      await asserts.assertRejects(() => mig2.apply());
      engine.failInsertOf = null;

      // The ALTER went back with the failed INSERT: v2's column is gone.
      asserts.assertEquals((await mig2.status()).dbVersion, 1);
      const sql = await db2.raw(
        `SELECT "sql" FROM sqlite_master WHERE name = 'accounts'`,
      );
      asserts.assertEquals(
        String(sql.data[0]!.sql).includes('currency'),
        false,
      );

      // …so the plain retry works, with no duplicate-column explosion.
      const res = await mig2.apply();
      asserts.assertEquals(res.applied, [2]);
      const after = await db2.raw(
        `SELECT "sql" FROM sqlite_master WHERE name = 'accounts'`,
      );
      asserts.assertEquals(
        String(after.data[0]!.sql).includes('currency'),
        true,
      );
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });
});

// ── The advisory lock dies with its connection ───────────────────────
//
// Postgres and MariaDB drop an advisory lock when the server closes the
// connection that took it (an idle timeout, a kill), and another
// migrator can then take it. The stand-in is real SQLite behind an
// executor that reports an advisory lock whose connection the server
// closes while a statement on `table` runs.
function loseLockOn(
  db: object,
  table: string,
  transactionalDdl = true,
): void {
  const rt = runtimeOf(db) as { executor: Executor };
  const real = rt.executor;
  let closed = false;
  rt.executor = {
    ...real,
    capabilities: {
      ...real.capabilities,
      advisoryLock: true,
      transactionalDdl,
    },
    ddl: (q, txId) => {
      if ((q as { table?: string }).table === table) closed = true;
      return real.ddl(q, txId);
    },
    withAdvisoryLock: (_key, _timeoutMs, fn) => fn(),
    advisoryLockHeld: () =>
      closed
        ? Promise.reject(new Error('connection closed'))
        : Promise.resolve(true),
  };
}

describe('norm.migrations advisory lock lost mid-run', () => {
  const setup = async (name: string) => {
    const dir = await makeTempDir({ prefix: `norm-mig-${name}-` });
    const dbDir = await makeTempDir({ prefix: `norm-mig-${name}-db-` });
    const engine = new SQLiteEngine(`mig-${name}`, { path: dbDir });
    await engine.connect();
    const use = (schema: Parameters<typeof Schema>[1]) =>
      normOn(engine, SECRET).use(Schema('App', schema));
    const cleanup = async () => {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    };
    return { dir, use, cleanup };
  };
  const lost = async (run: () => Promise<unknown>) => {
    const err = await asserts.assertRejects(run, NormMigrationError);
    asserts.assertEquals(err.code, 'LOCK_LOST');
    asserts.assertStringIncludes(err.message, 'idle_in_transaction');
    asserts.assertEquals((err.cause as Error).message, 'connection closed');
  };

  it('apply() rolls back the version it was running and records none after it', async () => {
    const { dir, use, cleanup } = await setup('lock-lost');
    try {
      await new Migrator(use({ Accounts: AccountsV1 }), { dir }).snapshot();
      const db = use({ Accounts: AccountsV1, Ledger: LedgerV1 });
      loseLockOn(db, 'ledger');
      const mig = new Migrator(db, { dir });
      await mig.snapshot();

      await lost(() => mig.apply());
      asserts.assertEquals((await mig.status()).dbVersion, 1);
      asserts.assertEquals(await tableExists(db, 'ledger'), false);
      asserts.assertEquals(await pathExists(`${dir}/migrator.lock`), false);
    } finally {
      await cleanup();
    }
  });

  it('apply() stops after the statement in flight where DDL does not roll back', async () => {
    const { dir, use, cleanup } = await setup('lock-lost-ckpt');
    try {
      const db = use({ Accounts: AccountsV1, Ledger: LedgerV1 });
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      const [step] = await mig.plan();
      const [first, second] = step!.queries.map((q) =>
        (q as { table: string }).table
      );
      loseLockOn(db, first!, false);

      await lost(() => mig.apply());
      asserts.assertEquals((await mig.status()).dbVersion, 0);
      asserts.assertEquals(await tableExists(db, first!), true);
      asserts.assertEquals(await tableExists(db, second!), false);
      const checkpoint = await db.raw(
        `SELECT "completed" FROM "_norm_migration_progress" ` +
          `WHERE "version" = 1`,
      );
      asserts.assertEquals(Number(checkpoint.data[0]!.completed), 1);
    } finally {
      await cleanup();
    }
  });

  it('rollback() keeps the version it was reverting', async () => {
    const { dir, use, cleanup } = await setup('lock-lost-rollback');
    try {
      const applied = new Migrator(use({ Ledger: LedgerV1 }), { dir });
      await applied.snapshot();
      await applied.apply();
      const db = use({ Ledger: LedgerV1 });
      loseLockOn(db, 'ledger');
      const mig = new Migrator(db, { dir });

      await lost(() => mig.rollback());
      asserts.assertEquals((await mig.status()).dbVersion, 1);
      asserts.assertEquals(await tableExists(db, 'ledger'), true);
    } finally {
      await cleanup();
    }
  });

  it('apply() asks about the connection its own advisory lock is on', async () => {
    const { dir, use, cleanup } = await setup('lock-own');
    try {
      const db = use({ Ledger: LedgerV1 });
      const rt = runtimeOf(db) as { executor: Executor };
      const asked: Array<string | undefined> = [];
      rt.executor = {
        ...rt.executor,
        capabilities: { ...rt.executor.capabilities, advisoryLock: true },
        withAdvisoryLock: (_key, _timeoutMs, fn) => fn('own-lock'),
        advisoryLockHeld: (_key, txId) => {
          asked.push(txId);
          return Promise.resolve(true);
        },
      };
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      asserts.assertNotEquals(asked.length, 0);
      asserts.assertEquals(new Set(asked), new Set(['own-lock']));
    } finally {
      await cleanup();
    }
  });
});

describe('norm.migrations mid-plan failure (NON-transactional DDL)', () => {
  it('checkpoints per action so the retry resumes instead of re-emitting', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-resume-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-resume-db-' });
    const engine = new FlakySQLiteEngine('mig-resume', { path: dbDir });
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(
        Schema('App', { Accounts: AccountsV1, Ledger: LedgerV1 }),
      );
      // Stand v1 up normally (transactional), then migrate v2 as if the
      // engine were MariaDB: real SQLite DDL, but the migrator is told
      // DDL does NOT roll back. runtimeOf() is the migration subsystem's
      // documented seam; only the Migrator reads runtime.executor, so
      // repos keep using the untouched one.
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const norm2 = normOn(engine, SECRET);
      const db2 = norm2.use(
        Schema('App', { Accounts: AccountsV2, Ledger: LedgerV2 }),
      );
      const rt = runtimeOf(db2) as { executor: Executor };
      const real = rt.executor;
      rt.executor = {
        ...real,
        capabilities: { ...real.capabilities, transactionalDdl: false },
      };
      const mig2 = new Migrator(db2, { dir });
      await mig2.snapshot();

      // Two ALTER TABLE actions — one per table.
      const [step] = await mig2.plan();
      asserts.assertEquals(step!.queries.length, 2);
      const firstTable = (step!.queries[0] as { table: string })
        .table as string;
      const secondTable = (step!.queries[1] as { table: string })
        .table as string;

      engine.failAlterOf = secondTable;
      await asserts.assertRejects(() => mig2.apply());
      engine.failAlterOf = null;

      // Non-transactional: statement 1 REALLY landed and stays.
      const halfway = await mig2.status();
      asserts.assertEquals(halfway.dbVersion, 1);
      asserts.assertEquals(halfway.halfApplied, [
        { version: 2, completed: 1, total: 2, direction: 'apply' },
      ]);
      const checkpoint = await db2.raw(
        `SELECT "completed" FROM "_norm_migration_progress" ` +
          `WHERE "version" = 2`,
      );
      asserts.assertEquals(Number(checkpoint.data[0]!.completed), 1);

      // THE regression: the retry resumes at action 2 rather than
      // re-emitting the ADD COLUMN that already landed on `firstTable`
      // (SQLite rejects a duplicate column outright).
      const res = await mig2.apply();
      asserts.assertEquals(res.applied, [2]);

      // Both new columns exist, exactly once each.
      const cols = async (t: string): Promise<string[]> => {
        const r = await db2.raw(
          `SELECT "sql" FROM sqlite_master ` +
            `WHERE type = 'table' AND name = :t:`,
          { t },
        );
        return String(r.data[0]!.sql).split(/[(,]/).map((s) => s.trim());
      };
      const firstCols = (await cols(firstTable)).join('|');
      asserts.assertEquals(
        firstCols.includes('"currency"') || firstCols.includes('"amount"'),
        true,
      );
      asserts.assertEquals(await tableExists(db2, secondTable), true);

      // The checkpoint is cleared once the version is recorded.
      const left = await db2.raw(
        `SELECT COUNT(*) AS n FROM "_norm_migration_progress"`,
      );
      asserts.assertEquals(Number(left.data[0]!.n), 0);
      asserts.assertEquals('halfApplied' in (await mig2.status()), false);

      // A rollback that fails partway is reported the same way.
      engine.failAlterOf = secondTable;
      await asserts.assertRejects(() => mig2.rollback());
      engine.failAlterOf = null;
      asserts.assertEquals((await mig2.status()).halfApplied, [
        { version: 2, completed: 1, total: 2, direction: 'rollback' },
      ]);
      asserts.assertEquals((await mig2.rollback()).reverted, [2]);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('resumes at the statement that failed inside one action; an action-count checkpoint still resumes', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-stmt-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-stmt-db-' });
    const engine = new FlakySQLiteEngine('mig-stmt', { path: dbDir });
    await engine.connect();
    // v2: one statement on `accounts`, then TWO in one action on `ledger`.
    const LedgerWide = Entity('ledger', {
      id: Column.integer(),
      note: Column.varchar(80).nullable(),
      amount: Column.integer().nullable(),
      memo: Column.varchar(80).nullable(),
    }, { pk: ['id'] });
    try {
      const db = normOn(engine, SECRET).use(
        Schema('App', { Accounts: AccountsV1, Ledger: LedgerV1 }),
      );
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const db2 = normOn(engine, SECRET).use(
        Schema('App', { Accounts: AccountsV2, Ledger: LedgerWide }),
      );
      const rt = runtimeOf(db2) as { executor: Executor };
      rt.executor = {
        ...rt.executor,
        capabilities: { ...rt.executor.capabilities, transactionalDdl: false },
      };
      const mig2 = new Migrator(db2, { dir });
      await mig2.snapshot();
      const [step] = await mig2.plan();
      asserts.assertEquals(
        step!.queries.map((q) =>
          Object.keys((q as { addColumns: object }).addColumns)
        ),
        [['currency'], ['amount', 'memo']],
      );
      const progress = async () =>
        (await db2.raw(
          `SELECT "planHash", "completed" FROM "_norm_migration_progress"`,
        )).data.map((r) => [String(r.planHash), Number(r.completed)]);
      const ledgerSql = async () =>
        String(
          (await db2.raw(
            `SELECT "sql" FROM sqlite_master WHERE name = 'ledger'`,
          )).data[0]!.sql,
        );

      // `amount` lands, `memo` fails: the checkpoint counts statements.
      engine.failAddColumn = 'memo';
      await asserts.assertRejects(() => mig2.apply());
      engine.failAddColumn = null;
      asserts.assertStringIncludes(await ledgerSql(), '"amount"');
      const unitsHash = fnv1a64(JSON.stringify(checkpointUnits(step!.queries)));
      asserts.assertEquals(await progress(), [[unitsHash, 2]]);

      // A checkpoint from before statements were counted: the hash of the
      // action list, one whole action done. `amount` had landed too, and
      // that format could not say so.
      asserts.assertEquals((await mig2.status()).halfApplied, [
        { version: 2, completed: 2, total: 3, direction: 'apply' },
      ]);
      const actionsHash = fnv1a64(JSON.stringify(step!.queries));
      await db2.raw(
        `UPDATE "_norm_migration_progress" SET "completed" = 1, ` +
          `"planHash" = '${actionsHash}'`,
      );
      // Reported in statements: the first action is one.
      asserts.assertEquals((await mig2.status()).halfApplied, [
        { version: 2, completed: 1, total: 3, direction: 'apply' },
      ]);
      // The retry starts at the action's first statement and the engine
      // refuses the repeat: nothing is skipped, nothing recorded.
      const err = await asserts.assertRejects(() => mig2.apply());
      asserts.assertStringIncludes(String(err), 'amount');
      asserts.assertEquals((await mig2.status()).dbVersion, 1);
      asserts.assertEquals(await progress(), [[actionsHash, 1]]);

      // Undone by hand, the same checkpoint resumes and finishes.
      await db2.raw(`ALTER TABLE "ledger" DROP COLUMN "amount"`);
      asserts.assertEquals((await mig2.apply()).applied, [2]);
      asserts.assertStringIncludes(await ledgerSql(), '"amount"');
      asserts.assertStringIncludes(await ledgerSql(), '"memo"');
      asserts.assertEquals(await progress(), []);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });

  it('checkpoint units are the statements of the plan, in the same order, on every SQL dialect', () => {
    const column = { type: 'INTEGER', nullable: true } as const;
    const fk = {
      columns: ['a'],
      references: { table: 'p', columns: ['id'] },
    };
    const actions: MigrationAction[] = [
      { type: 'DROP_INDEX', index: 'ix_t_x', table: 't', ifExists: true },
      {
        type: 'ALTER_TABLE',
        table: 't',
        schema: 's',
        dropForeignKeys: ['fk_t_Old', 'fk_t_Older'],
        renameColumns: { was: 'now', old: 'young' },
        alterColumns: { wide: column, wider: column },
        addColumns: { a: column, b: column },
        dropColumns: ['gone', 'goner'],
        addForeignKeys: { fk_t_A: fk, fk_t_B: fk },
        renameTo: 't2',
        moveToSchema: 's2',
      },
      { type: 'ALTER_TABLE', table: 'u', addColumns: { only: column } },
    ];
    const units = checkpointUnits(actions);
    asserts.assertEquals(units.length, 1 + 13 + 1);
    // An action that is one statement already is kept as it is, so its
    // checkpoint hash does not move.
    asserts.assertStrictEquals(units[0], actions[0]);
    asserts.assertStrictEquals(units.at(-1), actions[2]);
    for (const dialect of ['postgres', 'maria'] as const) {
      asserts.assertEquals(
        renderPlan(1, dialect, units).statements,
        renderPlan(1, dialect, actions).statements,
      );
    }
    // SQLite has no in-place column or constraint ALTER.
    const {
      dropForeignKeys: _d,
      alterColumns: _a,
      addForeignKeys: _f,
      ...lite
    } = actions[1] as Record<string, unknown>;
    asserts.assertEquals(
      renderPlan(1, 'sqlite', checkpointUnits([lite as MigrationAction]))
        .statements,
      renderPlan(1, 'sqlite', [lite as MigrationAction]).statements,
    );
  });

  it('refuses to resume when the plan changed under a checkpoint', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-planchg-' });
    const dbDir = await makeTempDir({ prefix: 'norm-mig-planchg-db-' });
    const engine = new FlakySQLiteEngine('mig-planchg', { path: dbDir });
    await engine.connect();
    try {
      const norm = normOn(engine, SECRET);
      const db = norm.use(
        Schema('App', { Accounts: AccountsV1, Ledger: LedgerV1 }),
      );
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const norm2 = normOn(engine, SECRET);
      const db2 = norm2.use(
        Schema('App', { Accounts: AccountsV2, Ledger: LedgerV2 }),
      );
      const rt = runtimeOf(db2) as { executor: Executor };
      rt.executor = {
        ...rt.executor,
        capabilities: { ...rt.executor.capabilities, transactionalDdl: false },
      };
      const mig2 = new Migrator(db2, { dir });
      await mig2.snapshot();
      const [step] = await mig2.plan();
      engine.failAlterOf = (step!.queries[1] as { table: string }).table;
      await asserts.assertRejects(() => mig2.apply());
      engine.failAlterOf = null;

      // Someone edits the checkpointed plan's hash out from under it.
      await db2.raw(
        `UPDATE "_norm_migration_progress" SET "planHash" = 'deadbeefdeadbeef' ` +
          `WHERE "version" = 2`,
      );
      const err = await asserts.assertRejects(
        () => mig2.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'PLAN_CHANGED');
      asserts.assertStringIncludes(err.message, 'clearProgress(2)');
      asserts.assertEquals((await mig2.status()).halfApplied, [
        { version: 2, completed: 1 },
      ]);

      // Reconciled by hand: undo the statement that ran, then clear.
      const first = step!.queries[0] as {
        table: string;
        addColumns: object;
      };
      const [column] = Object.keys(first.addColumns);
      await db2.raw(`ALTER TABLE "${first.table}" DROP COLUMN "${column}"`);
      asserts.assertEquals(await mig2.clearProgress(2), true);
      asserts.assertEquals(await mig2.clearProgress(2), false);
      asserts.assertEquals('halfApplied' in (await mig2.status()), false);
      asserts.assertEquals((await mig2.apply()).applied, [2]);
    } finally {
      await engine.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    }
  });
});

// SQLite has no ALTER to add a foreign key, and needs none on a fresh
// table: it looks for a key's parent only when a row is written.
describe('norm.migrations SQLite: a fresh table keeps every foreign key inline', () => {
  const nodes = (encrypt: boolean) =>
    Entity('nodes', {
      Id: Column.integer(),
      Code: Column.varchar(20),
      ParentCode: Column.varchar(20).nullable(),
      Note: encrypt ? Column.varchar(200).encrypt() : Column.varchar(200),
    }, {
      pk: ['Id'],
      unique: { code: ['Code'] },
      fk: { Parent: { model: 'Nodes', on: { ParentCode: 'Code' } } },
    });
  const bots = Entity('bots', {
    Id: Column.integer(),
    ConfigId: Column.integer().nullable(),
  }, {
    pk: ['Id'],
    fk: { Config: { model: 'Configs', on: { ConfigId: 'Id' } } },
  });
  const configs = Entity('configs', {
    Id: Column.integer(),
    BotId: Column.integer(),
  }, { pk: ['Id'], fk: { Bot: { model: 'Bots', on: { BotId: 'Id' } } } });
  const rejected = (p: Promise<unknown>) => p.then(() => false, () => true);

  it('creates a table with a key to its own unique column, and two tables with keys to each other', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-inline-fk-' });
    const norm = new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
    });
    try {
      const db = norm.use(Schema('App', {
        Nodes: nodes(false),
        Bots: bots,
        Configs: configs,
      }));
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      const plan = await readTextFile(
        (await mig.renderPlans()).flatMap((r) => r.files)
          .find((f) => f.endsWith('0001.sqlite.sql'))!,
      );
      asserts.assertFalse(plan.includes('ALTER TABLE'), plan);
      await mig.apply();

      // One INSERT: SQLite checks the child at the end of the statement.
      await db.repo('Nodes').insert([
        { Id: 1, Code: 'a', ParentCode: 'b', Note: 'one' },
        { Id: 2, Code: 'b', ParentCode: null, Note: 'two' },
      ]);
      asserts.assert(
        await rejected(
          db.repo('Nodes').insert({
            Id: 9,
            Code: 'z',
            ParentCode: 'x',
            Note: '',
          }),
        ),
        'the key to its own unique column is enforced',
      );
      await db.repo('Bots').insert({ Id: 1, ConfigId: null });
      await db.repo('Configs').insert({ Id: 1, BotId: 1 });
      asserts.assert(
        await rejected(db.repo('Configs').insert({ Id: 9, BotId: 99 })),
        'the cycle edge created first is enforced',
      );
      asserts.assert(
        await rejected(db.repo('Bots').insert({ Id: 9, ConfigId: 99 })),
        'the cycle edge created last is enforced',
      );
    } finally {
      await norm.disconnect();
      await removeDir(dir, { recursive: true });
    }
  });

  it('rebuilds and rolls back the table with a key to its own unique column', async () => {
    const dir = await makeTempDir({ prefix: 'norm-mig-inline-fk-' });
    const norm = new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
      secret: SECRET,
    });
    const open = (encrypt: boolean) =>
      norm.use(Schema('App', { Nodes: nodes(encrypt) }));
    const check = async (encrypt: boolean) => {
      const db = open(encrypt);
      const rows = await db.repo('Nodes').find({}, {
        orderBy: { '@Id': 'ASC' },
      });
      asserts.assertEquals(
        rows.data.map((r) => [r.Code, r.ParentCode, r.Note]),
        [['a', 'b', 'one'], ['b', null, 'two']],
      );
      asserts.assert(
        await rejected(
          db.raw(
            `INSERT INTO "nodes" ("Id", "Code", "ParentCode", "Note") ` +
              `VALUES (9, 'z', 'x', '')`,
          ),
        ),
        'the key to its own unique column is enforced',
      );
    };
    try {
      const v1 = new Migrator(open(false), { dir, rebuildChunkSize: 1 });
      await v1.snapshot();
      await v1.apply();
      await open(false).repo('Nodes').insert([
        { Id: 1, Code: 'a', ParentCode: 'b', Note: 'one' },
        { Id: 2, Code: 'b', ParentCode: null, Note: 'two' },
      ]);
      const v2 = new Migrator(open(true), { dir, rebuildChunkSize: 1 });
      await v2.snapshot();
      await v2.apply();
      await check(true);
      await v2.rollback();
      await check(false);
    } finally {
      await norm.disconnect();
      await removeDir(dir, { recursive: true });
    }
  });
});
