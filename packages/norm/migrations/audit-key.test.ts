/**
 * The audit replica's version key moved from `auditId` to `_auditId`.
 * A replica created under the old name must reach the new one by a
 * column rename, with its rows intact, and a source column that is
 * itself named `auditId` must keep its own values.
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema, use } from '../mod.ts';
import {
  buildSnapshot,
  diffSnapshots,
  isRebuild,
  memorySource,
  type MigrationSnapshot,
  Migrator,
  renderPlan,
  type SnapEntity,
  snapshotHash,
} from './mod.ts';

const GEN = '2026-12-21T00:00:00.000Z';
const SQL = ['sqlite', 'postgres', 'maria'] as const;

const Users = Entity('users', {
  Id: Column.varchar(40),
  Name: Column.varchar(30),
}, { pk: ['Id'], audit: { name: 'UserAudit' } });

/** The current snapshot with `key`'s replica as the previous release
 * built it: the version key named `auditId`, carrying no hint. */
function legacy(
  s: MigrationSnapshot,
  key: string,
  columns: (key: SnapEntity['columns'][string]) => SnapEntity['columns'],
): MigrationSnapshot {
  const e = s.entities[key]!;
  const { _auditId, ...rest } = e.columns;
  const { renamedFrom: _hint, ...keyColumn } = _auditId!;
  const entities = {
    ...s.entities,
    [key]: {
      ...e,
      columns: { ...rest, ...columns(keyColumn) },
      primaryKeys: ['auditId'],
    },
  };
  return { ...s, hash: snapshotHash(entities), entities };
}

const curr = buildSnapshot(use(Schema('S', { Users })), GEN);
const prev = legacy(curr, 'UserAudit', (k) => ({ auditId: k }));

/** Executable statements of the diff from `from` to `to` on `dialect`,
 * as the Migrator renders them. */
function plan(
  from: MigrationSnapshot | null,
  to: MigrationSnapshot,
  dialect: (typeof SQL)[number],
) {
  const diff = diffSnapshots(from, to, {
    allowDrop: true,
    inPlaceAlter: dialect !== 'sqlite',
    dialect,
  });
  return { ...diff, sql: renderPlan(2, dialect, diff.actions).statements };
}

describe('norm.migrations audit version key rename', () => {
  it('a replica keyed by auditId is renamed in place, with nothing dropped', () => {
    const expected = {
      sqlite: 'ALTER TABLE "user_audit" RENAME COLUMN "auditId" TO "_auditId"',
      postgres:
        'ALTER TABLE "user_audit" RENAME COLUMN "auditId" TO "_auditId"',
      maria: 'ALTER TABLE `user_audit` RENAME COLUMN `auditId` TO `_auditId`',
    };
    for (const dialect of SQL) {
      const { sql, blockedDrops, warnings } = plan(prev, curr, dialect);
      asserts.assertEquals(sql, [expected[dialect]], dialect);
      asserts.assertEquals(blockedDrops, [], dialect);
      asserts.assertEquals(warnings, [], dialect);
    }
  });

  it('a fresh database creates _auditId and ignores the hint', () => {
    for (const dialect of SQL) {
      const { sql } = plan(null, curr, dialect);
      const create = sql.find((s) =>
        s.includes('user_audit') &&
        s.startsWith('CREATE TABLE')
      )!;
      asserts.assertMatch(create, /PRIMARY KEY \(["`]_auditId["`]\)/, dialect);
      asserts.assert(!sql.some((s) => /["`]auditId["`]/.test(s)), dialect);
    }
  });

  it('a replica already on _auditId gets no action from the stale hint', () => {
    for (const dialect of SQL) {
      asserts.assertEquals(plan(curr, curr, dialect).actions, [], dialect);
    }
    asserts.assertEquals(snapshotHash(curr.entities), curr.hash);
  });

  it('on MongoDB the key rename is planned as a rebuild', () => {
    const { actions } = diffSnapshots(prev, curr, {
      allowDrop: true,
      dialect: 'mongo',
    });
    asserts.assertEquals(actions.length, 1);
    const [rebuild] = actions;
    asserts.assert(rebuild !== undefined && isRebuild(rebuild));
    asserts.assertEquals(
      Object.fromEntries(rebuild.pairs)['_auditId'],
      'auditId',
    );
  });

  it('a source column named auditId keeps the old column and adds _auditId', () => {
    const Owned = Entity('owned', {
      Id: Column.varchar(40),
      auditId: Column.varchar(40).nullable(),
    }, { pk: ['Id'], audit: { name: 'OwnedAudit' } });
    const now = buildSnapshot(use(Schema('O', { Owned })), GEN);
    const replica = now.entities['OwnedAudit']!;
    asserts.assertEquals(replica.columns['_auditId']?.renamedFrom, undefined);
    // Renaming the source's column away claims the old replica column.
    const Renamed = Entity('owned', {
      Id: Column.varchar(40),
      ref: Column.varchar(40).nullable().renamedFrom('auditId'),
    }, { pk: ['Id'], audit: { name: 'OwnedAudit' } });
    asserts.assertEquals(
      Renamed.audit?.definition.columns._auditId.renamedFrom,
      undefined,
    );
    asserts.assertEquals(replica.columns['auditId'], {
      type: 'VARCHAR',
      length: 40,
      nullable: true,
    });
    // The previous release overwrote the source's column with the key.
    const before = legacy(now, 'OwnedAudit', (k) => ({ auditId: k }));
    for (const dialect of SQL) {
      const { actions, warnings } = plan(before, now, dialect);
      const rebuild = actions.find(isRebuild);
      asserts.assertExists(rebuild, dialect);
      const pairs = Object.fromEntries(rebuild.pairs);
      asserts.assertEquals(pairs['auditId'], 'auditId', dialect);
      asserts.assertEquals(pairs['_auditId'], undefined, dialect);
      asserts.assert(
        warnings.some((w) => w.startsWith('OwnedAudit._auditId: adding')),
        dialect,
      );
    }
  });

  it('live sqlite: a populated replica with a source auditId fails, rolls back, and takes the documented copy', async () => {
    const Owned = Entity('owned', {
      Id: Column.varchar(40),
      auditId: Column.varchar(40),
    }, { pk: ['Id'], audit: { name: 'OwnedAudit' } });
    const norm = new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
    });
    try {
      const db = norm.use(Schema('O', { Owned }));
      await norm.connect();
      const now = buildSnapshot(use(Schema('O', { Owned })), GEN);
      const before = legacy(now, 'OwnedAudit', (k) => ({ auditId: k }));
      const run = (
        snapshots: Record<number, MigrationSnapshot>,
        allowDrop = false,
      ) =>
        new Migrator(db, { source: memorySource({ snapshots }) })
          .apply({ allowDrop });
      await run({ 1: before });
      await db.raw(
        `INSERT INTO owned_audit (auditId, Id, EffectiveFrom, EffectiveTo)
         VALUES ('mine', 'o1', '2026-01-01T00:00:00.000Z',
           '2099-12-31T23:59:59.999Z')`,
      );
      await asserts.assertRejects(
        () => run({ 1: before, 2: now }),
        Error,
        'owned_audit._auditId',
      );
      const tables = await db.raw<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type = 'table'
           AND name LIKE 'owned_audit%'`,
      );
      asserts.assertEquals(tables.data.map((t) => t.name), ['owned_audit']);
      const kept = await db.raw<Record<string, unknown>>(
        'SELECT * FROM owned_audit',
      );
      asserts.assertEquals(kept.data.map((r) => r.auditId), ['mine']);

      // The documented recipe: copy aside, drop the replica through a
      // version without `audit`, create it again, copy back.
      const Plain = Entity('owned', {
        Id: Column.varchar(40),
        auditId: Column.varchar(40),
      }, { pk: ['Id'] });
      const dropped = buildSnapshot(use(Schema('O', { Owned: Plain })), GEN);
      await db.raw(
        'CREATE TABLE owned_audit_hold AS SELECT * FROM owned_audit',
      );
      await run({ 1: before, 2: dropped }, true);
      await run({ 1: before, 2: dropped, 3: now });
      await db.raw(
        `INSERT INTO owned_audit (_auditId, auditId, Id, EffectiveFrom,
           EffectiveTo)
         SELECT auditId, auditId, Id, EffectiveFrom, EffectiveTo
         FROM owned_audit_hold`,
      );
      const rows = await db.repo('OwnedAudit').find({ '@Id': 'o1' });
      asserts.assertEquals(
        rows.data.map((r) => [r._auditId, r.auditId]),
        [['mine', 'mine']],
      );
    } finally {
      await norm.disconnect();
    }
  });

  it('live sqlite: the rename keeps every version, and new versions key on _auditId', async () => {
    const norm = new Norm({
      database: { dialect: 'sqlite', path: ':memory:' },
    });
    try {
      const db = norm.use(Schema('S', { Users }));
      await norm.connect();
      const run = (version: 1 | 2) =>
        new Migrator(db, {
          source: memorySource({
            snapshots: version === 1 ? { 1: prev } : { 1: prev, 2: curr },
          }),
        }).apply();
      await run(1);
      await db.raw(
        `INSERT INTO user_audit (auditId, Id, Name, EffectiveFrom, EffectiveTo)
         VALUES ('01OLDVERSION0000000000000', 'u1', 'Old',
           '2026-01-01T00:00:00.000Z', '2099-12-31T23:59:59.999Z')`,
      );
      await db.raw(`INSERT INTO users (Id, Name) VALUES ('u1', 'Old')`);
      await run(2);

      await db.repo('Users').update({ Name: 'New' }, { '@Id': 'u1' });
      const trail = await db.repo('UserAudit').find({ '@Id': 'u1' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(trail.data.map((r) => r.Name), ['Old', 'New']);
      asserts.assertEquals(
        trail.data[0]!._auditId,
        '01OLDVERSION0000000000000',
      );
      asserts.assertEquals(trail.data[1]!._auditId.length, 26);
    } finally {
      await norm.disconnect();
    }
  });
});
