/**
 * `upsert(..., { updateOnConflict: [] })` on a JSON conflict key against
 * REAL databases — SQLite, Postgres, MariaDB and MongoDB: the rows a
 * conflict leaves alone are read by their JSON value the way a filter on
 * the column compares it, and each row passed gets its own row back.
 * Engines that are unreachable are skipped, not failed, unless
 * `LIVE_DB_REQUIRED=true`.
 *
 * Each server gets a database of its own, dropped afterwards.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { PostgresEngine } from '@tundralibs/drivers/postgres';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/mongo';
import '@tundralibs/norm/engines/postgres';
import '@tundralibs/norm/engines/sqlite';
import { Column, type DatabaseConfig, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { onMysql } from './onMysql.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_upsert_json`;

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
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || 'admin',
};

const Docs = Entity('ujk_docs', {
  id: Column.integer(),
  meta: Column.json().nullable(),
}, { pk: ['id'], unique: { meta: ['meta'] } });
const open = (norm: Norm) => norm.use(Schema('UpsertJson', { Docs }));
type Db = ReturnType<typeof open>;

type Admin = {
  connect(): Promise<unknown>;
  ping(): Promise<boolean>;
  disconnect(): Promise<unknown>;
};

type Fixture = {
  name: string;
  admin?: Admin;
  /** Whether the engine holds an object with its keys in another order
   * as the same value: Postgres `jsonb` does, text and BSON do not. */
  keyOrderFree: boolean;
  /** Creates the database and returns its config. */
  open(): Promise<DatabaseConfig>;
  /** Drops the database. */
  drop(): Promise<void>;
};

const pgAdmin = new PostgresEngine('norm-upsert-json-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-upsert-json-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-upsert-json-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    keyOrderFree: false,
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-upsert-json-' });
      return { dialect: 'sqlite', path: sqliteDir };
    },
    drop: () => removeDir(sqliteDir, { recursive: true }),
  },
  {
    name: 'postgres',
    admin: pgAdmin,
    keyOrderFree: true,
    open: async () => {
      await pgAdmin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await pgAdmin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
      return { dialect: 'postgres', ...PG, database: DATABASE };
    },
    drop: async () => {
      await pgAdmin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
    },
  },
  {
    name: 'maria',
    admin: mariaAdmin,
    keyOrderFree: false,
    open: async () => {
      await mariaAdmin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await mariaAdmin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
      return { dialect: 'maria', ...MARIA, database: DATABASE };
    },
    drop: async () => {
      await mariaAdmin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
    },
  },
  {
    name: 'mongo',
    admin: mongoAdmin,
    keyOrderFree: false,
    open: async () => {
      await (await mongoAdmin.db()).dropDatabase();
      return { dialect: 'mongo', ...MONGO, database: DATABASE };
    },
    drop: async () => {
      await (await mongoAdmin.db()).dropDatabase();
    },
  },
];

const reachable = async (admin?: Admin) => {
  if (admin === undefined) return true;
  try {
    await admin.connect();
    return await admin.ping();
  } catch {
    return false;
  }
};

// Keys in the order Postgres `jsonb` keeps them, shorter first, so every
// engine returns the object as it was written.
const PLAN = { a: 1, tags: ['x', { b: 2 }] };
const leave = { conflictKeys: ['meta'], updateOnConflict: [] } as const;

for (const fx of FIXTURES) {
  const name = `norm upsert on a JSON conflict key — live ${fx.name}`;
  if (!(await reachable(fx.admin))) {
    await fx.admin?.disconnect().catch(() => {});
    const why = `${fx.name} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }
  if (
    fx.admin === mariaAdmin &&
    await onMysql((sql) => mariaAdmin.execute({ sql }))
  ) {
    await mariaAdmin.disconnect();
    describe(name, () => {
      it({
        name: 'SKIPPED — MySQL cannot index a JSON column',
        ignore: true,
        fn() {},
      });
    });
    continue;
  }

  describe(name, () => {
    let norm: Norm | undefined;
    let db: Db | undefined;
    let dir = '';
    let queries = 0;
    const docs = () => db!.repo('Docs');

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('writes a row whose JSON key is new', async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-upsert-json-mig-' });
      norm = new Norm({ name: `upsert-json-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      norm.on('query', () => void queries++);

      for (const [id, meta] of [[1, PLAN], [2, {}]] as const) {
        const r = await docs().upsert({ id, meta }, leave);
        asserts.assertEquals(r.count, 1);
        asserts.assertEquals(r.data.map((row) => [row.id, row.meta]), [
          [id, meta],
        ]);
      }
    });

    it('returns the existing row for a conflict, with one read and one upsert', async () => {
      for (const [id, meta] of [[1, PLAN], [2, {}]] as const) {
        const before = queries;
        const r = await docs().upsert({ id: id + 10, meta }, leave);
        asserts.assertEquals(r.count, 0, 'nothing was written');
        asserts.assertEquals(r.data.map((row) => [row.id, row.meta]), [
          [id, meta],
        ]);
        asserts.assertEquals(queries - before, 2);
      }
    });

    it('returns each row of a batch once, in the order passed', async () => {
      const before = queries;
      const r = await docs().upsert([
        { id: 3, meta: { n: 1 } },
        { id: 13, meta: PLAN },
        { id: 4, meta: { n: 2 } },
        { id: 14, meta: {} },
      ], leave);
      asserts.assertEquals(r.count, 2, 'only the new rows were written');
      asserts.assertEquals(r.data.map((row) => row.id), [3, 1, 4, 2]);
      asserts.assertEquals(queries - before, 2);
    });

    // MongoDB refuses a NULL conflict key before writing.
    if (fx.name !== 'mongo') {
      it('writes each row of a batch whose JSON key is NULL', async () => {
        const r = await docs().upsert([
          { id: 5, meta: null },
          { id: 15, meta: PLAN },
          { id: 6, meta: null },
        ], leave);
        asserts.assertEquals(r.count, 2, 'a NULL never conflicts');
        asserts.assertEquals(r.data.map((row) => row.id), [5, 1, 6]);
      });
    }

    it(
      fx.keyOrderFree
        ? 'matches an object with its keys in another order'
        : 'writes an object with its keys in another order as a new value',
      async () => {
        const r = await docs().upsert({
          id: 7,
          meta: { tags: PLAN.tags, a: PLAN.a },
        }, leave);
        asserts.assertEquals(r.count, fx.keyOrderFree ? 0 : 1);
        asserts.assertEquals(
          r.data.map((row) => row.id),
          [fx.keyOrderFree ? 1 : 7],
        );
      },
    );
  });
}
