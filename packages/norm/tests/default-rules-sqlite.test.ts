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
// The same columns twice: every one in the pick-lists, and none but the
// key and `note`.
const shaped = () => ({
  id: Column.integer(),
  note: Column.varchar(9).nullable(),
  code: Column.varchar(20).guard(Guardian.string().trim().toLowerCase())
    .default('  ABC ').defaultOnUpdate('  UPD '),
  at: Column.time().default('10:00'),
  tag: Column.varchar(20).guard(Guardian.string().trim())
    .beforeWrite((v) => `${v}!`).default(() => ' b '),
  secret: Column.varchar(40).encrypt().hash().default('TopSecret'),
});
const Listed = Entity('dr_listed', shaped(), { pk: ['id'] });
const Unlisted = Entity('dr_unlisted', shaped(), {
  pk: ['id'],
  insert: ['id'],
  update: ['note'],
});
const App = Schema('DefaultRules', { Bad, Touched, Good, Listed, Unlisted });

describe('norm: a default outside the pick-list obeys its column (live sqlite)', () => {
  let norm: Norm;
  let db: NormDb<(typeof App)['entities']>;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-default-rules-' }));
    return dirs[dirs.length - 1]!;
  };

  beforeAll(async () => {
    norm = new Norm({
      database: { dialect: 'sqlite', path: await dir() },
      secret: 'default-rules-live-secret',
    });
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
      [0, 1].flatMap((
        i,
      ) => [[`[${i}].code`, 'insert'], [`[${i}].made`, 'insert']]),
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

  it('a default is stored the same in and out of the pick-list', async () => {
    const stored = async (table: string) =>
      (await db.raw<Record<string, unknown>>(
        `SELECT code, at, tag, secret, secret_hash FROM ${table}`,
      )).data[0]!;
    await db.repo('Listed').insert({ id: 1 });
    await db.repo('Unlisted').insert({ id: 1 });
    const { secret, ...unlisted } = await stored('dr_unlisted');
    const { secret: _, ...listed } = await stored('dr_listed');
    asserts.assertEquals(unlisted, listed);
    asserts.assertEquals([unlisted.code, unlisted.at, unlisted.tag], [
      'abc',
      '10:00:00',
      'b !',
    ]);
    asserts.assertNotEquals(secret, 'TopSecret', 'the default is encrypted');

    await db.repo('Listed').update({ note: 'x' }, { '@id': 1 });
    await db.repo('Unlisted').update({ note: 'x' }, { '@id': 1 });
    asserts.assertEquals((await stored('dr_unlisted')).code, 'upd');
    asserts.assertEquals((await stored('dr_listed')).code, 'upd');
  });

  it('a default that fits is stored as before', async () => {
    const row = (await db.repo('Good').insert({ id: 1 })).data[0]!;
    asserts.assertEquals(row.code, 'abc');
    asserts.assertEquals(row.at, new Date('2026-01-02T03:04:05Z'));
  });
});
