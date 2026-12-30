/**
 * `Column.json(Guardian.array(...))` against REAL databases — SQLite,
 * Postgres, MariaDB and MongoDB: a list is written, read, updated and
 * filtered as one value. Engines that are unreachable are skipped, not
 * failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * Each server gets a database of its own, dropped afterwards.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { PostgresEngine } from '@tundralibs/drivers/postgres';
import { Guardian } from '@tundralibs/guardian';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/mongo';
import '@tundralibs/norm/engines/postgres';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  NormValidationError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_json_list`;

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

const Pages = Entity('jl_pages', {
  id: Column.integer(),
  tags: Column.json(Guardian.array(Guardian.string())).default([]),
  menu: Column.json(
    Guardian.array(
      Guardian.object({ label: Guardian.string(), rank: Guardian.number() }),
    ),
  ).nullable(),
  secret: Column.json(Guardian.array(Guardian.string())).nullable().encrypt(),
  meta: Column.json<{ plan: string }>().nullable(),
}, { pk: ['id'] });
const open = (norm: Norm) => norm.use(Schema('JsonList', { Pages }));
type Db = ReturnType<typeof open>;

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

const pgAdmin = new PostgresEngine('norm-json-list-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-json-list-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-json-list-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-json-list-' });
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

// Quotes, a backslash, a brace, a comma, and text that spells JSON.
const TAGS = ['a', 'b,c', `q"'\\{}`, 'null', '1', '["x"]', 'ünï'];
const MENU = [{ label: 'Home', rank: 1 }, { label: 'A "b"', rank: 2.5 }];

for (const fx of FIXTURES) {
  const name = `norm JSON list column — live ${fx.name}`;
  if (!(await reachable(fx.admin))) {
    await fx.admin?.disconnect().catch(() => {});
    const why = `${fx.name} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }

  describe(name, () => {
    let norm: Norm;
    let db: Db;
    let dir = '';
    const pages = () => db.repo('Pages');
    const ids = async (
      filter: Parameters<ReturnType<typeof pages>['find']>[0],
    ) =>
      (await pages().find(filter, { orderBy: { '@id': 'ASC' } })).data
        .map((row) => row.id);

    beforeAll(async () => {
      dir = await makeTempDir({ prefix: 'norm-json-list-mig-' });
      const config = await fx.open();
      norm = new Norm({
        name: `json-list-${fx.name}`,
        database: config,
        secret: 'json-list-secret',
      });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      await pages().insert([
        { id: 1, tags: TAGS, menu: MENU, secret: ['s1', 's2'] },
        { id: 2, tags: ['z'], meta: { plan: 'pro' } },
        { id: 3 },
        { id: 4, tags: ['z', 'y'] },
      ]);
    });

    afterAll(async () => {
      await norm.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      await removeDir(dir, { recursive: true });
    });

    it('returns each list as it was written', async () => {
      const rows = (await pages().find({}, { orderBy: { '@id': 'ASC' } })).data;
      asserts.assertEquals(rows.map((row) => row.tags), [
        TAGS,
        ['z'],
        [],
        ['z', 'y'],
      ]);
      asserts.assertEquals(rows.map((row) => row.menu), [
        MENU,
        null,
        null,
        null,
      ]);
      asserts.assertEquals(rows[0]!.secret, ['s1', 's2']);
    });

    it('filters a list as a whole value', async () => {
      asserts.assertEquals(await ids({ '@tags': { $eq: ['z'] } }), [2]);
      asserts.assertEquals(await ids({ '@tags': { $eq: TAGS } }), [1]);
      asserts.assertEquals(await ids({ '@tags': { $eq: [] } }), [3]);
      asserts.assertEquals(await ids({ '@tags': { $eq: ['y', 'z'] } }), []);
      asserts.assertEquals(await ids({ '@tags': { $ne: ['z'] } }), [1, 3, 4]);
      asserts.assertEquals(
        await ids({ '@tags': { $in: [['z'], [], ['nope']] } }),
        [2, 3],
      );
      asserts.assertEquals(await ids({ '@menu': { $eq: MENU } }), [1]);
      asserts.assertEquals(await ids({ '@menu': { $null: true } }), [2, 3, 4]);
    });

    it('updates and upserts a list', async () => {
      await pages().update({ tags: ['new', 'n2'], menu: [] }, { '@id': 4 });
      await pages().upsert({ id: 3, tags: ['up'] }, { conflictKeys: ['id'] });
      const rows = (await pages().find({ '@id': { $gte: 3 } }, {
        orderBy: { '@id': 'ASC' },
      })).data;
      asserts.assertEquals(rows.map((row) => row.tags), [['up'], [
        'new',
        'n2',
      ]]);
      asserts.assertEquals(rows[1]!.menu, []);
    });

    it('refuses a wrong item, and a list in a column without a schema', async () => {
      const wrong = await asserts.assertRejects(
        () => pages().insert({ id: 9, tags: ['a', { b: 1 } as never] }),
        NormValidationError,
      );
      asserts.assertEquals(wrong.context.issues[0]!.path, 'tags.1');
      await asserts.assertRejects(
        () => pages().insert({ id: 9, meta: ['a'] as never }),
        NormValidationError,
        'must be a non-array object',
      );
    });
  });
}
