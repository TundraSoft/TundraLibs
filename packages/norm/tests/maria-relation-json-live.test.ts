/**
 * The columns MariaDB's `JSON_OBJECT` cannot hold as they are, against a
 * REAL MariaDB. A `bit()` column reads as the number written, `0`, `1` or
 * `null`, in a row, in a write's returned rows, and inside a hasOne and a
 * hasMany relation, whole and sub-projected; a filter through either
 * relation matches by it. A binary column inside a relation keeps every
 * byte. Skipped when the server is unreachable, unless
 * `LIVE_DB_REQUIRED=true`.
 *
 * The server gets a database of its own, dropped afterwards.
 *
 * @module
 */

import { afterAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { MariaEngine } from '@tundralibs/drivers/maria';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/maria';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { Migrator } from '../migrations/mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const DATABASE = `${env.get('DB_SCHEMA') || 'norm_gc'}_bit`;
const MARIA = {
  host: env.get('MARIA_HOST') || 'localhost',
  port: Number.parseInt(env.get('MARIA_PORT') || '3306', 10),
  username: env.get('MARIA_USERNAME') || env.get('MARIA_USER') || 'root',
  password: env.get('MARIA_PASSWORD') || undefined,
};

const Parents = Entity('bit_parents', { id: Column.integer() }, {
  pk: ['id'],
});
const Kids = Entity('bit_kids', {
  id: Column.integer(),
  parentId: Column.integer(),
  v: Column.bit().nullable(),
  b: Column.varbinary(8).nullable(),
}, {
  pk: ['id'],
  fk: {
    Parent: { model: 'Parents', on: { parentId: 'id' }, reverseAs: 'Kids' },
  },
});
const Pets = Entity('bit_pets', {
  id: Column.integer(),
  parentId: Column.integer(),
  v: Column.bit().nullable(),
}, {
  pk: ['id'],
  unique: { parent: ['parentId'] },
  fk: {
    Parent: {
      model: 'Parents',
      on: { parentId: 'id' },
      reverseAs: 'Pet',
      reverseCardinality: 'hasOne',
    },
  },
});
const BYTES = new Uint8Array([0x00, 0x01, 0x02, 0xff, 0x00, 0xc3]);
const open = (norm: Norm) => norm.use(Schema('Bit', { Parents, Kids, Pets }));
type Db = ReturnType<typeof open>;

const admin = new MariaEngine('norm-bit-admin', {
  ...MARIA,
  database: 'mysql',
});

const reachable = async () => {
  try {
    await admin.connect();
    return await admin.ping();
  } catch {
    return false;
  }
};

if (!(await reachable())) {
  await admin.disconnect().catch(() => {});
  describe('norm relation JSON — live maria', () => {
    it('SKIPPED — maria unreachable', () => requireLive('maria unreachable'));
  });
} else {
  describe('norm relation JSON — live maria', () => {
    let norm: Norm | undefined;
    let db: Db | undefined;
    let dir = '';
    const parents = () => db!.repo('Parents');
    /** Each parent's id with the `v` of each related row, by row id. */
    const kidsOf = (rows: Array<{ id: number; Kids?: unknown }>) =>
      rows.map((r) => [
        r.id,
        (r.Kids as Array<{ id: number; v: unknown }> | null ?? [])
          .toSorted((a, b) => a.id - b.id).map((k) => k.v),
      ]);

    afterAll(async () => {
      await norm?.disconnect();
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.disconnect();
      if (dir !== '') await removeDir(dir, { recursive: true });
    });

    it('writes 0, 1 and NULL and reads them back as numbers', async () => {
      await admin.execute({ sql: `DROP DATABASE IF EXISTS ${DATABASE}` });
      await admin.execute({ sql: `CREATE DATABASE ${DATABASE}` });
      norm = new Norm({
        name: 'bit-maria',
        database: { dialect: 'maria', ...MARIA, database: DATABASE },
      });
      db = open(norm);
      dir = await makeTempDir({ prefix: 'norm-bit-mig-' });
      const mig = new Migrator(db, { dir });
      await mig.snapshot();
      await mig.apply();

      await parents().insert([{ id: 1 }, { id: 2 }, { id: 3 }]);
      const written = await db.repo('Kids').insert([
        { id: 1, parentId: 1, v: 0, b: BYTES },
        { id: 2, parentId: 1, v: 1 },
        { id: 3, parentId: 1, v: null },
        { id: 4, parentId: 2, v: 1 },
      ]);
      asserts.assertEquals(written.data.map((r) => r.v), [0, 1, null, 1]);
      await db.repo('Pets').insert([
        { id: 1, parentId: 1, v: 1 },
        { id: 2, parentId: 2, v: 0 },
        { id: 3, parentId: 3, v: null },
      ]);
      const read = await db.repo('Kids').find({}, {
        orderBy: { '@id': 'ASC' },
      });
      asserts.assertEquals(read.data.map((r) => r.v), [0, 1, null, 1]);
    });

    it('reads it inside a hasMany relation, whole and sub-projected', async () => {
      for (const Kids of [true, { '@id': true, '@v': true }] as const) {
        const found = await parents().find({}, {
          project: { '@id': true, '@Kids': Kids },
          orderBy: { '@id': 'ASC' },
        });
        asserts.assertEquals(kidsOf(found.data), [
          [1, [0, 1, null]],
          [2, [1]],
          [3, []],
        ]);
      }
    });

    it('reads it inside a hasOne relation, whole and sub-projected', async () => {
      for (const Pet of [true, { '@v': true }] as const) {
        const found = await parents().find({}, {
          project: { '@id': true, '@Pet': Pet },
          orderBy: { '@id': 'ASC' },
        });
        asserts.assertEquals(
          found.data.map((r) => [r.id, (r.Pet as { v: unknown }).v]),
          [[1, 1], [2, 0], [3, null]],
        );
      }
    });

    it('filters through either relation by it', async () => {
      const ids = async (where: Record<string, unknown>) =>
        (await parents().find(where, { orderBy: { '@id': 'ASC' } })).data.map(
          (r) => r.id,
        );
      asserts.assertEquals(await ids({ '@Kids.@v': 1 }), [1, 2]);
      asserts.assertEquals(await ids({ '@Kids.@v': 0 }), [1]);
      asserts.assertEquals(await ids({ '@Pet.@v': 0 }), [2]);
      // Through a projected to-many, the filter narrows its rows too.
      const found = await parents().find({ '@Kids.@v': 0 }, {
        project: { '@id': true, '@Kids': true },
      });
      asserts.assertEquals(kidsOf(found.data), [[1, [0]]]);
    });

    it('reads bytes inside a relation with every byte, NULL as NULL', async () => {
      // The relation JSON holds them as TO_HEX text; that text or the bytes
      // decoded from it are both whole.
      const hex = (v: unknown) =>
        v instanceof Uint8Array
          ? [...v].map((x) => x.toString(16).padStart(2, '0')).join('')
            .toUpperCase()
          : v;
      for (const Kids of [true, { '@id': true, '@b': true }] as const) {
        const [row] = (await parents().find({ '@id': 1 }, {
          project: { '@id': true, '@Kids': Kids },
        })).data;
        asserts.assertEquals(
          (row!.Kids as Array<{ id: number; b: unknown }>)
            .toSorted((a, b) => a.id - b.id).map((k) => hex(k.b)),
          ['000102FF00C3', null, null],
        );
      }
    });
  });
}
