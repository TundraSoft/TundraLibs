/**
 * The audit replica follows writes whose rows the write's own filter
 * cannot find again, and rows the database changes through a foreign
 * key, an upsert's conflict update included.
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
  NormQueryError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Orgs = Entity('am_orgs', {
  id: Column.integer(),
  code: Column.varchar(10),
}, { pk: ['id'], unique: { code: ['code'] } });
// Not audited: the cascade passes through it to reach Tasks.
const Projects = Entity('am_projects', {
  id: Column.integer(),
  orgId: Column.integer(),
}, {
  pk: ['id'],
  fk: { Org: { model: 'Orgs', on: { orgId: 'id' }, onDelete: 'CASCADE' } },
});
const Tasks = Entity('am_tasks', {
  id: Column.integer(),
  projectId: Column.integer(),
  status: Column.varchar(10),
}, {
  pk: ['id'],
  fk: {
    Project: {
      model: 'Projects',
      on: { projectId: 'id' },
      onDelete: 'CASCADE',
    },
  },
  audit: { name: 'AmTaskAudit' },
});
const Badges = Entity('am_badges', {
  id: Column.integer(),
  orgId: Column.integer().nullable(),
  orgCode: Column.varchar(10).nullable(),
}, {
  pk: ['id'],
  fk: {
    Org: { model: 'Orgs', on: { orgId: 'id' }, onDelete: 'SET_NULL' },
    Code: {
      model: 'Orgs',
      on: { orgCode: 'code' },
      onUpdate: 'CASCADE',
      onDelete: 'SET_NULL',
    },
  },
  audit: { name: 'AmBadgeAudit' },
});

const Tree = Schema('AuditGaps', { Orgs, Projects, Tasks, Badges });

describe('norm audit mirrors every row a write changes (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof Tree)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-audit-gaps-' }));
    return dirs[dirs.length - 1]!;
  };
  /** Every replica version of a table, oldest first; `open` marks the
   * current one. */
  const versions = async (
    table: string,
    cols: string,
  ): Promise<Record<string, unknown>[]> =>
    (await db.raw<Record<string, unknown>>(
      `SELECT ${cols}, "EffectiveTo" > '2090' AS open FROM ${table} ` +
        `ORDER BY "EffectiveFrom"`,
    )).data.map((r) => ({ ...r, open: Number(r.open) === 1 }));

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'audit-gaps-secret',
    });
    db = norm.use(Tree);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  beforeEach(async () => {
    for (const key of ['Badges', 'Tasks', 'Projects', 'Orgs'] as const) {
      await db.repo(key).delete({ '@id': { $gte: 0 } });
    }
    await db.raw('DELETE FROM am_task_audit');
    await db.raw('DELETE FROM am_badge_audit');
    await db.repo('Orgs').insert([{ id: 1, code: 'a' }, { id: 2, code: 'b' }]);
    await db.repo('Projects').insert([
      { id: 10, orgId: 1 },
      { id: 11, orgId: 2 },
    ]);
    await db.repo('Tasks').insert([
      { id: 100, projectId: 10, status: 'open' },
      { id: 101, projectId: 11, status: 'open' },
    ]);
    await db.repo('Badges').insert([
      { id: 1, orgId: 1, orgCode: 'a' },
      { id: 2, orgId: 2, orgCode: 'b' },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('an update that changes the column its filter tests is mirrored', async () => {
    await db.repo('Tasks').update({ status: 'done' }, {
      '@status': 'open',
      '@id': 100,
    });
    asserts.assertEquals(
      await versions('am_task_audit', 'id, status'),
      [
        { id: 100, status: 'open', open: false },
        { id: 101, status: 'open', open: true },
        { id: 100, status: 'done', open: true },
      ],
    );
  });

  it('a primary-key change closes the old key and opens the new one', async () => {
    await db.repo('Tasks').updateByPK({ id: 200 }, { id: 100 });
    asserts.assertEquals(
      (await versions('am_task_audit', 'id')).filter((v) => v.id !== 101),
      [{ id: 100, open: false }, { id: 200, open: true }],
    );
  });

  it('a primary key set to a LITERAL closes the old key and opens the new one', async () => {
    await db.repo('Tasks').updateByPK(
      { id: { $$_expression: 'LITERAL', args: 200 } } as never,
      { id: 100 },
    );
    asserts.assertEquals(
      (await versions('am_task_audit', 'id')).filter((v) => v.id !== 101),
      [{ id: 100, open: false }, { id: 200, open: true }],
    );
  });

  it('refuses a primary key set from an expression, before any write', async () => {
    const err = await asserts.assertRejects(
      () =>
        db.repo('Tasks').update(
          { id: { $$_expression: 'ADD', args: ['@id', 100] } } as never,
          { '@status': 'open' },
        ),
      NormQueryError,
    );
    asserts.assertEquals(err.context.code, 'AUDIT_KEY_EXPRESSION');
    asserts.assertEquals(
      (await db.repo('Tasks').find({}, { orderBy: { '@id': 'ASC' } })).data
        .map((t) => t.id),
      [100, 101],
    );
  });

  it('a cascading delete closes the removed rows, through a table that is not audited', async () => {
    await db.repo('Orgs').delete({ '@id': 1 });
    asserts.assertEquals(
      await versions('am_task_audit', 'id'),
      [{ id: 100, open: false }, { id: 101, open: true }],
    );
  });

  it('ON DELETE SET NULL is mirrored as a new version', async () => {
    await db.repo('Projects').delete({ '@orgId': 1 });
    await db.repo('Orgs').delete({ '@id': 1 });
    asserts.assertEquals(
      await versions('am_badge_audit', 'id, orgId'),
      [
        { id: 1, orgId: 1, open: false },
        { id: 2, orgId: 2, open: true },
        { id: 1, orgId: null, open: true },
      ],
    );
  });

  it('a truncate without cascade mirrors the rows its ON DELETE actions remove or change', async () => {
    // SQLite empties the table with DELETE, so the foreign keys act.
    await db.repo('Orgs').truncate();
    asserts.assertEquals(
      await versions('am_task_audit', 'id'),
      [{ id: 100, open: false }, { id: 101, open: false }],
    );
    asserts.assertEquals(
      await versions('am_badge_audit', 'id, orgId'),
      [
        { id: 1, orgId: 1, open: false },
        { id: 2, orgId: 2, open: false },
        { id: 1, orgId: null, open: true },
        { id: 2, orgId: null, open: true },
      ],
    );
  });

  it('ON UPDATE CASCADE is mirrored as a new version', async () => {
    await db.repo('Orgs').update({ code: 'z' }, { '@id': 2 });
    asserts.assertEquals(
      await versions('am_badge_audit', 'id, orgCode'),
      [
        { id: 1, orgCode: 'a', open: true },
        { id: 2, orgCode: 'b', open: false },
        { id: 2, orgCode: 'z', open: true },
      ],
    );
  });

  it('ON UPDATE CASCADE from an upsert conflict is mirrored as a new version', async () => {
    await db.repo('Orgs').upsert([{ id: 2, code: 'z' }, { id: 3, code: 'c' }], {
      conflictKeys: ['id'],
    });
    asserts.assertEquals(
      await versions('am_badge_audit', 'id, orgCode'),
      [
        { id: 1, orgCode: 'a', open: true },
        { id: 2, orgCode: 'b', open: false },
        { id: 2, orgCode: 'z', open: true },
      ],
    );
  });
});
