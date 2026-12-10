/**
 * DECIMAL and NUMERIC columns against REAL databases — SQLite, Postgres,
 * MariaDB and MongoDB: a value of 16 significant digits is stored whole,
 * reads back as the `number` written — from a find, from the rows an
 * insert and an upsert return, from an audit replica and from a temporal
 * table — and finds, updates and upserts its row as a filter value. A
 * DOUBLE column goes through the same calls, and on Postgres a FLOAT and
 * a REAL column store the single-precision value. Engines that are
 * unreachable are skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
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
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_decimal`;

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

const Prices = Entity('dec_prices', {
  id: Column.integer(),
  amount: Column.decimal(20, 6),
  rate: Column.numeric(20, 6),
  note: Column.varchar(10).nullable(),
}, {
  pk: ['id'],
  unique: { rate: ['rate'] },
  audit: { name: 'DecPricesAudit' },
});
const Fees = Entity('dec_fees', {
  id: Column.varchar(40).default(() => crypto.randomUUID()),
  name: Column.varchar(20),
  fee: Column.decimal(20, 6),
}, { pk: ['id'], temporal: { key: ['name'] } });
const Floats = Entity('dec_floats', {
  id: Column.integer(),
  dbl: Column.double(),
  flt: Column.float(),
  rl: Column.real(),
}, { pk: ['id'], unique: { dbl: ['dbl'] } });
const open = (norm: Norm) =>
  norm.use(Schema('Decimal', { Prices, Fees, Floats }));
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

const pgAdmin = new PostgresEngine('norm-decimal-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-decimal-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-decimal-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-decimal-' });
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

/** 16 significant digits, then values whose text is short. Each fits
 * DECIMAL(20,6). */
const VALUES = [1234567890.123456, 0.1, -99999999999999.98];
const [LONG, , NEGATIVE] = VALUES as [number, number, number];

for (const fx of FIXTURES) {
  const name = `norm decimal columns — live ${fx.name}`;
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
    const prices = () => db!.repo('Prices');
    const ids = async (where: Record<string, unknown>) =>
      (await prices().find(where as never, { orderBy: { '@id': 'ASC' } }))
        .data.map((r) => r.id);

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('stores every digit and reads each value back as the number written', async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-decimal-mig-' });
      norm = new Norm({ name: `decimal-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const written = await prices().insert(
        VALUES.map((v, i) => ({ id: i + 1, amount: v, rate: v })),
      );
      const pairs = VALUES.map((v) => [v, v]);
      asserts.assertEquals(
        written.data.map((r) => [r.amount, r.rate]),
        pairs,
      );
      const read = await prices().find({}, { orderBy: { '@id': 'ASC' } });
      asserts.assertEquals(read.data.map((r) => [r.amount, r.rate]), pairs);
      if (fx.name === 'postgres') {
        const stored = await db.raw<{ a: string }>(
          'SELECT amount::text AS a FROM dec_prices ORDER BY id',
        );
        asserts.assertEquals(stored.data.map((r) => r.a), [
          '1234567890.123456',
          '0.100000',
          '-99999999999999.980000',
        ]);
      }
    });

    it('finds rows by the value: directly, under $eq, in $in and by order', async () => {
      for (const [i, v] of VALUES.entries()) {
        asserts.assertEquals(await ids({ '@amount': v }), [i + 1], `${v}`);
        asserts.assertEquals(await ids({ '@rate': { $eq: v } }), [i + 1]);
      }
      asserts.assertEquals(
        await ids({ '@amount': { $in: [LONG, NEGATIVE] } }),
        [1, 3],
      );
      asserts.assertEquals(await ids({ '@rate': { $gte: LONG } }), [1]);
      asserts.assertEquals(await ids({ '@amount': { $lt: LONG } }), [2, 3]);
    });

    it('updates the row by the value', async () => {
      const r = await prices().update({ note: 'long' }, { '@amount': LONG });
      asserts.assertEquals(r.count, 1);
      asserts.assertEquals(await ids({ '@note': 'long' }), [1]);
    });

    it('upserts on a decimal conflict key: update, and do-nothing returns the row', async () => {
      const updated = await prices().upsert(
        { id: 9, amount: 2.5, rate: LONG },
        { conflictKeys: ['rate'] },
      );
      asserts.assertEquals(
        updated.data.map((r) => [r.id, r.amount, r.rate]),
        [[1, 2.5, LONG]],
      );
      const kept = await prices().upsert(
        { id: 9, amount: 7, rate: NEGATIVE },
        { conflictKeys: ['rate'], updateOnConflict: [] },
      );
      asserts.assertEquals(kept.count, 0, 'nothing was written');
      asserts.assertEquals(
        kept.data.map((r) => [r.id, r.amount, r.rate]),
        [[3, NEGATIVE, NEGATIVE]],
      );
    });

    it('reads the value as a number from an audit replica and a temporal table', async () => {
      const trail = await db!.repo('DecPricesAudit').find({ '@id': 1 });
      asserts.assert(trail.data.length > 0);
      asserts.assertEquals(trail.data[0]!.rate, LONG);

      await db!.repo('Fees').insert({ name: 'std', fee: LONG });
      const [fee] = (await db!.repo('Fees').find({ '@name': 'std' })).data;
      asserts.assertEquals(fee!.fee, LONG);
    });

    it('a DOUBLE column takes the same calls', async () => {
      const floats = db!.repo('Floats');
      const written = await floats.insert(
        VALUES.map((v, i) => ({ id: i + 1, dbl: v, flt: v, rl: v })),
      );
      asserts.assertEquals(written.data.map((r) => r.dbl), VALUES);
      const found = async (where: Record<string, unknown>) =>
        (await floats.find(where as never, { orderBy: { '@id': 'ASC' } }))
          .data.map((r) => r.id);
      asserts.assertEquals(await found({ '@dbl': LONG }), [1]);
      asserts.assertEquals(
        await found({ '@dbl': { $in: [LONG, NEGATIVE] } }),
        [1, 3],
      );
      asserts.assertEquals(await found({ '@dbl': { $lt: LONG } }), [2, 3]);
      asserts.assertEquals(
        (await floats.update({ flt: 1 }, { '@dbl': LONG })).count,
        1,
      );
      const kept = await floats.upsert(
        { id: 9, dbl: NEGATIVE, flt: 0, rl: 0 },
        { conflictKeys: ['dbl'], updateOnConflict: [] },
      );
      asserts.assertEquals(kept.data.map((r) => [r.id, r.dbl]), [[
        3,
        NEGATIVE,
      ]]);
      if (fx.name === 'postgres') {
        // FLOAT and REAL are float4 here: they hold the nearest single.
        const stored = await db!.raw<{ f: number; r: number }>(
          'SELECT flt::float8 AS f, rl::float8 AS r FROM dec_floats ' +
            'WHERE id > 1 ORDER BY id',
        );
        asserts.assertEquals(
          stored.data,
          VALUES.slice(1).map((v) => ({
            f: Math.fround(v),
            r: Math.fround(v),
          })),
        );
      }
    });
  });
}
