/**
 * A list of JSON values through an unprojected to-many relation, against
 * REAL databases — SQLite, Postgres, MariaDB and MongoDB. The filter runs
 * as an EXISTS subquery, and the list must be met by the same related row
 * as the relation's other conditions. Engines that are unreachable are
 * skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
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
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_jsonlist`;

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

const Orders = Entity('jl_orders', { id: Column.integer() }, { pk: ['id'] });
const Items = Entity('jl_items', {
  id: Column.integer(),
  orderId: Column.integer(),
  meta: Column.json(),
}, {
  pk: ['id'],
  fk: { Order: { model: 'Orders', on: { orderId: 'id' }, reverseAs: 'Items' } },
});
const open = (norm: Norm) => norm.use(Schema('JsonList', { Orders, Items }));

type Admin = {
  connect(): Promise<unknown>;
  ping(): Promise<boolean>;
  disconnect(): Promise<unknown>;
};

type Fixture = {
  name: string;
  admin?: Admin;
  /** Creates the database and returns its config. */
  open(): Promise<DatabaseConfig>;
  /** Drops the database. */
  drop(): Promise<void>;
};

const pgAdmin = new PostgresEngine('norm-jsonlist-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-jsonlist-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-jsonlist-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-jsonlist-' });
      return { dialect: 'sqlite', path: sqliteDir };
    },
    drop: () => removeDir(sqliteDir, { recursive: true }),
  },
  {
    name: 'postgres',
    admin: pgAdmin,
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

for (const fx of FIXTURES) {
  const name = `norm JSON list through a to-many relation — live ${fx.name}`;
  if (!(await reachable(fx.admin))) {
    await fx.admin?.disconnect().catch(() => {});
    const why = `${fx.name} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }

  describe(name, () => {
    let norm: Norm | undefined;
    let dir = '';

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it("one related row meets the list and the relation's other conditions", async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-jsonlist-mig-' });
      norm = new Norm({ name: `jsonlist-${fx.name}`, database: config });
      const db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      await db.repo('Orders').insert([{ id: 1 }]);
      await db.repo('Items').insert([
        { id: 1, orderId: 1, meta: { a: 1 } },
        { id: 2, orderId: 1, meta: { a: 2 } },
      ]);
      for (
        const [filter, expected] of [
          [{ '@Items.@id': 2, '@Items.@meta': { $in: [{ a: 1 }] } }, 0],
          [{ '@Items.@id': 2, '@Items.@meta': { $in: [{ a: 2 }] } }, 1],
          [{ '@Items.@id': 2, '@Items.@meta': { $nin: [{ a: 2 }] } }, 0],
          [{ '@Items.@id': 2, '@Items.@meta': { $nin: [{ a: 1 }] } }, 1],
        ] as Array<[Record<string, unknown>, number]>
      ) {
        const found = await db.repo('Orders').find(filter as never);
        asserts.assertEquals(
          found.data.length,
          expected,
          JSON.stringify(filter),
        );
      }
    });
  });
}
