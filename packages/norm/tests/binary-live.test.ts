/**
 * Binary columns against REAL databases — SQLite, Postgres, MariaDB and
 * MongoDB: a `Uint8Array` is written as its bytes, read back as a plain
 * `Uint8Array`, and finds, updates and deletes its row as a filter value,
 * directly, under `$eq` and in `$in`; an upsert on a binary conflict key
 * matches the stored row by its bytes; a `Uint8Array` default fills a row
 * that leaves its column out, each row with its own copy of the bytes.
 * Engines that are unreachable are skipped, not failed, unless
 * `LIVE_DB_REQUIRED=true`.
 *
 * Each server gets a database of its own, dropped afterwards.
 *
 * @module
 */

import { Buffer } from 'node:buffer';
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
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_binary`;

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

const Owners = Entity('bin_owners', {
  id: Column.integer(),
  key: Column.varbinary(8),
}, { pk: ['id'] });
const Files = Entity('bin_files', {
  id: Column.integer(),
  ownerId: Column.integer().nullable(),
  tag: Column.varbinary(16),
  body: Column.blob().nullable(),
}, {
  pk: ['id'],
  unique: { tag: ['tag'] },
  fk: { Owner: { model: 'Owners', on: { ownerId: 'id' } } },
});
// Changed below, after the column copied it.
const MARK = new Uint8Array([0xca, 0xfe]);
const Stamps = Entity('bin_stamps', {
  id: Column.integer(),
  note: Column.integer().nullable(),
  mark: Column.binary(2).default(MARK),
  // Reverses the array it is given in place, as a careless transform
  // might: a default handed out twice would come back unreversed.
  seal: Column.varbinary(4).beforeWrite((v) => v.reverse())
    .default(new Uint8Array([1, 2, 3])).defaultOnUpdate(Buffer.from([7, 8])),
}, { pk: ['id'] });
MARK.fill(0);
const open = (norm: Norm) =>
  norm.use(Schema('Binary', { Owners, Files, Stamps }));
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

const pgAdmin = new PostgresEngine('norm-binary-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-binary-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-binary-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-binary-' });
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

/** A value's bytes; it must be a plain `Uint8Array`, not a subclass
 * such as Node's `Buffer`. */
const bytesOf = (v: unknown): number[] => {
  asserts.assertInstanceOf(v, Uint8Array);
  asserts.assertStrictEquals(Object.getPrototypeOf(v), Uint8Array.prototype);
  return [...v];
};

const TAG = [1, 2, 3, 4];
const OTHER = [0, 255, 0x7b, 0x22];

for (const fx of FIXTURES) {
  const name = `norm binary columns — live ${fx.name}`;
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
    let queries = 0;
    const files = () => db!.repo('Files');
    // A fresh array each time: a filter must match by the bytes, not by
    // the object written.
    const tag = () => new Uint8Array(TAG);

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('writes and reads back the bytes as a Uint8Array', async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-binary-mig-' });
      norm = new Norm({ name: `binary-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();
      norm.on('query', () => void queries++);

      const written = await files().insert({
        id: 1,
        tag: tag(),
        body: new Uint8Array(OTHER),
      });
      asserts.assertEquals(bytesOf(written.data[0]!.tag), TAG);
      const [row] = (await files().find({})).data;
      asserts.assertEquals(bytesOf(row!.tag), TAG);
      asserts.assertEquals(bytesOf(row!.body), OTHER);
    });

    it('finds the row by its bytes: directly, under $eq and in $in', async () => {
      for (
        const where of [
          { '@tag': tag() },
          { '@tag': { $eq: tag() } },
          { '@tag': { $in: [new Uint8Array(OTHER), tag()] } },
        ]
      ) {
        const found = await files().find(where);
        asserts.assertEquals(found.data.map((r) => r.id), [1]);
      }
      const none = await files().find({ '@tag': new Uint8Array([1, 2, 3]) });
      asserts.assertEquals(none.data, []);
    });

    it('updates the row by its bytes', async () => {
      const r = await files().update({ body: new Uint8Array([9]) }, {
        '@tag': tag(),
      });
      asserts.assertEquals(r.count, 1);
      const [row] = (await files().find({ '@id': 1 })).data;
      asserts.assertEquals(bytesOf(row!.body), [9]);
    });

    it('upserts on a binary conflict key: update, and do-nothing without a second read', async () => {
      const updated = await files().upsert(
        { id: 2, tag: tag(), body: new Uint8Array([7]) },
        { conflictKeys: ['tag'] },
      );
      asserts.assertEquals(updated.data.map((r) => r.id), [1]);
      asserts.assertEquals(bytesOf(updated.data[0]!.body), [7]);

      // MySQL has no RETURNING: the engine looks up the table's columns,
      // then reads the upserted row back.
      const readBack = fx.name === 'maria' &&
          await onMysql((sql) => db!.raw(sql))
        ? 2
        : 0;
      const before = queries;
      const kept = await files().upsert(
        { id: 3, tag: tag(), body: null },
        { conflictKeys: ['tag'], updateOnConflict: [] },
      );
      asserts.assertEquals(kept.count, 0, 'nothing was written');
      asserts.assertEquals(kept.data.map((r) => r.id), [1]);
      asserts.assertEquals(bytesOf(kept.data[0]!.tag), TAG);
      asserts.assertEquals(
        queries - before,
        2 + readBack,
        'one read, one upsert',
      );
    });

    it('reads a binary column inside a relation as a Uint8Array', async () => {
      await db!.repo('Owners').insert({ id: 1, key: new Uint8Array([5, 6]) });
      await files().update({ ownerId: 1 }, { '@id': 1 });
      const [row] = (await files().find({ '@id': 1 }, {
        project: { '@id': true, '@Owner': { '@key': true } },
      })).data;
      asserts.assertEquals(bytesOf(row!.Owner!.key), [5, 6]);
    });

    it('deletes the row by its bytes', async () => {
      const r = await files().delete({ '@tag': { $eq: tag() } });
      asserts.assertEquals(r.count, 1);
      asserts.assertEquals((await files().find({})).data, []);
    });

    it('fills a left-out binary column with its default, a fresh copy per row', async () => {
      const stamps = db!.repo('Stamps');
      const first = await stamps.insert({ id: 1 });
      // What a row received is the caller's to change.
      (first.data[0]!.mark as Uint8Array).fill(0);
      await stamps.insert({ id: 2 });
      for (let i = 0; i < 2; i++) {
        await stamps.update({ note: i }, { '@id': 2 });
      }
      const rows = (await stamps.find({}, { orderBy: { '@id': 'ASC' } })).data;
      asserts.assertEquals(
        rows.map((r) => [bytesOf(r.mark), bytesOf(r.seal)]),
        [[[0xca, 0xfe], [3, 2, 1]], [[0xca, 0xfe], [8, 7]]],
      );
    });
  });
}
