/**
 * The migration advisory lock is lost mid-apply against a REAL Postgres
 * and MariaDB: the server closes the connection that took it while the
 * second version runs. Skipped when the server in `packages/norm/.env`
 * (`POSTGRES_*`, `MARIA_*`) is unreachable; with `LIVE_DB_REQUIRED=true`
 * that fails the run instead.
 *
 * `_norm_migrations` is one table per database, so each engine gets a
 * database of its own, dropped afterwards.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { PostgresEngine } from '@tundralibs/drivers/postgres';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/postgres';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { NormMigrationError } from '../errors/mod.ts';
import type { Executor } from '../executor.ts';
import { dirSource, Migrator } from '../migrations/mod.ts';
import { runtimeOf } from '../Norm.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm'}_lock_lost`;
const PG = {
  host: env.get('POSTGRES_HOST') || 'localhost',
  port: Number.parseInt(env.get('POSTGRES_PORT') || '5432', 10),
  username: env.get('POSTGRES_USERNAME') || env.get('POSTGRES_USER') ||
    'postgres',
  password: env.get('POSTGRES_PASSWORD') || undefined,
};
const MARIA = {
  host: env.get('MARIA_HOST') || 'localhost',
  port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
  username: env.get('MARIA_USERNAME') || env.get('MARIA_USER') || 'root',
  password: env.get('MARIA_PASSWORD') || undefined,
};

type Admin = {
  connect(): Promise<unknown>;
  ping(): Promise<boolean>;
  disconnect(): Promise<unknown>;
  execute<R extends Record<string, unknown>>(
    query: { sql: string },
  ): Promise<{ data: R[] }>;
};

type Fixture = {
  dialect: 'postgres' | 'maria';
  server: typeof PG;
  admin: Admin;
  /** The session holding the migration lock, or `null`. */
  holder: string;
  /** Ends session `id`. */
  kill: (id: unknown) => string;
  /** Whether the version in flight stays in the schema. */
  ddlStays: boolean;
  timeout: string;
};

const FIXTURES: Fixture[] = [
  {
    dialect: 'postgres',
    server: PG,
    admin: new PostgresEngine('norm-lock-lost-admin', {
      ...PG,
      database: env.get('POSTGRES_DB') || 'postgres',
    }),
    holder: `SELECT max(l.pid) AS id FROM pg_locks l
      JOIN pg_database d ON d.oid = l.database
      WHERE l.locktype = 'advisory' AND d.datname = '${DATABASE}'`,
    kill: (id) => `SELECT pg_terminate_backend(${id})`,
    ddlStays: false,
    timeout: 'idle_in_transaction_session_timeout',
  },
  {
    dialect: 'maria',
    server: MARIA,
    admin: new MariaEngine('norm-lock-lost-admin', {
      ...MARIA,
      database: 'mysql',
    }),
    holder: `SELECT IS_USED_LOCK('norm:migrator') AS id`,
    kill: (id) => `KILL ${id}`,
    ddlStays: true,
    timeout: 'wait_timeout',
  },
];

const A = Entity('ll_a', { Id: Column.integer() }, { pk: ['Id'] });
const B = Entity('ll_b', { Id: Column.integer() }, { pk: ['Id'] });

for (const fx of FIXTURES) {
  const { admin } = fx;
  const available = await (async () => {
    try {
      await admin.connect();
      return await admin.ping();
    } catch {
      return false;
    }
  })();
  if (!available) await admin.disconnect().catch(() => {});
  const name = `norm.lock-lost-live ${fx.dialect}`;

  if (!available) {
    const why =
      `${fx.dialect} at ${fx.server.host}:${fx.server.port} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }

  describe(name, () => {
    afterAll(async () => {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.disconnect();
    });

    it('apply() stops with LOCK_LOST when the server closes the lock connection, and the next apply finishes', async () => {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
      const dir = await makeTempDir({ prefix: 'norm-lock-lost-' });
      const norm = new Norm({
        database: {
          dialect: fx.dialect,
          ...fx.server,
          database: DATABASE,
          pool: { max: 2 },
        },
      });
      const holder = async () =>
        (await admin.execute<{ id: unknown }>({ sql: fx.holder })).data[0]?.id;
      try {
        await new Migrator(norm.use(Schema('App', { A })), { dir }).snapshot();
        const db = norm.use(Schema('App', { A, B }));
        // Close the lock connection from another session just before
        // the second version's table is created.
        const rt = runtimeOf(db) as { executor: Executor };
        const real = rt.executor;
        let killed = false;
        rt.executor = {
          ...real,
          ddl: async (q, txId) => {
            if (!killed && (q as { table?: string }).table === 'll_b') {
              killed = true;
              await admin.execute({ sql: fx.kill(await holder()) });
              while ((await holder()) != null) {
                await new Promise((r) => setTimeout(r, 50));
              }
            }
            return real.ddl(q, txId);
          },
        };
        const mig = new Migrator(db, { dir });
        await mig.snapshot();

        const err = await asserts.assertRejects(
          () => mig.apply(),
          NormMigrationError,
        );
        asserts.assertEquals(err.code, 'LOCK_LOST');
        asserts.assertStringIncludes(err.message, fx.timeout);
        asserts.assertEquals((await mig.status()).dbVersion, 1);
        const tables = async () =>
          (await db.raw<{ t: string }>(
            `SELECT table_name AS t FROM information_schema.tables
             WHERE table_name IN ('ll_a', 'll_b') AND table_schema IN
               ('public', '${DATABASE}') ORDER BY 1`,
          )).data.map((row) => row.t);
        asserts.assertEquals(
          await tables(),
          fx.ddlStays ? ['ll_a', 'll_b'] : ['ll_a'],
        );

        asserts.assertEquals((await mig.apply()).applied, [2]);
        asserts.assertEquals(await tables(), ['ll_a', 'll_b']);
      } finally {
        await norm.disconnect().catch(() => {});
        await removeDir(dir, { recursive: true });
      }
    });

    it('on a one-connection pool, a second migrator with no lock of its own waits for the advisory lock', async () => {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
      const dir = await makeTempDir({ prefix: 'norm-lock-one-conn-' });
      const norm = new Norm({
        database: {
          dialect: fx.dialect,
          ...fx.server,
          database: DATABASE,
          pool: { max: 1 },
        },
      });
      try {
        const db = norm.use(Schema('App', { A }));
        await new Migrator(db, { dir }).snapshot();
        // The first migrator stops at its first statement outside a
        // transaction, with the one connection free.
        let paused!: () => void;
        const stopped = new Promise<void>((r) => paused = r);
        let resume!: () => void;
        const resumed = new Promise<void>((r) => resume = r);
        const rt = runtimeOf(db) as { executor: Executor };
        const real = rt.executor;
        let first = true;
        rt.executor = {
          ...real,
          ddl: async (q, txId) => {
            if (first && txId === undefined) {
              first = false;
              paused();
              await resumed;
            }
            return real.ddl(q, txId);
          },
        };
        const source = () => ({ source: dirSource(dir) });
        const applying = new Migrator(db, source()).apply();
        await stopped;
        const err = await asserts.assertRejects(
          () => new Migrator(db, source()).apply({ lockTimeoutMs: 500 }),
          NormMigrationError,
        );
        asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
        resume();
        asserts.assertEquals((await applying).applied, [1]);
      } finally {
        await norm.disconnect().catch(() => {});
        await removeDir(dir, { recursive: true });
      }
    });
  });
}
