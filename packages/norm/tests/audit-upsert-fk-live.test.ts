/**
 * An upsert whose conflict update fires a foreign key's `ON UPDATE
 * CASCADE`, against REAL databases — SQLite, Postgres, MariaDB and
 * MongoDB. The audited rows the database changes get a new version,
 * also when a conflict key comes from a default expression. Engines that are unreachable are skipped, not failed, unless
 * `LIVE_DB_REQUIRED=true`.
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
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import '@tundralibs/norm/engines/mongo';
import '@tundralibs/norm/engines/postgres';
import '@tundralibs/norm/engines/sqlite';
import { Column, type DatabaseConfig, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_upsertfk`;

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

const Orgs = Entity('uf_orgs', {
  id: Column.integer(),
  code: Column.varchar(10),
}, { pk: ['id'], unique: { code: ['code'] } });
const Badges = Entity('uf_badges', {
  id: Column.integer(),
  orgCode: Column.varchar(10),
}, {
  pk: ['id'],
  fk: { Org: { model: 'Orgs', on: { orgCode: 'code' }, onUpdate: 'CASCADE' } },
  audit: { name: 'UfBadgeAudit' },
});
// Each conflict key comes from a default expression the database runs.
const Days = Entity('uf_days', {
  day: Column.date().default({ $$_expression: 'CURRENT_DATE' }),
  site: Column.varchar(10),
  ref: Column.uuid().default({ $$_expression: 'UUID' }),
  code: Column.varchar(10),
}, { pk: ['day', 'site'], unique: { ref: ['ref'], code: ['code'] } });
const Marks = Entity('uf_marks', {
  id: Column.integer(),
  dayCode: Column.varchar(10),
}, {
  pk: ['id'],
  fk: { Day: { model: 'Days', on: { dayCode: 'code' }, onUpdate: 'CASCADE' } },
  audit: { name: 'UfMarkAudit' },
});
const open = (norm: Norm) =>
  norm.use(Schema('AuditUpsertFk', { Orgs, Badges, Days, Marks }));
const CURRENT = { '@EffectiveTo': { $gt: new Date('2090-01-01T00:00:00Z') } };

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

const pgAdmin = new PostgresEngine('norm-upsertfk-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-upsertfk-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-upsertfk-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-upsertfk-' });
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
  const name = `norm audit of an upsert's foreign-key action — live ${fx.name}`;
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
    let db: ReturnType<typeof open>;
    let dir = '';

    beforeAll(async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-upsertfk-mig-' });
      norm = new Norm({ name: `upsertfk-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
    });

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('each audited row the cascade changed has its new state as the open version', async () => {
      await db.repo('Orgs').insert([
        { id: 1, code: 'a' },
        { id: 2, code: 'b' },
      ]);
      await db.repo('Badges').insert([
        { id: 1, orgCode: 'a' },
        { id: 2, orgCode: 'b' },
      ]);
      await db.repo('Orgs').upsert({ id: 2, code: 'z' }, {
        conflictKeys: ['id'],
      });
      // MongoDB acts on no foreign key, so its badges keep their codes.
      const badges = (await db.repo('Badges').find({})).data;
      const current = await db.repo('UfBadgeAudit').find(CURRENT);
      const codes = (rows: ReadonlyArray<{ id: number; orgCode: string }>) =>
        rows.map((r) => `${r.id}:${r.orgCode}`).sort();
      asserts.assertEquals(codes(current.data), codes(badges));
    });

    // MongoDB's upsert takes no expression in a conflict key.
    if (fx.name === 'mongo') return;

    it('a conflict key from a default expression is compared as the database evaluates it', async () => {
      await db.repo('Days').insert({ site: 's', code: 'd1' });
      await db.repo('Marks').insert({ id: 1, dayCode: 'd1' });
      // Today's row conflicts, and its marks follow the new code.
      await db.repo('Days').upsert({ site: 's', code: 'd2' }, {
        conflictKeys: ['day', 'site'],
      });
      const current = await db.repo('UfMarkAudit').find(CURRENT);
      asserts.assertEquals(current.data.map((m) => m.dayCode), ['d2']);
      const kept = await db.repo('Days').upsert(
        [{ site: 's', code: 'zz' }, { site: 't', code: 'd3' }],
        { conflictKeys: ['day', 'site'], updateOnConflict: [] },
      );
      asserts.assertEquals(kept.count, 1);
      asserts.assertEquals(kept.data.map((d) => d.code), ['d2', 'd3']);
      // A new UUID matches no stored row: each row comes back written.
      const fresh = await db.repo('Days').upsert(
        [{ site: 'u', code: 'u1' }, { site: 'v', code: 'v1' }],
        { conflictKeys: ['ref'], updateOnConflict: [] },
      );
      asserts.assertEquals(fresh.count, 2);
      asserts.assertEquals(fresh.data.map((d) => d.code), ['u1', 'v1']);
    });
  });
}
