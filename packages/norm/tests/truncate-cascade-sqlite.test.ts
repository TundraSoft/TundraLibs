/**
 * `truncate({ cascade: true })` on an engine with no native cascade
 * (SQLite, offline): norm empties the referencing tables itself. And,
 * through a SQLite engine that reports another dialect, `truncate()` of
 * an audited table on maria and a cascade on postgres that reaches a
 * temporal table.
 *
 * @module
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { SQLiteEngine } from '@tundralibs/drivers/sqlite';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  Norm,
  type NormDb,
  NormUnsupportedError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { registerEngine, resolveEngineFactory } from '../engines/mod.ts';

const Orgs = Entity('tc_orgs', {
  id: Column.integer(),
  name: Column.varchar(20),
}, {
  pk: ['id'],
});
const Projects = Entity('tc_projects', {
  id: Column.integer(),
  orgId: Column.integer(),
}, {
  pk: ['id'],
  fk: { Org: { model: 'Orgs', on: { orgId: 'id' } } },
});
const Tasks = Entity('tc_tasks', {
  id: Column.integer(),
  projectId: Column.integer(),
}, {
  pk: ['id'],
  fk: { Project: { model: 'Projects', on: { projectId: 'id' } } },
  audit: { name: 'TcTaskAudit' },
});
const Notes = Entity('tc_notes', { id: Column.integer() }, { pk: ['id'] });
const Rates = Entity('tc_rates', {
  id: Column.uuid().default(() => crypto.randomUUID()),
  orgId: Column.integer(),
  amount: Column.integer(),
}, {
  pk: ['id'],
  fk: { Org: { model: 'Orgs', on: { orgId: 'id' } } },
  temporal: { key: ['orgId'] },
});

const Folders = Entity('tc_folders', { id: Column.integer() }, {
  pk: ['id'],
  audit: { name: 'TcFolderAudit' },
});
const Files = Entity('tc_files', {
  id: Column.integer(),
  folderId: Column.integer(),
}, {
  pk: ['id'],
  fk: { Folder: { model: 'Folders', on: { folderId: 'id' } } },
});

const Tree = Schema('TruncTree', { Orgs, Projects, Tasks, Notes });
const MariaTree = Schema('TruncMaria', {
  Orgs,
  Projects,
  Tasks,
  Notes,
  Folders,
  Files,
});
const WithRates = Schema('TruncRates', { Orgs, Rates });

describe('norm truncate cascade without a native cascade (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof Tree)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-trunc-cascade-' }));
    return dirs[dirs.length - 1]!;
  };
  const rows = async (key: 'Orgs' | 'Projects' | 'Tasks' | 'Notes') =>
    (await db.repo(key).find({}, { limit: 50 })).data.length;

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'truncate-cascade-secret',
    });
    db = norm.use(Tree);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  beforeEach(async () => {
    await db.raw('DROP TABLE IF EXISTS tc_outside');
    for (const key of ['Tasks', 'Projects', 'Orgs', 'Notes'] as const) {
      await db.repo(key).delete({ '@id': { $gte: 0 } });
    }
    await db.repo('Orgs').insert([{ id: 1, name: 'a' }, { id: 2, name: 'b' }]);
    await db.repo('Projects').insert([{ id: 10, orgId: 1 }, {
      id: 11,
      orgId: 2,
    }]);
    await db.repo('Tasks').insert([{ id: 100, projectId: 10 }]);
    await db.repo('Notes').insert({ id: 1 });
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('empties the tables that reference it, through every level, and no other', async () => {
    await db.repo('Orgs').truncate({ cascade: true });
    asserts.assertEquals(
      [
        await rows('Orgs'),
        await rows('Projects'),
        await rows('Tasks'),
        await rows('Notes'),
      ],
      [0, 0, 0, 1],
    );
  });

  it('closes the audit versions of a table it emptied', async () => {
    await db.repo('Orgs').truncate({ cascade: true });
    const open = await db.raw<{ n: number }>(
      `SELECT COUNT(*) AS n FROM tc_task_audit WHERE "EffectiveTo" = ` +
        `(SELECT MAX("EffectiveTo") FROM tc_task_audit) AND "EffectiveTo" > '2090'`,
    );
    asserts.assertEquals(Number(open.data[0]!.n), 0);
  });

  it('leaves every table as it was when one step fails', async () => {
    await db.raw(
      'CREATE TABLE tc_outside (id INTEGER PRIMARY KEY, orgId INTEGER REFERENCES tc_orgs(id))',
    );
    await db.raw('INSERT INTO tc_outside VALUES (1, 1)');
    await asserts.assertRejects(() =>
      db.repo('Orgs').truncate({ cascade: true })
    );
    asserts.assertEquals(
      [await rows('Orgs'), await rows('Projects'), await rows('Tasks')],
      [2, 2, 1],
    );
  });

  it('refuses, and deletes nothing, when a temporal table references it', async () => {
    const other = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'truncate-cascade-secret',
    });
    const odb = other.use(WithRates);
    await other.connect();
    try {
      const mig = new Migrator(odb, { dir: await dir() });
      await mig.snapshot();
      await mig.apply();
      await odb.repo('Orgs').insert({ id: 1, name: 'a' });
      await odb.repo('Rates').insert({ orgId: 1, amount: 5 });
      await asserts.assertRejects(
        () => odb.repo('Orgs').truncate({ cascade: true }),
        NormUnsupportedError,
        'temporal',
      );
      asserts.assertEquals((await odb.repo('Orgs').find()).data.length, 1);
    } finally {
      await other.disconnect();
    }
  });
});

/** A Norm bound to this engine instance. */
function normOn(engine: SQLiteEngine): Norm {
  const stock = resolveEngineFactory('sqlite');
  registerEngine('sqlite', () => engine as never);
  try {
    return new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
      secret: 'truncate-cascade-secret',
    });
  } finally {
    registerEngine('sqlite', stock as never);
  }
}

describe('norm truncate on the maria dialect (stand-in engine)', () => {
  const dirs: string[] = [];
  let engine: SQLiteEngine;
  let db: NormDb<(typeof MariaTree)['entities']>;
  /** The statement each table was emptied with, in order. */
  const calls: string[] = [];

  beforeAll(async () => {
    for (let i = 0; i < 2; i++) {
      dirs.push(await makeTempDir({ prefix: 'norm-trunc-maria-' }));
    }
    engine = new SQLiteEngine('trunc-maria', { path: dirs[0]! });
    await engine.connect();
    const mig = new Migrator(normOn(engine).use(MariaTree), { dir: dirs[1]! });
    await mig.snapshot();
    await mig.apply();
    const record = (verb: 'truncate' | 'delete') => ({
      value: (q: { table: string }, txId?: string) => {
        calls.push(`${verb.toUpperCase()} ${q.table}`);
        return engine[verb](q as never, txId);
      },
    });
    const maria = Object.create(engine, {
      Dialect: { value: 'maria' },
      truncate: record('truncate'),
      delete: record('delete'),
    });
    db = normOn(maria).use(MariaTree);
  });

  afterAll(async () => {
    await engine.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('empties an audited table with DELETE, not TRUNCATE', async () => {
    calls.length = 0;
    await db.repo('Tasks').truncate();
    asserts.assertEquals(calls, ['DELETE tc_tasks']);
  });

  it('empties a table that is not audited with TRUNCATE', async () => {
    calls.length = 0;
    await db.repo('Notes').truncate();
    asserts.assertEquals(calls, ['TRUNCATE tc_notes']);
  });

  it('keeps TRUNCATE, which MariaDB refuses, for an audited table another references', async () => {
    calls.length = 0;
    await db.repo('Folders').truncate();
    asserts.assertEquals(calls, ['TRUNCATE tc_folders']);
  });
});

describe('norm truncate cascade on the postgres dialect (stand-in engine)', () => {
  it('refuses, and runs no statement, when a temporal table references it', async () => {
    const dirs: string[] = [];
    for (let i = 0; i < 2; i++) {
      dirs.push(await makeTempDir({ prefix: 'norm-trunc-pg-' }));
    }
    const engine = new SQLiteEngine('trunc-pg', { path: dirs[0]! });
    await engine.connect();
    try {
      const db = normOn(engine).use(WithRates);
      const mig = new Migrator(db, { dir: dirs[1]! });
      await mig.snapshot();
      await mig.apply();
      await db.repo('Orgs').insert({ id: 1, name: 'a' });
      await db.repo('Rates').insert({ orgId: 1, amount: 5 });
      // TRUNCATE … CASCADE would erase the temporal table's history.
      const truncated: string[] = [];
      const postgres = Object.create(engine, {
        Dialect: { value: 'postgres' },
        truncate: {
          value: (q: { table: string }, txId?: string) => {
            truncated.push(q.table);
            return engine.truncate(q as never, txId);
          },
        },
      });
      await asserts.assertRejects(
        () =>
          normOn(postgres).use(WithRates).repo('Orgs').truncate({
            cascade: true,
          }),
        NormUnsupportedError,
        'temporal',
      );
      asserts.assertEquals(truncated, []);
      asserts.assertEquals((await db.repo('Rates').find()).data.length, 1);
    } finally {
      await engine.disconnect();
      for (const d of dirs) await removeDir(d, { recursive: true });
    }
  });
});
