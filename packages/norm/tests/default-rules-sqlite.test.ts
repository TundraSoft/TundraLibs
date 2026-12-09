/**
 * A default on a column outside the `insert` / `update` pick-list obeys
 * the column's rules, like a default the entity guardian fills.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { Guardian } from '@tundralibs/guardian';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  Entity,
  Norm,
  type NormDb,
  NormValidationError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

let generated = 'toolong';

const Bad = Entity('dr_bad', {
  id: Column.integer(),
  code: Column.varchar(3).default('toolong'),
  made: Column.varchar(3).default(() => generated),
}, { pk: ['id'], insert: ['id'] });
const Touched = Entity('dr_touched', {
  id: Column.integer(),
  note: Column.varchar(9).nullable(),
  rev: Column.integer().guard(Guardian.number().max(5)).default(1)
    .defaultOnUpdate(9),
}, { pk: ['id'], insert: ['id'], update: ['note'] });
const Good = Entity('dr_good', {
  id: Column.integer(),
  code: Column.varchar(3).default('abc'),
  at: Column.timestamp().default(() => new Date('2026-01-02T03:04:05Z')),
}, { pk: ['id'], insert: ['id'] });
const App = Schema('DefaultRules', { Bad, Touched, Good });

describe('norm: a default outside the pick-list obeys its column (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-default-rules-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({ database: { dialect: 'sqlite', path: await dir() } });
    db = norm.use(App);
    await norm.connect();
    const mig = new Migrator(db, { dir: await dir() });
    await mig.snapshot();
    await mig.apply();
  });

  afterAll(async () => {
    await norm.disconnect();
    for (const d of dirs) await removeDir(d, { recursive: true });
  });

  it('a literal and a generated default wider than the column fail the insert', async () => {
    const err = await asserts.assertRejects(
      () => db.repo('Bad').insert([{ id: 1 }, { id: 2 }]),
      NormValidationError,
    );
    asserts.assertEquals(
      err.context.issues.map((i) => [i.path, i.op]),
      [['[0].code', 'insert'], ['[0].made', 'insert']],
    );
    asserts.assertEquals((await db.repo('Bad').count()).count, 0);
  });

  it('only the default that breaks a rule is named', async () => {
    generated = 'ok';
    const err = await asserts.assertRejects(
      () => db.repo('Bad').insert({ id: 3 }),
      NormValidationError,
    );
    generated = 'toolong';
    asserts.assertEquals(err.context.issues.map((i) => i.path), ['code']);
  });

  it('a defaultOnUpdate outside the update pick-list obeys the guard', async () => {
    await db.repo('Touched').insert({ id: 1 });
    const err = await asserts.assertRejects(
      () => db.repo('Touched').update({ note: 'x' }, { '@id': 1 }),
      NormValidationError,
    );
    asserts.assertEquals(
      err.context.issues.map((i) => [i.path, i.op]),
      [['rev', 'update']],
    );
    asserts.assertEquals(
      (await db.repo('Touched').getByPK({ id: 1 })).data!.rev,
      1,
    );
  });

  it('a default that fits is stored as before', async () => {
    const row = (await db.repo('Good').insert({ id: 1 })).data[0]!;
    asserts.assertEquals(row.code, 'abc');
    asserts.assertEquals(row.at, new Date('2026-01-02T03:04:05Z'));
  });
});
