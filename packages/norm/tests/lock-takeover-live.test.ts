/**
 * On a REAL MongoDB, which has no advisory lock, a migrator that stopped
 * long enough for another to take its locks over stops with `LOCK_LOST`
 * before its next statement instead of re-running a version the other
 * already applied, and migrators with their own migrations folders
 * exclude each other through the lock row. Skipped when the server in
 * `packages/norm/.env` is unreachable; with `LIVE_DB_REQUIRED=true` that
 * fails the run instead.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/mongo';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { NormMigrationError } from '../errors/mod.ts';
import type { Executor } from '../executor.ts';
import { Migrator, TableLock } from '../migrations/mod.ts';
import { PROGRESS_TABLE_NAME } from '../migrations/progress.ts';
import { runtimeOf } from '../Norm.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_lock_takeover`;
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || 'admin',
};

const Items = (index?: 'a' | 'b') =>
  Entity('lt_items', {
    id: Column.integer(),
    a: Column.integer(),
    b: Column.integer(),
  }, { pk: ['id'], ...(index ? { index: { ix: [index] } } : {}) });

const admin = new MongoEngine('norm-lock-takeover-live-admin', {
  ...MONGO,
  database: DATABASE,
});
let up = false;
try {
  await admin.connect();
  up = await admin.ping();
} catch {
  up = false;
}

if (!up) {
  await admin.disconnect().catch(() => {});
  const why = `mongo at ${MONGO.host}:${MONGO.port} unreachable`;
  describe('norm.lock-takeover-live', () => {
    it(`SKIPPED — ${why}`, () => requireLive(why));
  });
} else {
  describe('norm.lock-takeover-live', () => {
    afterAll(async () => {
      await (await admin.db()).dropDatabase();
      await admin.disconnect();
    });

    it('a migrator whose lock was taken over stops with LOCK_LOST and leaves the index the other applied', async () => {
      await (await admin.db()).dropDatabase();
      const dir = await makeTempDir({ prefix: 'norm-lock-takeover-' });
      const database = {
        dialect: 'mongo' as const,
        ...MONGO,
        database: DATABASE,
      };
      const a = new Norm({ database });
      const b = new Norm({ database });
      try {
        const v1 = b.use(Schema('App', { Items: Items('a') }));
        await new Migrator(v1, { dir }).snapshot();
        await new Migrator(v1, { dir }).apply();
        // v2 drops index `ix`; v3 creates a new `ix` on another column.
        const v2 = b.use(Schema('App', { Items: Items() }));
        await new Migrator(v2, { dir }).snapshot();
        const v3 = b.use(Schema('App', { Items: Items('b') }));
        await new Migrator(v3, { dir }).snapshot();

        // A stops after taking the lock, before v2's DROP_INDEX. Its lock
        // is re-stamped every 5 minutes (the default lockStaleMs), so
        // within this test it is never re-stamped, as if A's process were
        // stopped; B judges it stale after 300ms.
        const dbA = a.use(Schema('App', { Items: Items('b') }));
        const rt = runtimeOf(dbA) as { executor: Executor };
        const real = rt.executor;
        let paused!: () => void;
        const stopped = new Promise<void>((r) => paused = r);
        let resume!: () => void;
        const resumed = new Promise<void>((r) => resume = r);
        rt.executor = {
          ...real,
          execute: async (q, txId) => {
            if (q.type === 'SELECT' && q.table === PROGRESS_TABLE_NAME) {
              paused();
              await resumed;
            }
            return real.execute(q, txId);
          },
        } as Executor;
        const applying = new Migrator(dbA, { dir }).apply({ allowDrop: true })
          .catch((e) => e);
        await stopped;
        const migB = new Migrator(v3, { dir, lockStaleMs: 300 });
        asserts.assertEquals(
          (await migB.apply({ allowDrop: true })).applied,
          [2, 3],
        );
        resume();
        const err = await applying;
        asserts.assertInstanceOf(err, NormMigrationError);
        asserts.assertEquals(err.code, 'LOCK_LOST');
        const keys = (await (await admin.db()).collection('lt_items')
          .indexes()).filter((i) => i.name !== '_id_').map((i) => i.key);
        asserts.assertEquals(keys.filter((k) => 'b' in k).length, 1);
        asserts.assertEquals((await migB.status()).dbVersion, 3);
        asserts.assertEquals((await migB.verify()).findings, []);
      } finally {
        await a.disconnect().catch(() => {});
        await b.disconnect().catch(() => {});
        await removeDir(dir, { recursive: true });
      }
    });

    it('two migrators with their own migrations folders, as on two hosts, exclude each other', async () => {
      await (await admin.db()).dropDatabase();
      const dirA = await makeTempDir({ prefix: 'norm-lock-host-a-' });
      const dirB = await makeTempDir({ prefix: 'norm-lock-host-b-' });
      const database = {
        dialect: 'mongo' as const,
        ...MONGO,
        database: DATABASE,
      };
      const a = new Norm({ database });
      const b = new Norm({ database });
      try {
        const dbA = a.use(Schema('App', { Items: Items('a') }));
        const dbB = b.use(Schema('App', { Items: Items('a') }));
        await new Migrator(dbA, { dir: dirA }).snapshot();
        await new Migrator(dbB, { dir: dirB }).snapshot();
        const rt = runtimeOf(dbA) as { executor: Executor };
        const real = rt.executor;
        let paused!: () => void;
        const stopped = new Promise<void>((r) => paused = r);
        let resume!: () => void;
        const resumed = new Promise<void>((r) => resume = r);
        rt.executor = {
          ...real,
          execute: async (q, txId) => {
            if (q.type === 'SELECT' && q.table === PROGRESS_TABLE_NAME) {
              paused();
              await resumed;
            }
            return real.execute(q, txId);
          },
        } as Executor;
        const applying = new Migrator(dbA, { dir: dirA }).apply();
        await stopped;
        const err = await asserts.assertRejects(
          () => new Migrator(dbB, { dir: dirB }).apply({ lockTimeoutMs: 300 }),
          NormMigrationError,
        );
        asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
        resume();
        asserts.assertEquals((await applying).applied, [1]);
        asserts.assertEquals(
          (await new Migrator(dbB, { dir: dirB }).apply()).applied,
          [],
        );
      } finally {
        await a.disconnect().catch(() => {});
        await b.disconnect().catch(() => {});
        await removeDir(dirA, { recursive: true });
        await removeDir(dirB, { recursive: true });
      }
    });

    it('of two TableLocks claiming at once, one holds the lock', async () => {
      await (await admin.db()).dropDatabase();
      const norm = new Norm({
        database: { dialect: 'mongo', ...MONGO, database: DATABASE },
      });
      try {
        const db = norm.use(Schema('App', { Items: Items() }));
        const locks = [new TableLock(db), new TableLock(db)];
        const claims = await Promise.allSettled(
          locks.map((lock) => lock.acquire(300)),
        );
        asserts.assertEquals(
          claims.filter((c) => c.status === 'fulfilled').length,
          1,
        );
        asserts.assertEquals(locks.filter((lock) => lock.held).length, 1);
        await Promise.all(locks.map((lock) => lock.release()));
      } finally {
        await norm.disconnect().catch(() => {});
      }
    });
  });
}
