/**
 * A scoped upsert's scope check against REAL databases (SQLite, Postgres,
 * MariaDB and MongoDB) compares key and scope values that spell
 * `@column` as data. Read as a column, such a value let one tenant's
 * upsert overwrite another tenant's row, and refused a write that
 * collided with nothing. Engines that are unreachable are skipped, not
 * failed, unless `LIVE_DB_REQUIRED=true`.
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
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  NormQueryError,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_scoped_data`;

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

/** A single-column key with no scope in it. */
const Tickets = Entity('sd_tickets', {
  id: Column.integer(),
  orgId: Column.integer(),
  extKey: Column.varchar(64),
  status: Column.varchar(20),
}, { pk: ['id'], unique: { extKey: ['extKey'] } });
/** A composite key with no scope in it, and a text scope column. */
const Notes = Entity('sd_notes', {
  id: Column.integer(),
  org: Column.varchar(20),
  extKey: Column.varchar(64),
  lang: Column.varchar(5),
  body: Column.varchar(20),
}, { pk: ['id'], unique: { extLang: ['extKey', 'lang'] } });
const open = (norm: Norm) =>
  norm.use(Schema('ScopedUpsertData', { Tickets, Notes }));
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

const pgAdmin = new PostgresEngine('norm-scoped-data-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-scoped-data-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-scoped-data-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-scoped-data-' });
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
  const name =
    `norm scoped upsert compares '@' values as data — live ${fx.name}`;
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
    let db: Db | undefined;
    let dir = '';

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('refuses an upsert onto another tenant row by a single-column key', async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-scoped-data-mig-' });
      norm = new Norm({ name: `scoped-data-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      const victim = { id: 9, orgId: 99, extKey: '@status', status: 'open' };
      await db.repo('Tickets').insert(victim);

      const org42 = db.scope({ '@orgId': 42 });
      // One row, then a batch, which the check reads with a list.
      for (
        const rows of [
          [{ id: 500, extKey: '@status', status: 'stolen' }],
          [
            { id: 500, extKey: '@status', status: 'stolen' },
            { id: 501, extKey: 'K-501', status: 'new' },
          ],
        ]
      ) {
        await asserts.assertRejects(
          () =>
            org42.repo('Tickets').upsert(rows, { conflictKeys: ['extKey'] }),
          NormQueryError,
          'OUTSIDE the active scope',
        );
      }
      asserts.assertEquals((await db.repo('Tickets').find({})).data, [victim]);
    });

    it('lets through an upsert whose key spells its own column', async () => {
      // Read as a column, '@extKey' matched every row, tenant 99's too.
      const org42 = db!.scope({ '@orgId': 42 });
      const r = await org42.repo('Tickets').upsert(
        { id: 600, extKey: '@extKey', status: 'new' },
        { conflictKeys: ['extKey'] },
      );
      asserts.assertEquals(r.count, 1);
      const back = await db!.repo('Tickets').find({ '@id': 600 });
      asserts.assertEquals(back.data[0]?.orgId, 42);
    });

    it('refuses an upsert onto another tenant row by a composite key', async () => {
      const victim = {
        id: 1,
        org: 'acme',
        extKey: '@body',
        lang: 'en',
        body: 'secret',
      };
      await db!.repo('Notes').insert(victim);
      await asserts.assertRejects(
        () =>
          db!.scope({ '@org': 'evil' }).repo('Notes').upsert(
            { id: 50, extKey: '@body', lang: 'en', body: 'stolen' },
            { conflictKeys: ['extKey', 'lang'] },
          ),
        NormQueryError,
        'OUTSIDE the active scope',
      );
      asserts.assertEquals(
        (await db!.repo('Notes').find({ '@id': 1 })).data,
        [victim],
      );
    });

    it('lets a tenant whose scope value spells a column upsert its own row', async () => {
      // Read as a column, the scope '@body' differed from the row's body,
      // so the tenant's own row looked like another tenant's.
      const notes = db!.scope({ '@org': '@body' }).repo('Notes');
      await notes.insert({ id: 2, extKey: 'N-2', lang: 'en', body: 'v1' });
      await notes.upsert(
        { id: 2, extKey: 'N-2', lang: 'en', body: 'v2' },
        { conflictKeys: ['extKey', 'lang'] },
      );
      const back = await db!.repo('Notes').find({ '@id': 2 });
      asserts.assertEquals(back.data[0]?.org, '@body');
      asserts.assertEquals(back.data[0]?.body, 'v2');
    });
  });
}
