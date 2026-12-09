/**
 * Values norm receives as data (a primary key, a scope value, a temporal
 * key) on a REAL engine (SQLite, offline): a string that spells
 * `@column` is that text, never the column.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema, use } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Tokens = Entity('tokens', {
  token: Column.varchar(40),
  tenant: Column.varchar(40),
  note: Column.varchar(40).nullable(),
}, { pk: ['token'], unique: { perTenant: ['tenant', 'note'] } });

const Tasks = Entity('tasks', {
  Id: Column.varchar(10),
  Status: Column.varchar(10),
}, { pk: ['Id'], audit: { name: 'TaskAudit' } });

const Fees = Entity('fees', {
  Id: Column.uuid().default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Amount: Column.integer(),
}, { pk: ['Id'], temporal: { key: ['Name'] } });

const Handles = Entity('handles', {
  id: Column.integer(),
  handle: Column.varchar(40).encrypt().hash(),
}, { pk: ['id'] });

function registry() {
  return use(Schema('DataValues', { Tokens, Tasks, Fees, Handles }));
}

describe('norm values that are data (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  const tokens = () => db.repo('Tokens');
  const count = async () =>
    (await tokens().find({}, { limit: 50 })).data.length;

  /** The open versions of a versioned table, read past norm so the
   * reading clock plays no part. */
  const open = async (table: string, columns: string) =>
    (await db.raw<Record<string, unknown>>(
      `SELECT ${columns} FROM ${table} WHERE "EffectiveTo" = ` +
        `(SELECT MAX("EffectiveTo") FROM ${table}) ORDER BY 1`,
    )).data.map((row) => Object.values(row));

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-data-values-db-' });
    migDir = await makeTempDir({ prefix: 'norm-data-values-mig-' });
    norm = new Norm({
      database: { dialect: 'sqlite', path: dbDir },
      secret: 'data-values-live-secret',
    });
    db = norm.use(Schema('DataValues', { Tokens, Tasks, Fees, Handles }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
    await tokens().insert([
      { token: 't1', tenant: 'A', note: 'one' },
      { token: 't2', tenant: 'A', note: 'two' },
      { token: 't3', tenant: 'B', note: 'three' },
    ]);
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('a primary key that spells a column matches no other row', async () => {
    asserts.assertEquals(
      (await tokens().getByPK({ token: '@token' })).data,
      null,
    );
    asserts.assertEquals(
      (await tokens().updateByPK({ note: 'x' }, { token: '@token' })).count,
      0,
    );
    asserts.assertEquals(
      (await tokens().deleteByPK({ token: '@token' })).count,
      0,
    );
    asserts.assertEquals(await count(), 3);
  });

  it('a row whose key really is that text is read, updated and deleted by it', async () => {
    await tokens().insert({ token: '@token', tenant: 'C' });
    asserts.assertEquals(
      (await tokens().getByPK({ token: '@token' })).data?.tenant,
      'C',
    );
    asserts.assertEquals(
      (await tokens().updateByPK({ note: 'kept' }, { token: '@token' })).count,
      1,
    );
    asserts.assertEquals(
      (await tokens().deleteByPK({ token: '@token' })).count,
      1,
    );
    asserts.assertEquals(await count(), 3);
  });

  it('a scope value that spells a column confines to that text', async () => {
    const scoped = db.scope({ '@tenant': '@tenant' });
    asserts.assertEquals((await scoped.repo('Tokens').find()).data, []);
    asserts.assertEquals((await scoped.repo('Tokens').delete()).count, 0);
    asserts.assertEquals(await count(), 3);
  });

  it('an audited row whose key spells a column closes only its own versions', async () => {
    const tasks = db.repo('Tasks');
    await tasks.insert([{ Id: 'a', Status: 'open' }, {
      Id: '@Id',
      Status: 'open',
    }]);
    await tasks.updateByPK({ Status: 'held' }, { Id: '@Id' });
    asserts.assertEquals(await open('task_audit', '"Id", "Status"'), [
      ['@Id', 'held'],
      ['a', 'open'],
    ]);
  });

  it('a temporal key that spells a column starts its own timeline', async () => {
    const fees = db.repo('Fees');
    await fees.insert({ Name: 'Gold', Amount: 100 });
    await fees.insert({ Name: '@Name', Amount: 1 });
    asserts.assertEquals(await open('fees', '"Name", "Amount"'), [
      ['@Name', 1],
      ['Gold', 100],
    ]);
  });

  it('a hashed column is looked up by a LITERAL that starts with @', async () => {
    await db.repo('Handles').insert({ id: 1, handle: '@ada' });
    const found = await db.repo('Handles').find({
      '@handle': { $eq: { $$_expression: 'LITERAL', args: '@ada' } },
    });
    asserts.assertEquals(found.data.map((r) => r.handle), ['@ada']);
  });
});
