/**
 * Documented guarantees that had no test able to fail, run on a REAL
 * engine (SQLite, offline): the metadata-only event bus, audit and
 * temporal atomicity under a rolled-back transaction, and read-cache
 * pruning of a child whose rows the database deleted by cascade.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, type NormDb, Schema, use } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';

const Vault = Entity('vault', {
  id: Column.integer(),
  owner: Column.varchar(40),
  secret: Column.varchar(80).encrypt().hash(),
  pin: Column.password('PBKDF2'),
}, { pk: ['id'], unique: { owner: ['owner'] } });

const Tasks = Entity('tasks', {
  Id: Column.integer(),
  Status: Column.varchar(10),
}, { pk: ['Id'], audit: { name: 'TaskAudit' } });

const Fees = Entity('fees', {
  Id: Column.uuid().default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Amount: Column.integer(),
}, { pk: ['Id'], temporal: { key: ['Name'] } });

const Authors = Entity('authors', {
  id: Column.integer(),
}, { pk: ['id'], cache: 5 });

const Posts = Entity('posts', {
  id: Column.integer(),
  authorId: Column.integer(),
}, {
  pk: ['id'],
  cache: 5,
  fk: {
    Author: { model: 'Authors', on: { authorId: 'id' }, onDelete: 'CASCADE' },
  },
});

function registry() {
  return use(Schema('Claims', { Vault, Tasks, Fees, Authors, Posts }));
}

/** Every event on the Norm bus. */
const EVENTS = [
  'call',
  'cacheHit',
  'transactionBegin',
  'transactionCommit',
  'transactionRollback',
  'warning',
  'decryptError',
  'connect',
  'disconnect',
  'connectionFailed',
  'error',
  'transactionTimeout',
  'query',
  'slowQuery',
] as const;

class Boom extends Error {}

describe('norm documented guarantees (live sqlite)', () => {
  let db: NormDb<ReturnType<typeof registry>>;
  let norm: Norm;
  let dbDir = '';
  let migDir = '';
  const seen: unknown[][] = [];

  beforeAll(async () => {
    dbDir = await makeTempDir({ prefix: 'norm-claims-db-' });
    migDir = await makeTempDir({ prefix: 'norm-claims-mig-' });
    norm = new Norm({
      database: { dialect: 'sqlite', path: dbDir },
      secret: 'claims-live-secret',
      cache: { engine: 'MEMORY' },
    });
    for (const event of EVENTS) {
      norm.on(event, (...args: unknown[]) => void seen.push([event, ...args]));
    }
    db = norm.use(Schema('Claims', { Vault, Tasks, Fees, Authors, Posts }));
    await norm.connect();
    const mig = new Migrator(db, { dir: migDir });
    await mig.snapshot();
    await mig.apply();
  });

  afterAll(async () => {
    await norm.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(migDir, { recursive: true });
  });

  it('no event carries a row value, a filter value or a secret', async () => {
    const needles = ['NEEDLE-owner', 'NEEDLE-secret', 'NEEDLE-pin'];
    const vault = db.repo('Vault');
    seen.length = 0;
    await vault.insert({
      id: 1,
      owner: needles[0]!,
      secret: needles[1]!,
      pin: needles[2]!,
    });
    await vault.find({ '@secret': needles[1]! });
    await vault.update({ secret: needles[1]! }, { '@owner': needles[0]! });
    // A rejected write and a failed statement report without the values.
    await asserts.assertRejects(() =>
      vault.insert({
        id: 2,
        owner: needles[0]!.repeat(9),
        secret: 's',
        pin: 'p',
      })
    );
    await asserts.assertRejects(() =>
      vault.insert({ id: 3, owner: needles[0]!, secret: 's', pin: 'p' })
    );
    await db.transaction(async (tx) => {
      await tx.repo('Vault').delete({ '@owner': needles[0]! });
    });

    const names = new Set(seen.map(([event]) => event));
    for (const expected of ['call', 'query', 'transactionCommit']) {
      asserts.assert(names.has(expected), `no '${expected}' event fired`);
    }
    const text = seen.map((args) =>
      args.map((a) => a instanceof Error ? `${a.message} ${a.stack}` : a)
    ).map((args) => JSON.stringify(args)).join('\n');
    for (const needle of needles) {
      asserts.assertEquals(text.includes(needle), false, `'${needle}' leaked`);
    }
  });

  it('a rolled-back transaction leaves no audit version behind', async () => {
    const tasks = db.repo('Tasks');
    await tasks.insert({ Id: 1, Status: 'open' });
    await asserts.assertRejects(() =>
      db.transaction(async (tx) => {
        await tx.repo('Tasks').insert({ Id: 2, Status: 'open' });
        await tx.repo('Tasks').update({ Status: 'done' }, { '@Id': 1 });
        throw new Boom();
      }), Boom);
    asserts.assertEquals(
      (await tasks.find()).data.map((r) => [r.Id, r.Status]),
      [[1, 'open']],
    );
    const versions = (await db.raw<{ Id: number; Status: string }>(
      'SELECT "Id", "Status" FROM task_audit',
    )).data;
    asserts.assertEquals(versions.map((r) => [r.Id, r.Status]), [[1, 'open']]);
  });

  it('a rolled-back transaction leaves the temporal timeline untouched', async () => {
    const fees = db.repo('Fees');
    await fees.insert({ Name: 'Gold', Amount: 100 });
    await asserts.assertRejects(() =>
      db.transaction(async (tx) => {
        await tx.repo('Fees').insert({ Name: 'Gold', Amount: 200 });
        throw new Boom();
      }), Boom);
    const rows = (await db.raw<{ Amount: number }>(
      'SELECT "Amount" FROM fees',
    )).data;
    asserts.assertEquals(rows.map((r) => r.Amount), [100]);
    asserts.assertEquals(
      (await fees.find({ '@Name': 'Gold' })).data.map((r) => r.Amount),
      [100],
    );
  });

  it('deleting a parent prunes the cached rows of its cascading child', async () => {
    await db.repo('Authors').insert({ id: 1 });
    await db.repo('Posts').insert({ id: 10, authorId: 1 });
    asserts.assertEquals((await db.repo('Posts').find()).data.length, 1);
    await db.repo('Authors').delete({ '@id': 1 });
    asserts.assertEquals((await db.repo('Posts').find()).data.length, 0);
  });
});
