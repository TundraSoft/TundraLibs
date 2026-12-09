/**
 * `truncate({ cascade: true })` on an engine with no native cascade
 * (SQLite, offline): norm empties the referencing tables itself.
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

const Tree = Schema('TruncTree', { Orgs, Projects, Tasks, Notes });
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
