/**
 * SQLite has one connection and an open transaction holds it. A call on
 * the outer handle from inside that transaction's callback fails at
 * once; a call from any other async context waits for the connection.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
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

const Items = Entity('oh_items', { id: Column.integer() }, { pk: ['id'] });
const App = Schema('OuterHandle', { Items });
type Db = NormDb<(typeof App)['entities']>;

describe('norm: the outer handle inside a transaction callback (live sqlite)', () => {
  let norm: Norm;
  let db: Db;
  const dirs: string[] = [];
  const dir = async () => {
    dirs.push(await makeTempDir({ prefix: 'norm-outer-handle-' }));
    return dirs[dirs.length - 1]!;
  };
  const ids = async () =>
    (await db.repo('Items').find(undefined, { orderBy: { '@id': 'ASC' } }))
      .data.map((r) => r.id);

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

  const outerCalls: Array<[string, (outer: Db) => Promise<unknown>]> = [
    ['repo read', (outer) => outer.repo('Items').count()],
    ['repo write', (outer) => outer.repo('Items').insert({ id: 99 })],
    ['raw', (outer) => outer.raw('SELECT 1 AS n')],
    ['transaction', (outer) => outer.transaction(() => Promise.resolve(0))],
    [
      'a scoped copy',
      (outer) => outer.scope({ '@id': 1 }).repo('Items').count(),
    ],
  ];
  for (const [name, call] of outerCalls) {
    it(`${name} on the outer handle inside the callback fails at once`, async () => {
      const err = await asserts.assertRejects(
        () =>
          db.transaction(async (tx) => {
            await tx.repo('Items').insert({ id: 1 });
            await call(db);
          }),
        NormUnsupportedError,
        'outer handle from inside a transaction callback',
      );
      asserts.assertEquals(err.context.dialect, 'sqlite');
      // The callback threw, so the transaction rolled back and the
      // connection is free again.
      asserts.assertEquals(await ids(), []);
    });
  }

  it('a call from outside the callback waits for the connection and then runs', async () => {
    let entered!: () => void;
    const inCallback = new Promise<void>((r) => entered = r);
    let release!: () => void;
    const gate = new Promise<void>((r) => release = r);
    const tx = db.transaction(async (t) => {
      await t.repo('Items').insert({ id: 2 });
      entered();
      await gate;
    });
    await inCallback;
    // Not started by the callback: it queues behind the transaction.
    let settled = false;
    const outside = ids().finally(() => settled = true);
    await new Promise((r) => setTimeout(r, 30));
    asserts.assertEquals(settled, false);
    release();
    await tx;
    asserts.assertEquals(await outside, [2]);
    await db.repo('Items').delete({ '@id': 2 });
  });

  it('work the callback left behind runs on the outer handle once the transaction has ended', async () => {
    let late!: Promise<number[]>;
    let fire!: () => void;
    const fired = new Promise<void>((r) => fire = r);
    await db.transaction(async (tx) => {
      await tx.repo('Items').insert({ id: 3 });
      // Scheduled inside the callback, so it carries its async context.
      late = fired.then(() => ids());
    });
    fire();
    asserts.assertEquals(await late, [3]);
    await db.repo('Items').delete({ '@id': 3 });
  });

  it('the tx handle and its savepoints work as before', async () => {
    await db.transaction(async (tx) => {
      await tx.repo('Items').insert({ id: 4 });
      await tx.transaction(async (sp) => {
        await sp.repo('Items').insert({ id: 5 });
      });
      asserts.assertEquals((await tx.repo('Items').count()).count, 2);
    });
    asserts.assertEquals(await ids(), [4, 5]);
  });
});
