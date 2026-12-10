/**
 * Values read through a relation against REAL databases — SQLite,
 * Postgres, MariaDB and MongoDB. A SQL engine builds a relation row as
 * JSON, so a double, a decimal and a binary value there must come back
 * as the row itself reads them: the same number to the last bit, and
 * the same bytes as a `Uint8Array`, through a hasMany and a hasOne,
 * whole and in a sub-projection. Engines that are unreachable are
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
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_relvalues`;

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

const VALUES = {
  dbl: Column.double().nullable(),
  dec: Column.decimal(20, 6).nullable(),
  blob: Column.blob().nullable(),
  bin: Column.varbinary(8).nullable(),
};
const Boxes = Entity('rv_boxes', { id: Column.integer() }, { pk: ['id'] });
const Kids = Entity('rv_kids', {
  id: Column.integer(),
  boxId: Column.integer(),
  ...VALUES,
}, {
  pk: ['id'],
  fk: { Box: { model: 'Boxes', on: { boxId: 'id' }, reverseAs: 'Kids' } },
});
// The key is the whole primary key, so the reverse is a hasOne.
const Twins = Entity('rv_twins', {
  boxId: Column.integer(),
  ...VALUES,
}, {
  pk: ['boxId'],
  fk: { Box: { model: 'Boxes', on: { boxId: 'id' }, reverseAs: 'Twin' } },
});
const open = (norm: Norm) =>
  norm.use(Schema('RelationValues', { Boxes, Kids, Twins }));
type Db = ReturnType<typeof open>;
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

const pgAdmin = new PostgresEngine('norm-relvalues-admin', {
  ...PG,
  database: env.get('POSTGRES_DB') || 'postgres',
});
const mariaAdmin = new MariaEngine('norm-relvalues-admin', {
  ...MARIA,
  database: 'mysql',
});
const mongoAdmin = new MongoEngine('norm-relvalues-admin', {
  ...MONGO,
  database: DATABASE,
});
let sqliteDir = '';

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    open: async () => {
      sqliteDir = await makeTempDir({ prefix: 'norm-relvalues-' });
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

/** A value's bytes, whatever `Uint8Array` subclass holds them. */
const bytesOf = (v: unknown): number[] => {
  asserts.assertInstanceOf(v, Uint8Array);
  return [...v];
};

// Each needs 16 or 17 significant digits, or is the largest double or
// a subnormal.
const DOUBLES = [
  0.30000000000000004,
  1234567890.123456,
  Number.MAX_VALUE,
  5e-324,
  -2.2250738585072014e-308,
];
const DECIMALS = [
  0.30000000000000004,
  1234567890.123456,
  12345678901234.123,
  -0.000001,
  0.5,
];
// 0x00, 0xff, bytes that are no UTF-8, none, and `\x` with hex digits.
const BYTES = [[0x00], [0xff], [0xc3, 0x28, 0xa0, 0xa1], [], [
  0x5c,
  0x78,
  0x34,
  0x31,
]];

const valuesOf = (i: number) => ({
  dbl: DOUBLES[i]!,
  dec: DECIMALS[i]!,
  blob: new Uint8Array(BYTES[i]!),
  bin: new Uint8Array(BYTES[i]!),
});

/** A relation cell holds what the row itself reads: the same double to
 * the last bit, the same decimal, the same bytes as a `Uint8Array`. A
 * decimal is compared as a number: Postgres reads a top-level NUMERIC as
 * its text. */
const assertSameValues = (cell: unknown, row: Row, where: string) => {
  const got = cell as Row;
  asserts.assertEquals(typeof got.dbl, 'number', where);
  asserts.assert(
    Object.is(got.dbl, row.dbl),
    `${where}: double ${got.dbl} read as ${row.dbl}`,
  );
  asserts.assertEquals(typeof got.dec, 'number', where);
  asserts.assertEquals(got.dec, Number(row.dec), where);
  asserts.assertEquals(bytesOf(got.blob), bytesOf(row.blob), where);
  asserts.assertEquals(bytesOf(got.bin), bytesOf(row.bin), where);
};

const SUB = {
  '@dbl': true,
  '@dec': true,
  '@blob': true,
  '@bin': true,
} as const;

for (const fx of FIXTURES) {
  const name = `norm values through a relation — live ${fx.name}`;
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
    // The rows as each table reads them, by key.
    const kids = new Map<number, Row>();
    const twins = new Map<number, Row>();

    afterAll(async () => {
      await norm?.disconnect();
      await fx.drop();
      await fx.admin?.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('writes the values and reads the doubles and bytes back', async () => {
      const config = await fx.open();
      dir = await makeTempDir({ prefix: 'norm-relvalues-mig-' });
      norm = new Norm({ name: `relvalues-${fx.name}`, database: config });
      db = open(norm);
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      const ids = DOUBLES.map((_, i) => i + 1);
      await db.repo('Boxes').insert(ids.map((id) => ({ id })));
      await db.repo('Kids').insert(
        ids.map((id, i) => ({ id, boxId: 1, ...valuesOf(i) })),
      );
      await db.repo('Twins').insert(
        ids.map((boxId, i) => ({ boxId, ...valuesOf(i) })),
      );
      for (const row of (await db.repo('Kids').find({})).data) {
        kids.set(row.id, row);
      }
      for (const row of (await db.repo('Twins').find({})).data) {
        twins.set(row.boxId, row);
      }
      ids.forEach((id, i) => {
        asserts.assert(Object.is(kids.get(id)!.dbl, DOUBLES[i]), `kid ${id}`);
        asserts.assert(Object.is(twins.get(id)!.dbl, DOUBLES[i]), `twin ${id}`);
        asserts.assertEquals(bytesOf(kids.get(id)!.blob), BYTES[i]);
        asserts.assertEquals(bytesOf(twins.get(id)!.bin), BYTES[i]);
      });
    });

    it('a hasMany reads each value as the row does, whole and in a sub-projection', async () => {
      for (
        const project of [
          { '@id': true, '@Kids': true },
          { '@id': true, '@Kids': { '@id': true, ...SUB } },
        ] as const
      ) {
        const [box] = (await db!.repo('Boxes').find({ '@id': 1 }, {
          project,
        })).data;
        const cells = (box as unknown as { Kids: Row[] }).Kids;
        asserts.assertEquals(cells.length, DOUBLES.length);
        for (const cell of cells) {
          assertSameValues(
            cell,
            kids.get(cell.id as number)!,
            `kid ${cell.id}`,
          );
        }
      }
    });

    it('a hasOne reads each value as the row does, whole and in a sub-projection', async () => {
      for (
        const project of [
          { '@id': true, '@Twin': true },
          { '@id': true, '@Twin': SUB },
        ] as const
      ) {
        const boxes = (await db!.repo('Boxes').find({}, { project })).data;
        asserts.assertEquals(boxes.length, DOUBLES.length);
        for (const box of boxes) {
          const cell = (box as unknown as { Twin: Row }).Twin;
          assertSameValues(cell, twins.get(box.id)!, `twin ${box.id}`);
        }
      }
    });

    it('a filter through the relation matches by a double and by bytes', async () => {
      const ids = async (where: Row) =>
        (await db!.repo('Boxes').find(where)).data.map((r) => r.id).sort();
      asserts.assertEquals(await ids({ '@Twin.@dbl': DOUBLES[0] }), [1]);
      asserts.assertEquals(
        await ids({ '@Twin.@bin': new Uint8Array(BYTES[2]!) }),
        [3],
      );
      asserts.assertEquals(await ids({ '@Kids.@dbl': DOUBLES[1] }), [1]);
    });
  });
}
