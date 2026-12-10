/**
 * A unique index over a nullable column, against REAL databases: a
 * migration adds it to a table that already holds several rows without a
 * value, and any number more go in; a duplicate value is refused; a
 * composite unique with a nullable column holds only rows that have
 * every value. SQLite, Postgres and MariaDB do this natively; on MongoDB
 * norm builds the index as a partial one, with a plain index beside it
 * for lookups. Engines that are unreachable
 * are skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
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
  EngineError,
  Entity,
  Norm,
  Schema,
} from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_unique_null`;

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

const COLUMNS = {
  id: Column.integer(),
  email: Column.varchar(90).nullable(),
  tenant: Column.integer(),
  code: Column.varchar(9).nullable(),
  handle: Column.varchar(20),
};
const UNIQUE = {
  email: ['email'],
  tenantCode: ['tenant', 'code'],
  handle: ['handle'],
} as const;
/** v1 has no unique index, v2 adds them, v3 makes `handle` nullable. */
const VERSIONS = [
  Entity('un_people', COLUMNS, { pk: ['id'] }),
  Entity('un_people', COLUMNS, { pk: ['id'], unique: UNIQUE }),
  Entity('un_people', { ...COLUMNS, handle: Column.varchar(20).nullable() }, {
    pk: ['id'],
    unique: UNIQUE,
  }),
];

/** The repo calls this test makes, over any of the versions. */
type People = {
  insert(rows: Row | Row[]): Promise<unknown>;
  count(filter: Row): Promise<{ count?: number }>;
};
type Row = Record<string, unknown>;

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

const pgAdmin = new PostgresEngine('norm-unique-null-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-unique-null-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-unique-null-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-unique-null-' });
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
  const name = `norm unique index over a nullable column — live ${fx.name}`;
  if (!(await reachable(fx.admin))) {
    await fx.admin?.disconnect().catch(() => {});
    const why = `${fx.name} unreachable`;
    describe(name, () => {
      it(`SKIPPED — ${why}`, () => requireLive(why));
    });
    continue;
  }

  describe(name, () => {
    let config: DatabaseConfig;
    let dir = '';
    let norm: Norm | undefined;
    /** Connect afresh under one name: on SQLite, it names the file. */
    const connect = async () => {
      await norm?.disconnect();
      norm = new Norm({ name: `unique-null-${fx.name}`, database: config });
      return norm;
    };
    /** Migrate to `version` (0-based) and return its handle. */
    const migrate = async (version: number) => {
      const db = (await connect()).use(
        Schema('App', { People: VERSIONS[version]! }),
      );
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      return {
        people: db.repo('People') as unknown as People,
        verify: async () => (await mig.verify()).findings,
      };
    };
    const duplicate = (run: () => Promise<unknown>) =>
      asserts.assertRejects(run, EngineError).then((e) =>
        asserts.assertEquals(e.code, 'DUPLICATE_KEY')
      );

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('a migration adds it over 3 rows without a value; more go in, a duplicate value does not', async () => {
      config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-unique-null-mig-' });
      const v1 = await migrate(0);
      await v1.people.insert([
        { id: 1, tenant: 1, handle: 'h1' },
        { id: 2, tenant: 1, handle: 'h2', email: null },
        { id: 3, tenant: 1, handle: 'h3' },
        { id: 4, tenant: 1, handle: 'h4', email: 'a@x.io', code: 'a' },
        { id: 5, tenant: 1, handle: 'h5', email: 'b@x.io', code: 'b' },
      ]);

      const { people, verify } = await migrate(1);
      asserts.assertEquals(await verify(), []);
      await people.insert({ id: 6, tenant: 1, handle: 'h6' });
      await duplicate(() =>
        people.insert({ id: 7, tenant: 2, handle: 'h7', email: 'a@x.io' })
      );
      // A composite key with a NULL in it is never a duplicate.
      await people.insert({ id: 8, tenant: 2, handle: 'h8', code: null });
      await people.insert({ id: 9, tenant: 2, handle: 'h9', code: null });
      await duplicate(() =>
        people.insert({ id: 10, tenant: 1, handle: 'h10', code: 'a' })
      );
      await people.insert({ id: 11, tenant: 2, handle: 'h11', code: 'a' });
      // NOT NULL `handle` keeps its plain unique index.
      await duplicate(() => people.insert({ id: 12, tenant: 3, handle: 'h1' }));

      asserts.assertEquals((await people.count({})).count, 9);
      asserts.assertEquals(
        (await people.count({ '@email': { $null: true } })).count,
        7,
      );
    });

    if (fx.name === 'mongo') {
      it('builds the partial filter only over the nullable columns, with a plain lookup index beside it', async () => {
        const indexes = await (await mongoAdmin.db()).collection('un_people')
          .indexes();
        const shape = Object.fromEntries(
          indexes.map((ix) => [ix.name, [
            ix.unique === true,
            ix.partialFilterExpression ?? null,
          ]]),
        );
        const types = (shape.ux_un_people_email![1] as Record<string, unknown>)
          ?.email;
        asserts.assertEquals(shape, {
          _id_: [false, null],
          _pk: [true, null],
          ux_un_people_email: [true, { email: types }],
          ux_un_people_tenantCode: [true, { code: types }],
          ux_un_people_handle: [true, null],
          ul_un_people_email: [false, null],
          ul_un_people_tenantCode: [false, null],
        });
      });

      it('a lookup by a value uses an index', async () => {
        const col = (await mongoAdmin.db()).collection('un_people');
        for (const filter of [{ email: 'a@x.io' }, { tenant: 1, code: 'a' }]) {
          const plan = await col.find(filter).explain('queryPlanner');
          asserts.assertStringIncludes(
            JSON.stringify(plan.queryPlanner.winningPlan),
            'IXSCAN',
          );
        }
      });

      it('indexes a value of every common BSON type', async () => {
        const col = (await mongoAdmin.db()).collection('un_people');
        const oid = (await col.insertOne({ id: 50, tenant: 5, handle: 'o' }))
          .insertedId;
        await col.deleteOne({ id: 50 });
        // Computed by the server, so the test needs no BSON classes.
        const computed = (expr: unknown) => [{ $set: { email: expr } }];
        const values: Array<[string, unknown]> = [
          ['string', 's@x.io'],
          ['double', 1.5],
          ['int', 7],
          ['long', computed({ $toLong: '9000000000' })],
          ['decimal', computed({ $toDecimal: '2.25' })],
          ['date', new Date('2026-12-10T00:00:00Z')],
          ['bool', true],
          ['objectId', oid],
          ['object', { k: 'obj' }],
          ['array', ['arr1', 'arr2']],
          // The driver stores a Uint8Array as binData; `$convert` to binData
          // needs MongoDB 8, and CI runs 7.
          ['binData', new Uint8Array([1, 2, 3])],
        ];
        let id = 100;
        for (const [type, value] of values) {
          for (const copy of [1, 2]) {
            id++;
            const doc = { id, tenant: 6, handle: `t${id}` };
            const write = Array.isArray(value) && type !== 'array'
              ? col.insertOne(doc).then(() =>
                col.updateOne({ id }, value as Record<string, unknown>[])
              )
              : col.insertOne({ ...doc, email: value });
            if (copy === 1) await write;
            else {
              const e = await asserts.assertRejects(() => write);
              asserts.assertEquals((e as { code?: number }).code, 11000, type);
              await col.deleteOne({ id });
            }
          }
          const [stored] = await col.aggregate([
            { $match: { id: id - 1 } },
            { $project: { t: { $type: '$email' } } },
          ]).toArray();
          asserts.assertEquals(stored?.t, type);
        }
      });

      it('a version that makes a unique column nullable builds its index again', async () => {
        const { people, verify } = await migrate(2);
        await people.insert({ id: 200, tenant: 7, handle: null });
        await people.insert({ id: 201, tenant: 7, handle: null });
        await duplicate(() =>
          people.insert({ id: 202, tenant: 7, handle: 'h1' })
        );
        const names = (await (await mongoAdmin.db()).collection('un_people')
          .indexes()).map((ix) => ix.name);
        asserts.assert(names.includes('ul_un_people_handle'), String(names));
        asserts.assertEquals(await verify(), []);
      });

      it('verify() reports the indexes 1.15 left: a plain unique and no lookup index', async () => {
        const col = (await mongoAdmin.db()).collection('un_people');
        await col.deleteMany({ email: null, id: { $ne: 1 } });
        await col.dropIndex('ul_un_people_email');
        await col.dropIndex('ux_un_people_email');
        await col.createIndex({ email: 1 }, {
          unique: true,
          name: 'ux_un_people_email',
        });
        const db = (await connect()).use(
          Schema('App', { People: VERSIONS[2]! }),
        );
        const mig = new Migrator(db, { dir });
        asserts.assertEquals(
          (await mig.verify()).findings.map((
            f,
          ) => [f.kind, f.name, f.actual, f.leftover]),
          [
            ['differs', 'ux_un_people_email', 'unique', 'NULLABLE_UNIQUE'],
            ['missing', 'ul_un_people_email', undefined, 'NULLABLE_UNIQUE'],
          ],
        );
        // The repair NORM-Upgrading.md gives.
        const types = (await col.indexes()).find((ix) =>
          ix.name === 'ux_un_people_tenantCode'
        )?.partialFilterExpression?.code.$type;
        await col.dropIndex('ux_un_people_email');
        await col.createIndex({ email: 1 }, {
          unique: true,
          name: 'ux_un_people_email',
          partialFilterExpression: { email: { $type: types } },
        });
        await col.createIndex({ email: 1 }, { name: 'ul_un_people_email' });
        asserts.assertEquals((await mig.verify()).findings, []);
      });

      it('a rollback to the version without the uniques drops their lookup indexes too', async () => {
        const db = (await connect()).use(
          Schema('App', { People: VERSIONS[2]! }),
        );
        await new Migrator(db, { dir }).rollback({ to: 1 });
        const names = (await (await mongoAdmin.db()).collection('un_people')
          .indexes()).map((ix) => ix.name).sort();
        asserts.assertEquals(names, ['_id_', '_pk']);
      });
    }
  });
}
