/**
 * A NOT NULL column outside the `insert` pick-list, against REAL
 * databases: SQLite, Postgres, MariaDB and MongoDB. With no value from a
 * default or the scope it is a `NormValidationError`; every value norm or
 * the database supplies keeps the insert working. Engines that are
 * unreachable are skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/mongo';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  type NormDb,
  NormValidationError,
  Schema,
} from '../mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');

const Out = Entity('rq_out', {
  id: Column.integer(),
  req: Column.varchar(9),
}, { pk: ['id'], insert: ['id'] });

// Every column but the key and `pin` is outside the pick-list.
const Sources = Entity('rq_sources', {
  id: Column.integer(),
  lit: Column.varchar(9).default('x'),
  made: Column.varchar(9).default(() => 'y'),
  at: Column.datetime().default({ $$_expression: 'NOW' }),
  tenant: Column.integer(),
  pin: Column.varchar(40).encrypt().hash(),
  opt: Column.varchar(9).nullable(),
}, { pk: ['id'], insert: ['id', 'pin'] });

const Fees = Entity('rq_fees', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
}, { pk: ['Id'], temporal: { key: ['Name'] } });

const Tasks = Entity('rq_tasks', {
  Id: Column.integer(),
  Status: Column.varchar(10),
}, { pk: ['Id'], audit: { name: 'RqTaskAudit' } });

// One table whose key and `made` the DATABASE fills, declared twice: with
// `made` nullable, and with it NOT NULL.
const Filled = Entity('rq_filled', {
  id: Column.integer(),
  made: Column.varchar(9).nullable(),
  name: Column.varchar(9),
}, { pk: ['id'], insert: ['name'] });
const FilledStrict = Entity('rq_filled', {
  id: Column.integer(),
  made: Column.varchar(9),
  name: Column.varchar(9),
}, { pk: ['id'], insert: ['name'] });

const App = Schema('Required', {
  Out,
  Sources,
  Fees,
  Tasks,
  Filled,
});
// Its own schema: two entities of one schema cannot share a table.
const Strict = Schema('RequiredStrict', { FilledStrict });
type Registry = (typeof App)['entities'];

const TABLES = [
  'rq_out',
  'rq_sources',
  'rq_fees',
  'rq_task_audit',
  'rq_tasks',
  'rq_filled',
];

/**
 * The tables, as norm's own migration would make them, but `rq_filled`.
 *
 * @param q Quotes an identifier for the dialect.
 * @param time The column type of a date-time column.
 * @param key The definition of a key the database generates.
 */
const ddl = (q: (name: string) => string, time: string, key: string) => [
  `CREATE TABLE rq_out (id INTEGER NOT NULL PRIMARY KEY, ` +
  `req VARCHAR(9) NOT NULL)`,
  `CREATE TABLE rq_sources (id INTEGER NOT NULL PRIMARY KEY, ` +
  `lit VARCHAR(9) NOT NULL, made VARCHAR(9) NOT NULL, ${q('at')} ${time} ` +
  `NOT NULL, tenant INTEGER NOT NULL, pin VARCHAR(255) NOT NULL, ` +
  `pin_hash VARCHAR(64) NOT NULL, opt VARCHAR(9))`,
  `CREATE TABLE rq_fees (${q('Id')} VARCHAR(40) PRIMARY KEY, ` +
  `${q('Name')} VARCHAR(30) NOT NULL, ${q('EffectiveFrom')} ${time} ` +
  `NOT NULL, ${q('EffectiveTo')} ${time} NOT NULL)`,
  `CREATE TABLE rq_tasks (${q('Id')} INTEGER PRIMARY KEY, ` +
  `${q('Status')} VARCHAR(10) NOT NULL)`,
  `CREATE TABLE rq_task_audit (${q('_auditId')} VARCHAR(26) PRIMARY KEY, ` +
  `${q('Id')} INTEGER NOT NULL, ${q('Status')} VARCHAR(10) NOT NULL, ` +
  `${q('EffectiveFrom')} ${time} NOT NULL, ` +
  `${q('EffectiveTo')} ${time} NOT NULL)`,
  `CREATE TABLE rq_filled (id ${key}, ` +
  `made VARCHAR(9) NOT NULL DEFAULT 'db', name VARCHAR(9) NOT NULL)`,
];

const dbName = () =>
  env.get('DB_SCHEMA') ? `${env.get('DB_SCHEMA')}_norm` : undefined;

/** `ddl` is undefined for MongoDB, which has no tables to create. */
type Fixture = { name: string; dbConfig: DatabaseConfig; ddl?: string[] };

const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  database: dbName() || env.get('MONGO_DB') || 'mongo',
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || undefined,
};

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    dbConfig: { dialect: 'sqlite', path: ':memory:' },
    ddl: ddl((n) => `"${n}"`, 'TEXT', 'INTEGER PRIMARY KEY'),
  },
  {
    name: 'postgres',
    dbConfig: {
      dialect: 'postgres',
      host: env.get('POSTGRES_HOST') || 'localhost',
      port: Number.parseInt(env.get('POSTGRES_PORT') || '5432', 10),
      database: dbName() || env.get('POSTGRES_DB') || 'postgres',
      username: env.get('POSTGRES_USERNAME') || env.get('POSTGRES_USER') ||
        'postgres',
      password: env.get('POSTGRES_PASSWORD') || undefined,
    },
    ddl: ddl(
      (n) => `"${n}"`,
      'TIMESTAMP',
      'INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY',
    ),
  },
  {
    name: 'maria',
    dbConfig: {
      dialect: 'maria',
      host: env.get('MARIA_HOST') || 'localhost',
      port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
      database: dbName() || env.get('MARIA_DB') || 'mysql',
      username: env.get('MARIA_USERNAME') || env.get('MARIA_USER') || 'root',
      password: env.get('MARIA_PASSWORD') || undefined,
    },
    // DATETIME(6): MariaDB TIMESTAMP ends in 2038; the sentinel is 2099.
    ddl: ddl(
      (n) => `\`${n}\``,
      'DATETIME(6)',
      'INTEGER AUTO_INCREMENT PRIMARY KEY',
    ),
  },
  { name: 'mongo', dbConfig: { dialect: 'mongo', ...MONGO } },
];

/**
 * Each fixture's connected Norm, or why it could not connect. Opened while
 * the file loads, not in `beforeAll`, so an unreachable server is a skip
 * and not a hook timeout on Bun.
 */
const OPENED = await Promise.all(FIXTURES.map(async (fx) => {
  let norm: Norm | undefined;
  try {
    norm = new Norm({ database: fx.dbConfig, secret: 'required-live-secret' });
    await norm.connect();
    return { norm, reason: '' };
  } catch (e) {
    await norm?.disconnect().catch(() => {});
    return {
      norm: undefined,
      reason: `${fx.name} unavailable: ${(e as Error).message}`,
    };
  }
}));

for (const [i, fx] of FIXTURES.entries()) {
  describe(`norm NOT NULL column outside the insert pick-list — live ${fx.name}`, () => {
    const { norm, reason } = OPENED[i]!;
    let db: NormDb<Registry> | undefined;
    const dropAll = async () => {
      if (fx.ddl !== undefined) {
        for (const table of TABLES) {
          await db?.raw(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
        }
        return;
      }
      const mongo = new MongoEngine('norm-required-live-clean', MONGO);
      try {
        await mongo.connect();
        const conn = await mongo.db();
        for (const table of TABLES) {
          await conn.collection(table).drop().catch(() => {});
        }
      } finally {
        await mongo.disconnect().catch(() => {});
      }
    };
    /** The live handle, or `undefined` after reporting the skip. */
    const live = () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
      }
      return db;
    };
    const paths = async (run: () => Promise<unknown>) =>
      (await asserts.assertRejects(run, NormValidationError)).context.issues
        .map((i) => i.path);

    beforeAll(async () => {
      if (norm === undefined) return;
      db = norm.use(App);
      await dropAll();
      for (const statement of fx.ddl ?? []) await db.raw(statement);
    });

    afterAll(async () => {
      // Nothing was created when the server was unreachable.
      if (norm === undefined) return;
      await dropAll();
      await norm.disconnect().catch(() => {});
    });

    it('with no default it fails insert and upsert, one issue per row', async () => {
      const db = live();
      if (db === undefined) return;
      const out = db.repo('Out');
      asserts.assertEquals(await paths(() => out.insert({ id: 1 })), ['req']);
      asserts.assertEquals(
        await paths(() => out.insert([{ id: 1 }, { id: 2 }])),
        ['[0].req', '[1].req'],
      );
      asserts.assertEquals(
        await paths(() => out.upsert({ id: 1 }, { conflictKeys: ['id'] })),
        ['req'],
      );
      asserts.assertEquals(
        await paths(() =>
          out.upsert([{ id: 1 }, { id: 2 }], { conflictKeys: ['id'] })
        ),
        ['[0].req', '[1].req'],
      );
      asserts.assertEquals((await out.count()).count, 0);
    });

    it('a default, an expression, the scope and a hash sibling fill theirs', async () => {
      const db = live();
      if (db === undefined) return;
      // Unscoped, only the scope column has no value.
      asserts.assertEquals(
        await paths(() => db.repo('Sources').insert({ id: 1, pin: '1234' })),
        ['tenant'],
      );
      const scoped = db.scope({ '@tenant': 7 }).repo('Sources');
      const [row] = (await scoped.insert({ id: 1, pin: '1234' })).data;
      asserts.assertEquals(
        [row!.lit, row!.made, row!.tenant, row!.pin, row!.opt],
        ['x', 'y', 7, '1234', null],
      );
      asserts.assert(!Number.isNaN(new Date(row!.at).getTime()));
      await scoped.upsert({ id: 2, pin: '5678' }, { conflictKeys: ['id'] });
      if (fx.ddl === undefined) return;
      const stored = (await db.raw<{ pin_hash: string }>(
        'SELECT pin_hash FROM rq_sources ORDER BY id',
      )).data;
      asserts.assertEquals(stored.map((r) => r.pin_hash.length), [64, 64]);
    });

    it('the temporal period columns and an audit replica are written', async () => {
      const db = live();
      if (db === undefined) return;
      const [fee] = (await db.repo('Fees').insert({ Name: 'Gold' })).data;
      asserts.assert(fee!.EffectiveFrom !== null && fee!.EffectiveTo !== null);
      await db.repo('Tasks').insert({ Id: 1, Status: 'open' });
      asserts.assertEquals((await db.repo('RqTaskAudit').count()).count, 1);
    });

    it('a key the database generates is not asked for', async () => {
      const db = live();
      if (db === undefined || fx.ddl === undefined) return;
      const rows = (await db.repo('Filled').insert([
        { name: 'a' },
        { name: 'b' },
      ])).data;
      asserts.assertEquals(
        rows.map((r) => [Number(r.id), r.made, r.name]),
        [[1, 'db', 'a'], [2, 'db', 'b']],
      );
    });

    it('a database default norm was not told of counts as no value', async () => {
      const db = live();
      if (db === undefined || fx.ddl === undefined) return;
      const strict = norm!.use(Strict).repo('FilledStrict');
      asserts.assertEquals(
        await paths(() => strict.insert({ name: 'c' })),
        ['made'],
      );
    });
  });
}
