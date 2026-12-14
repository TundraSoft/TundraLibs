/**
 * `Migrator.verify()`'s comparison, per kind of finding, against a
 * stand-in catalog; and on a real SQLite database, that it reads only
 * and finds what a migration by norm 1.15 left behind.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { runtimeOf } from '../Norm.ts';
import type { Executor } from '../executor.ts';
import type {
  Catalog,
  CatalogForeignKey,
  CatalogRelation,
  Location,
} from './catalog.ts';
import { compare } from './verify.ts';
import { dirSource, Migrator } from './mod.ts';
import type { SnapEntity } from './snapshot.ts';

/** A catalog key; its actions default to what the engine gives a key
 * that names none. */
type StandInFk =
  & Omit<CatalogForeignKey, 'onDelete' | 'onUpdate'>
  & Partial<CatalogForeignKey>;

type Rel = {
  kind?: CatalogRelation['kind'];
  columns?: Record<string, boolean>;
  /** Default: `['id']`, the key of every table here. */
  primaryKey?: string[];
  foreignKeys?: StandInFk[];
  indexes?: Record<string, boolean>;
  filters?: Record<string, string>;
};

/** A stand-in catalog keyed the way the dialect's reader keys it. */
function catalog(
  dialect: Catalog['dialect'],
  rels: Record<string, Rel>,
): Catalog {
  const folds = dialect === 'maria' || dialect === 'sqlite';
  const fold = (n: string) => (folds ? n.toLowerCase() : n);
  const key = (loc: Location) =>
    fold(
      dialect === 'sqlite' || dialect === 'mongo'
        ? (loc.schema === undefined ? loc.name : `${loc.schema}_${loc.name}`)
        : `${loc.schema ?? 'app'}.${loc.name}`,
    );
  const relations = new Map<string, CatalogRelation>();
  const action = dialect === 'maria' ? 'RESTRICT' : 'NO_ACTION';
  for (const [k, r] of Object.entries(rels)) {
    relations.set(fold(k), {
      kind: r.kind ?? 'table',
      columns: new Map(
        Object.entries(r.columns ?? {}).map(([n, v]) => [fold(n), v]),
      ),
      primaryKey: (r.primaryKey ?? ['id']).map(fold),
      foreignKeys: (r.foreignKeys ?? []).map((fk) => ({
        onDelete: action,
        onUpdate: action,
        ...fk,
      })),
      indexes: new Map(
        Object.entries(r.indexes ?? {}).map(([n, v]) => [fold(n), v]),
      ),
      filters: new Map(Object.entries(r.filters ?? {})),
    });
  }
  return { dialect, key, fold, relations };
}

/** Every BSON type but `null` and `undefined`. */
const VALUE_TYPES = [
  'double',
  'string',
  'object',
  'array',
  'binData',
  'objectId',
  'bool',
  'date',
  'regex',
  'dbPointer',
  'javascript',
  'symbol',
  'javascriptWithScope',
  'int',
  'timestamp',
  'long',
  'decimal',
  'minKey',
  'maxKey',
];

const base: SnapEntity = {
  kind: 'TABLE',
  name: 'base',
  columns: { id: { type: 'INTEGER' }, n: { type: 'INTEGER', nullable: true } },
  primaryKeys: ['id'],
};
const people: SnapEntity = {
  kind: 'TABLE',
  name: 'people',
  columns: { id: { type: 'INTEGER' }, baseId: { type: 'INTEGER' } },
  primaryKeys: ['id'],
  foreignKeys: {
    Parent: {
      columns: ['baseId'],
      references: { table: 'base', columns: ['id'] },
    },
  },
};
const parentFk: StandInFk = {
  name: 'fk_people_Parent',
  target: 'app.base',
  targetName: 'app.base',
  pairs: ['baseId>id'],
};
const cleanPg = {
  'app.base': { columns: { id: false, n: true } },
  'app.people': {
    columns: { id: false, baseId: false },
    foreignKeys: [parentFk],
  },
};

describe('norm.migrations verify: the comparison', () => {
  it('a database that matches the snapshot reports nothing', () => {
    asserts.assertEquals(
      compare(catalog('postgres', cleanPg), { Base: base, People: people }, []),
      [],
    );
  });

  it('reports a primary key that is missing, extra, or on other columns', () => {
    const keyless: SnapEntity = { ...base, primaryKeys: undefined };
    const pair: SnapEntity = { ...base, primaryKeys: ['id', 'n'] };
    const found = (entity: SnapEntity, primaryKey: string[]) =>
      compare(
        catalog('postgres', {
          'app.base': { columns: { id: false, n: true }, primaryKey },
        }),
        { Base: entity },
        [],
      );
    asserts.assertEquals(found(base, []), [
      { kind: 'missing', object: 'primaryKey', entity: 'Base', name: 'base' },
    ]);
    asserts.assertEquals(found(keyless, ['id']), [
      {
        kind: 'extra',
        object: 'primaryKey',
        entity: 'Base',
        name: 'base',
        actual: '(id)',
      },
    ]);
    asserts.assertEquals(found(pair, ['n', 'id']), [
      {
        kind: 'differs',
        object: 'primaryKey',
        entity: 'Base',
        name: 'base',
        expected: '(id, n)',
        actual: '(n, id)',
      },
    ]);
    asserts.assertEquals(found(pair, ['id', 'n']), []);
  });

  it('reports a foreign key whose actions differ, reading one the snapshot leaves out as the engine default', () => {
    const cascading: SnapEntity = {
      ...people,
      foreignKeys: {
        Parent: { ...people.foreignKeys!.Parent!, onDelete: 'CASCADE' },
      },
    };
    const found = (
      dialect: Catalog['dialect'],
      entity: SnapEntity,
      fk: Partial<CatalogForeignKey>,
    ) =>
      compare(
        catalog(dialect, {
          ...cleanPg,
          'app.people': {
            columns: { id: false, baseId: false },
            foreignKeys: [{ ...parentFk, ...fk }],
          },
        }),
        { Base: base, People: entity },
        [],
      );
    asserts.assertEquals(found('postgres', cascading, {}), [
      {
        kind: 'differs',
        object: 'foreignKey',
        entity: 'People',
        name: 'fk_people_Parent',
        expected: 'ON DELETE CASCADE, ON UPDATE NO ACTION',
        actual: 'ON DELETE NO ACTION, ON UPDATE NO ACTION',
      },
    ]);
    asserts.assertEquals(
      found('postgres', cascading, { onDelete: 'CASCADE' }),
      [],
    );
    // MariaDB gives a key that names no action RESTRICT, MySQL NO ACTION.
    const folded = { name: 'fk_people_parent', pairs: ['baseid>id'] };
    asserts.assertEquals(found('maria', people, folded), []);
    asserts.assertEquals(
      found('maria', people, {
        ...folded,
        onDelete: 'NO_ACTION',
        onUpdate: 'NO_ACTION',
      }),
      [],
    );
    asserts.assertEquals(
      found('maria', people, { ...folded, onUpdate: 'SET_NULL' }),
      [{
        kind: 'differs',
        object: 'foreignKey',
        entity: 'People',
        name: 'fk_people_parent',
        expected: 'ON DELETE RESTRICT, ON UPDATE RESTRICT',
        actual: 'ON DELETE RESTRICT, ON UPDATE SET NULL',
      }],
    );
  });

  it('reports a missing table and a missing view, and leaves other tables alone', () => {
    const daily: SnapEntity = {
      kind: 'VIEW',
      name: 'daily',
      columns: { id: { type: 'INTEGER' } },
    };
    const found = compare(
      catalog('postgres', { 'app.unrelated': {} }),
      { Base: base, Daily: daily },
      [],
    );
    asserts.assertEquals(found, [
      { kind: 'missing', object: 'table', entity: 'Base', name: 'base' },
      { kind: 'missing', object: 'view', entity: 'Daily', name: 'daily' },
    ]);
  });

  it('names a view still under the name an earlier version gave it', () => {
    const view = (name: string): SnapEntity => ({
      kind: 'VIEW',
      name,
      columns: { id: { type: 'INTEGER' } },
    });
    const found = compare(
      catalog('maria', { 'app.daily': { kind: 'view' } }),
      { Daily: view('daily2') },
      [{ Daily: view('daily') }],
    );
    asserts.assertEquals(found, [{
      kind: 'missing',
      object: 'view',
      entity: 'Daily',
      name: 'daily2',
      actual: 'daily',
      leftover: 'VIEW_RENAME',
    }]);
  });

  it('reports the kind of a view, and a flipped materialized flag as a leftover', () => {
    const mat: SnapEntity = {
      kind: 'VIEW',
      name: 'daily',
      columns: { id: { type: 'INTEGER' } },
      materialized: true,
    };
    asserts.assertEquals(
      compare(catalog('postgres', { 'app.daily': { kind: 'view' } }), {
        Daily: mat,
      }, []),
      [{
        kind: 'differs',
        object: 'view',
        entity: 'Daily',
        name: 'daily',
        expected: 'materialized',
        actual: 'view',
        leftover: 'MATERIALIZED_FLIP',
      }],
    );
    // Only Postgres creates a materialized view; elsewhere it is plain.
    asserts.assertEquals(
      compare(catalog('maria', { 'app.daily': { kind: 'view' } }), {
        Daily: mat,
      }, []),
      [],
    );
    asserts.assertEquals(
      compare(catalog('postgres', { 'app.daily': { kind: 'table' } }), {
        Daily: { ...mat, materialized: undefined },
      }, []),
      [{
        kind: 'differs',
        object: 'view',
        entity: 'Daily',
        name: 'daily',
        expected: 'view',
        actual: 'table',
      }],
    );
  });

  it('reports a missing column, an extra one and a nullability difference', () => {
    const found = compare(
      catalog('postgres', {
        'app.base': { columns: { id: true, other: true } },
      }),
      { Base: base },
      [],
    );
    asserts.assertEquals(found, [
      {
        kind: 'differs',
        object: 'column',
        entity: 'Base',
        name: 'base.id',
        expected: 'NOT NULL',
        actual: 'NULL',
      },
      { kind: 'missing', object: 'column', entity: 'Base', name: 'base.n' },
      { kind: 'extra', object: 'column', entity: 'Base', name: 'base.other' },
    ]);
  });

  it('skips the column an audit replica retired, on the replica only', () => {
    const rels = {
      'app.base': { columns: { id: false, n: true, _old_: true } },
      'app.base_audit': { columns: { id: false, n: true, _old_: true } },
    };
    const found = compare(catalog('postgres', rels), {
      Base: base,
      BaseAudit: { ...base, name: 'base_audit', auditOf: 'Base' },
    }, []);
    asserts.assertEquals(found, [
      { kind: 'extra', object: 'column', entity: 'Base', name: 'base._old_' },
    ]);
  });

  it('pairs a foreign key under the table name before a rename', () => {
    const found = compare(
      catalog('postgres', {
        ...cleanPg,
        'app.people': {
          columns: { id: false, baseId: false },
          foreignKeys: [{ ...parentFk, name: 'fk_folks_Parent' }],
        },
      }),
      { Base: base, People: people },
      [],
    );
    asserts.assertEquals(found, [
      {
        kind: 'missing',
        object: 'foreignKey',
        entity: 'People',
        name: 'fk_people_Parent',
        actual: 'fk_folks_Parent',
        leftover: 'RENAMED_TABLE_FK',
      },
      {
        kind: 'extra',
        object: 'foreignKey',
        entity: 'People',
        name: 'fk_folks_Parent',
        actual: 'app.base (baseId>id)',
        leftover: 'RENAMED_TABLE_FK',
      },
    ]);
  });

  it('reports a foreign key that points elsewhere', () => {
    const found = compare(
      catalog('postgres', {
        ...cleanPg,
        'app.people': {
          columns: { id: false, baseId: false },
          foreignKeys: [{
            ...parentFk,
            target: 'app.other',
            targetName: 'app.other',
          }],
        },
      }),
      { Base: base, People: people },
      [],
    );
    asserts.assertEquals(found, [{
      kind: 'differs',
      object: 'foreignKey',
      entity: 'People',
      name: 'fk_people_Parent',
      expected: 'base (baseId>id)',
      actual: 'app.other (baseId>id)',
    }]);
  });

  it('tags the constraint of a key to a view or to columns that are not unique', () => {
    const shelf: SnapEntity = {
      kind: 'TABLE',
      name: 'shelf',
      columns: { id: { type: 'INTEGER' }, code: { type: 'VARCHAR' } },
      primaryKeys: ['id'],
    };
    const live: SnapEntity = {
      kind: 'VIEW',
      name: 'live',
      columns: { id: { type: 'INTEGER' } },
    };
    const book: SnapEntity = {
      kind: 'TABLE',
      name: 'book',
      columns: { id: { type: 'INTEGER' }, code: { type: 'VARCHAR' } },
      primaryKeys: ['id'],
      foreignKeys: {
        Shelf: {
          columns: ['code'],
          references: { table: 'shelf', columns: ['code'] },
        },
        Live: {
          columns: ['id'],
          references: { table: 'live', columns: ['id'] },
        },
      },
    };
    const found = compare(
      catalog('maria', {
        'app.shelf': { columns: { id: false, code: false } },
        'app.live': { kind: 'view' },
        'app.book': {
          columns: { id: false, code: false },
          foreignKeys: [
            {
              name: 'fk_book_shelf',
              target: 'app.shelf',
              targetName: 'app.shelf',
              pairs: ['code>code'],
            },
            {
              name: 'fk_book_live',
              target: 'app.live',
              targetName: 'app.live',
              pairs: ['id>id'],
            },
          ],
        },
      }),
      { Shelf: shelf, Live: live, Book: book },
      [],
    );
    asserts.assertEquals(found.map((f) => [f.kind, f.name, f.leftover]), [
      ['extra', 'fk_book_shelf', 'FK_NOT_UNIQUE'],
      ['extra', 'fk_book_live', 'FK_TO_VIEW'],
    ]);
  });

  it('on MariaDB, names a key bound to a same-named table in its own database', () => {
    const users: SnapEntity = {
      kind: 'TABLE',
      name: 'users',
      columns: { id: { type: 'INTEGER' } },
      primaryKeys: ['id'],
    };
    const orders: SnapEntity = {
      kind: 'TABLE',
      name: 'orders',
      dbSchema: 'sales',
      columns: { id: { type: 'INTEGER' }, userId: { type: 'INTEGER' } },
      primaryKeys: ['id'],
      foreignKeys: {
        User: {
          columns: ['userId'],
          references: { table: 'users', columns: ['id'] },
        },
      },
    };
    const found = compare(
      catalog('maria', {
        'app.users': { columns: { id: false } },
        'sales.orders': {
          columns: { id: false, userid: false },
          foreignKeys: [{
            name: 'fk_orders_user',
            target: 'sales.users',
            targetName: 'sales.users',
            pairs: ['userid>id'],
          }],
        },
      }),
      { Users: users, Orders: orders },
      [],
    );
    asserts.assertEquals(found, [{
      kind: 'differs',
      object: 'foreignKey',
      entity: 'Orders',
      name: 'fk_orders_user',
      expected: 'users (userId>id)',
      actual: 'sales.users (userid>id)',
      leftover: 'FK_WRONG_DATABASE',
    }]);
  });

  it('on SQLite, matches foreign keys by what they join, and names a key left on a rebuild copy', () => {
    const rels = (target: string) => ({
      base: { columns: { id: false, n: true } },
      people: {
        columns: { id: false, baseid: false },
        foreignKeys: [{ target, targetName: target, pairs: ['baseid>id'] }],
      },
    });
    const head = { Base: base, People: people };
    asserts.assertEquals(
      compare(catalog('sqlite', rels('base')), head, []),
      [],
    );
    asserts.assertEquals(
      compare(catalog('sqlite', rels('base__pre_migrate')), head, []).map((
        f,
      ) => [f.kind, f.name, f.leftover]),
      [
        ['missing', 'people → base (baseId>id)', 'PRE_MIGRATE_FK'],
        [
          'extra',
          'people → base__pre_migrate (baseid>id)',
          'PRE_MIGRATE_FK',
        ],
      ],
    );
  });

  it('reports a missing index, its uniqueness, and an extra one named the way norm names one', () => {
    const indexed: SnapEntity = {
      ...base,
      dbSchema: 's',
      indexes: { byN: ['n'] },
      uniques: { one: ['n'] },
    };
    const found = compare(
      catalog('sqlite', {
        s_base: {
          columns: { id: false, n: true },
          indexes: {
            s_ix_base_byN: true,
            s_ix_base_gone: false,
            sqlite_autoindex_s_base_1: true,
          },
        },
      }),
      { Base: indexed },
      [],
    );
    asserts.assertEquals(found, [
      {
        kind: 'differs',
        object: 'index',
        entity: 'Base',
        name: 's_ix_base_byn',
        expected: 'not unique',
        actual: 'unique',
      },
      {
        kind: 'missing',
        object: 'index',
        entity: 'Base',
        name: 's_ux_base_one',
      },
      {
        kind: 'extra',
        object: 'index',
        entity: 'Base',
        name: 's_ix_base_gone',
      },
    ]);
  });

  it('compares a name Postgres truncated to 63 bytes', () => {
    const long = 'k'.repeat(70);
    const found = compare(
      catalog('postgres', {
        'app.base': {
          columns: { id: false, n: true },
          indexes: { [`ix_base_${long}`.slice(0, 63)]: false },
        },
      }),
      { Base: { ...base, indexes: { [long]: ['n'] } } },
      [],
    );
    asserts.assertEquals(found, []);
  });

  it('on MongoDB, checks collections and index names only', () => {
    const scoped: SnapEntity = {
      ...base,
      dbSchema: 's',
      indexes: { byN: ['n'] },
    };
    asserts.assertEquals(
      compare(
        catalog('mongo', {
          s_base: { indexes: { _id_: true, _pk: true, ix_base_byN: false } },
        }),
        { Base: scoped },
        [],
      ),
      [],
    );
    asserts.assertEquals(
      compare(catalog('mongo', { base: {} }), { Base: scoped }, []),
      [{
        kind: 'missing',
        object: 'table',
        entity: 'Base',
        name: 's.base',
        actual: 'base',
        leftover: 'UNPREFIXED_COLLECTION',
      }],
    );
    asserts.assertEquals(
      compare(catalog('mongo', { s_base: {} }), { Base: scoped }, []),
      [
        {
          kind: 'missing',
          object: 'index',
          entity: 'Base',
          name: 'ix_base_byN',
        },
        { kind: 'missing', object: 'index', entity: 'Base', name: '_pk' },
      ],
    );
  });

  it('on MongoDB, reports a unique index over a nullable column without its partial filter or its lookup index', () => {
    const e: SnapEntity = { ...base, uniques: { byN: ['n'], byId: ['id'] } };
    const filter = JSON.stringify({ n: { $type: VALUE_TYPES } });
    const indexes = { _pk: true, ux_base_byN: true, ux_base_byId: true };
    asserts.assertEquals(
      compare(
        catalog('mongo', {
          base: {
            indexes: { ...indexes, ul_base_byN: false },
            filters: { ux_base_byN: filter },
          },
        }),
        { Base: e },
        [],
      ),
      [],
    );
    asserts.assertEquals(
      compare(catalog('mongo', { base: { indexes } }), { Base: e }, []),
      [{
        kind: 'differs',
        object: 'index',
        entity: 'Base',
        name: 'ux_base_byN',
        expected: `unique where ${filter}`,
        actual: 'unique',
        leftover: 'NULLABLE_UNIQUE',
      }, {
        kind: 'missing',
        object: 'index',
        entity: 'Base',
        name: 'ul_base_byN',
        leftover: 'NULLABLE_UNIQUE',
      }],
    );
    // A lookup index the group no longer needs is extra.
    asserts.assertEquals(
      compare(
        catalog('mongo', {
          base: { indexes: { _pk: true, ul_base_byN: false } },
        }),
        { Base: base },
        [],
      ),
      [{ kind: 'extra', object: 'index', entity: 'Base', name: 'ul_base_byN' }],
    );
  });
});

/** `executor` with everything but catalog and history reads refused. */
function readOnly(executor: Executor): Executor & { refused: string[] } {
  const refused: string[] = [];
  const refuse = (what: string) => {
    refused.push(what);
    return Promise.reject(new Error(`verify ran ${what}`));
  };
  const reads =
    /^(SELECT |PRAGMA (table_info|foreign_key_list|index_list)\("[^;]*"\)$)/;
  return {
    ...executor,
    refused,
    execute: (q, txId) =>
      q.type === 'SELECT' ? executor.execute(q, txId) : refuse(q.type),
    ddl: (q) => refuse(q.type),
    raw: (sql, params, txId) =>
      reads.test(sql) ? executor.raw(sql, params, txId) : refuse(sql),
    transaction: () => refuse('a transaction'),
    withAdvisoryLock: () => refuse('an advisory lock'),
  };
}

const throwingLock = {
  acquire: () => Promise.reject(new Error('verify took the lock')),
  touch: () => Promise.reject(new Error('verify touched the lock')),
  release: () => Promise.reject(new Error('verify released the lock')),
};

describe('norm.migrations verify on SQLite', () => {
  const Base = Entity('base', {
    id: Column.integer(),
    code: Column.varchar(10),
  }, { pk: ['id'], index: { byCode: ['code'] } });
  const Live = Entity('live', { id: Column.integer() }, {
    type: 'VIEW',
    query: {
      type: 'SELECT',
      table: 'base',
      columns: ['id'],
      projection: { '@id': true },
    },
  });
  const Child = Entity('child', {
    id: Column.integer(),
    baseId: Column.integer(),
    code: Column.varchar(10),
  }, {
    pk: ['id'],
    fk: {
      Parent: { model: 'Base', on: { baseId: 'id' } },
      Seen: { model: 'Live', on: { baseId: 'id' } },
      ByCode: { model: 'Base', on: { code: 'code' } },
    },
  });

  const setup = async (migrate: boolean) => {
    const dir = await makeTempDir({ prefix: 'norm-verify-' });
    const dbDir = await makeTempDir({ prefix: 'norm-verify-db-' });
    const norm = new Norm({ database: { dialect: 'sqlite', path: dbDir } });
    const db = norm.use(Schema('App', { Base, Live, Child }));
    if (migrate) {
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
    }
    const rt = runtimeOf(db) as { executor: Executor };
    const real = rt.executor;
    const guarded = readOnly(real);
    rt.executor = guarded;
    const verify = () =>
      new Migrator(db, { source: dirSource(dir), lock: throwingLock })
        .verify();
    const cleanup = async () => {
      await norm.disconnect();
      await removeDir(dir, { recursive: true });
      await removeDir(dbDir, { recursive: true });
    };
    return { real, guarded, verify, cleanup };
  };

  it('reads only: a migrated database reports nothing', async () => {
    const { guarded, verify, cleanup } = await setup(true);
    try {
      const result = await verify();
      asserts.assertEquals(result.version, 1);
      asserts.assertEquals(result.findings, []);
      asserts.assertEquals(guarded.refused, []);
      asserts.assertArrayIncludes(result.notChecked, [
        'foreign-key constraint names',
      ]);
    } finally {
      await cleanup();
    }
  });

  it('a database with nothing applied reports version 0 and gains no history table', async () => {
    const { real, guarded, verify, cleanup } = await setup(false);
    try {
      const result = await verify();
      asserts.assertEquals([result.version, result.findings], [0, []]);
      asserts.assertEquals(guarded.refused, []);
      const tables = await real.raw(
        `SELECT name FROM sqlite_master WHERE name = '_norm_migrations'`,
      );
      asserts.assertEquals(tables.data, []);
    } finally {
      await cleanup();
    }
  });

  it('finds a primary key on other columns and a foreign key with another ON DELETE action', async () => {
    const { real, verify, cleanup } = await setup(true);
    try {
      await real.raw('DROP TABLE "child"');
      await real.raw(
        'CREATE TABLE "child" ("baseId" INTEGER NOT NULL, ' +
          '"code" TEXT(10) NOT NULL, "id" INTEGER NOT NULL, ' +
          'PRIMARY KEY ("id", "baseId"), ' +
          'CONSTRAINT "fk_child_Parent" FOREIGN KEY ("baseId") ' +
          'REFERENCES "base" ("id") ON DELETE CASCADE)',
      );
      const { findings } = await verify();
      asserts.assertEquals(
        findings.map((f) => [f.object, f.expected, f.actual]),
        [
          ['primaryKey', '(id)', '(id, baseid)'],
          [
            'foreignKey',
            'ON DELETE NO ACTION, ON UPDATE NO ACTION',
            'ON DELETE CASCADE, ON UPDATE NO ACTION',
          ],
        ],
      );
    } finally {
      await cleanup();
    }
  });

  it('finds the keys a 1.15 migration left: to a view, to columns that are not unique, and to a rebuild copy', async () => {
    const { real, verify, cleanup } = await setup(true);
    try {
      // The child table as 1.15 created it.
      await real.raw('DROP TABLE "child"');
      await real.raw(
        'CREATE TABLE "child" ("baseId" INTEGER NOT NULL, ' +
          '"code" TEXT(10) NOT NULL, "id" INTEGER NOT NULL, ' +
          'PRIMARY KEY ("id"), ' +
          'CONSTRAINT "fk_child_Parent" FOREIGN KEY ("baseId") ' +
          'REFERENCES "base__pre_migrate" ("id"), ' +
          'CONSTRAINT "fk_child_Seen" FOREIGN KEY ("baseId") ' +
          'REFERENCES "live" ("id"), ' +
          'CONSTRAINT "fk_child_ByCode" FOREIGN KEY ("code") ' +
          'REFERENCES "base" ("code"))',
      );
      const { findings } = await verify();
      asserts.assertEquals(
        findings.map((f) => [f.kind, f.object, f.leftover]).sort(),
        [
          ['extra', 'foreignKey', 'FK_NOT_UNIQUE'],
          ['extra', 'foreignKey', 'FK_TO_VIEW'],
          ['extra', 'foreignKey', 'PRE_MIGRATE_FK'],
          ['missing', 'foreignKey', 'PRE_MIGRATE_FK'],
        ],
      );
    } finally {
      await cleanup();
    }
  });
});
