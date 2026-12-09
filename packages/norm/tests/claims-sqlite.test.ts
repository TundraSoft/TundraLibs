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

const Notes = Entity('notes', {
  id: Column.integer(),
  body: Column.varchar(60),
}, { pk: ['id'], cache: 5 });

const ENTITIES = { Vault, Tasks, Fees, Authors, Posts, Notes };

function registry() {
  return use(Schema('Claims', ENTITIES));
}

const SECRET = 'ZQX-instance-secret-0123456789abcdef';
const PEPPER = 'ZQX-instance-pepper-0123456789abcdef';

/**
 * Everything reachable from an event argument, as one string: own
 * properties of any object, an error's name, message, stack and cause,
 * the members of a Map or Set, and the bytes of a typed array as text.
 */
function flatten(value: unknown, visited = new WeakSet<object>()): string {
  if (value === null || typeof value !== 'object') return String(value);
  if (visited.has(value)) return '';
  visited.add(value);
  const parts: unknown[] = [];
  if (value instanceof Error) {
    parts.push(value.name, value.message, value.stack, value.cause);
  }
  if (value instanceof Map || value instanceof Set) parts.push([...value]);
  if (ArrayBuffer.isView(value)) {
    parts.push(new TextDecoder().decode(value as Uint8Array));
  }
  for (const key of Reflect.ownKeys(value)) {
    parts.push(String(key), (value as Record<PropertyKey, unknown>)[key]);
  }
  return parts.map((part) => flatten(part, visited)).join(' ');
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
      database: { dialect: 'sqlite', path: dbDir, slowQueryThreshold: 1e-9 },
      secret: SECRET,
      hashPepper: PEPPER,
      cache: { engine: 'MEMORY' },
    });
    for (const event of EVENTS) {
      norm.on(event, (...args: unknown[]) => void seen.push([event, ...args]));
    }
    db = norm.use(Schema('Claims', ENTITIES));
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

  it('no event carries a row value, a filter value, a plaintext or a key', async () => {
    const vault = db.repo('Vault');
    const notes = db.repo('Notes');
    const S = {
      owner: 'ZQX-owner-value',
      plaintext: 'ZQX-encrypted-plaintext',
      pin: 'ZQX-password-value',
      updated: 'ZQX-updated-plaintext',
      lookup: 'ZQX-hashed-lookup-miss',
      cached: 'ZQX-cached-row-value',
      rawParam: 'ZQX-raw-parameter',
      rawText: 'ZQX-raw-sql-literal',
      rawFail: 'ZQX-failing-raw-literal',
      query: 'ZQX-query-filter-value',
      tx: 'ZQX-committed-in-transaction',
      rolledBack: 'ZQX-rolled-back-in-transaction',
      thrown: 'ZQX-thrown-from-callback',
    };
    seen.length = 0;

    await vault.insert({
      id: 1,
      owner: S.owner,
      secret: S.plaintext,
      pin: S.pin,
    });
    // A hashed lookup that hits, one that misses, and plain filters.
    asserts.assertEquals(
      (await vault.find({ '@secret': S.plaintext })).data[0]?.secret,
      S.plaintext,
    );
    await vault.find({ '@secret': S.lookup });
    await vault.count({ '@owner': { $in: [S.owner, S.lookup] } });
    await vault.update({ secret: S.updated }, { '@owner': S.owner });
    // A value the column refuses, and a statement the database refuses.
    await asserts.assertRejects(() =>
      vault.insert({ id: 2, owner: S.owner.repeat(9), secret: 's', pin: 'p' })
    );
    await asserts.assertRejects(() =>
      vault.insert({ id: 3, owner: S.owner, secret: S.lookup, pin: S.pin })
    );
    // A cell that will not decrypt: `decryptError` names the row by its key.
    await vault.insert({
      id: 4,
      owner: 'other',
      secret: S.plaintext,
      pin: 'p',
    });
    await db.raw('UPDATE vault SET secret = :v: WHERE id = 4', { v: 'broken' });
    asserts.assertEquals(
      (await vault.find({ '@id': 4 })).data[0]?.secret,
      null,
    );
    // Raw SQL and a hand-built query, passing and failing.
    await db.raw(`SELECT '${S.rawText}' AS v WHERE :p: <> ''`, {
      p: S.rawParam,
    });
    await asserts.assertRejects(() =>
      db.raw(`SELECT '${S.rawFail}' FROM no_such_table`)
    );
    await db.query({
      type: 'SELECT',
      table: 'vault',
      columns: ['id', 'owner'],
      projection: { '@id': true },
      where: { '@owner': S.query },
    });
    // A cached read, twice: the second is a `cacheHit`.
    await notes.insert({ id: 1, body: S.cached });
    await notes.find({ '@body': S.cached });
    await notes.find({ '@body': S.cached });
    // A committed and a rolled-back transaction.
    await db.transaction(async (tx) => {
      await tx.repo('Notes').insert({ id: 2, body: S.tx });
      await tx.repo('Vault').delete({ '@owner': S.owner });
    });
    await asserts.assertRejects(() =>
      db.transaction(async (tx) => {
        await tx.repo('Notes').insert({ id: 3, body: S.rolledBack });
        throw new Boom(S.thrown);
      }), Boom);

    const names = new Set(seen.map(([event]) => event));
    for (
      const expected of [
        'call',
        'cacheHit',
        'query',
        'slowQuery',
        'warning',
        'decryptError',
        'transactionBegin',
        'transactionCommit',
        'transactionRollback',
      ]
    ) {
      asserts.assert(names.has(expected), `no '${expected}' event fired`);
    }
    const text = seen.map((args) => flatten(args)).join('\n');
    for (const needle of [...Object.values(S), SECRET, PEPPER]) {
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
