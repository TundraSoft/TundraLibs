/**
 * `upsert(..., { updateOnConflict: [] })` against REAL databases —
 * SQLite, Postgres and MariaDB: the row a conflict left alone comes back
 * whatever form the engine holds its conflict key in, and one read finds
 * every such row of a batch. Engines that are unreachable are skipped,
 * not failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/sqlite';
import { Column, type DatabaseConfig, Entity, Norm, Schema } from '../mod.ts';
import { onMysql } from './onMysql.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');

const KEYS = ['amount', 'born', 'clock', 'code', 'ref'] as const;
const Keys = Entity('ucl_keys', {
  id: Column.integer(),
  amount: Column.decimal(10, 2),
  born: Column.date(),
  clock: Column.time(),
  code: Column.char(5),
  ref: Column.uuid(),
}, {
  pk: ['id'],
  unique: Object.fromEntries(KEYS.map((key) => [key, [key]])),
});
/** MySQL has no UUID type: norm stores `Column.uuid()` there as CHAR(36). */
const ddl = (uuid: string) =>
  'id INTEGER PRIMARY KEY, amount DECIMAL(10,2) NOT NULL UNIQUE, ' +
  'born DATE NOT NULL UNIQUE, clock TIME NOT NULL UNIQUE, ' +
  `code CHAR(5) NOT NULL UNIQUE, ref ${uuid} NOT NULL UNIQUE`;
const Tags = Entity('ucl_tags', {
  id: Column.integer(),
  tag: Column.varchar(10).nullable(),
}, { pk: ['id'], unique: { tag: ['tag'] } });
const open = (norm: Norm) => norm.use(Schema('UCL', { Keys, Tags }));
type Db = ReturnType<typeof open>;

/** Row `n`, every key column different from every other row's. Row 1
 * holds what each engine stores in another form than it is sent in: a
 * number with fewer digits than the scale, a day with a time of day, a
 * time without seconds, a text shorter than its CHAR, an upper-case
 * UUID. */
const row = (n: number) => ({
  id: n,
  amount: n + 0.5,
  born: new Date(`2026-03-0${n}T10:30:00.000Z`),
  clock: `1${n}:00`,
  code: `c${n}`,
  ref: `A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A1${n}`,
});

const dbName = () =>
  env.get('DB_SCHEMA') ? `${env.get('DB_SCHEMA')}_norm` : undefined;

const FIXTURES: Array<{ name: string; dbConfig: DatabaseConfig }> = [
  { name: 'sqlite', dbConfig: { dialect: 'sqlite', path: ':memory:' } },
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
  },
];

/** Each fixture's connected Norm, or why it could not connect. Opened
 * while the file loads, as in `temporal-live.test.ts`. */
const OPENED = await Promise.all(FIXTURES.map(async (fx) => {
  let norm: Norm | undefined;
  try {
    norm = new Norm({ database: fx.dbConfig });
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
  describe(`norm upsert that leaves a conflict alone — live ${fx.name}`, () => {
    const { norm, reason } = OPENED[i]!;
    let db: Db | undefined;
    let queries = 0;
    let mysql = false;

    beforeAll(async () => {
      if (norm === undefined) return;
      norm.on('query', () => void queries++);
      db = open(norm);
      await db.raw('DROP TABLE IF EXISTS ucl_keys');
      mysql = fx.name === 'maria' && await onMysql((sql) => db!.raw(sql));
      await db.raw(
        `CREATE TABLE ucl_keys (${ddl(mysql ? 'CHAR(36)' : 'UUID')})`,
      );
      await db.raw('DROP TABLE IF EXISTS ucl_tags');
      await db.raw(
        'CREATE TABLE ucl_tags (id INTEGER PRIMARY KEY, tag VARCHAR(10) UNIQUE)',
      );
      await db.repo('Keys').insert(row(1));
    });

    afterAll(async () => {
      await db?.raw('DROP TABLE IF EXISTS ucl_keys').catch(() => {});
      await db?.raw('DROP TABLE IF EXISTS ucl_tags').catch(() => {});
      await norm?.disconnect().catch(() => {});
    });

    for (const [n, key] of KEYS.entries()) {
      it(`returns the existing row for a conflict on '${key}'`, async () => {
        if (db === undefined) {
          requireLive(reason);
          console.warn(`  (skipped) ${reason}`);
          return;
        }
        const incoming = { ...row(n + 2), [key]: row(1)[key] };
        const one = await db.repo('Keys').upsert(incoming, {
          conflictKeys: [key],
          updateOnConflict: [],
        });
        asserts.assertEquals(one.count, 0, 'nothing was written');
        asserts.assertEquals(one.data.map((r) => r.id), [1]);
      });
    }

    it('returns a batch in the order passed, written rows included', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const batch = await db.repo('Keys').upsert(
        [{ ...row(8), ref: row(1).ref }, row(9)],
        { conflictKeys: ['ref'], updateOnConflict: [] },
      );
      asserts.assertEquals(batch.count, 1, 'only the new row was written');
      asserts.assertEquals(batch.data.map((r) => r.id), [1, 9]);
    });

    it('reads every row a batch left alone in one query', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      // Postgres and MariaDB read a UUID back in lower case.
      const ref = (n: number) => `A0EEBC99-9C0B-4EF8-BB6D-6BB9BD3800${n}`;
      const keyRow = (id: number, refOf: number) => ({
        id,
        amount: id + 0.25,
        born: new Date(Date.UTC(2026, 4, id - 20)),
        clock: `${String(id % 24).padStart(2, '0')}:45`,
        code: `k${id}`,
        ref: ref(refOf),
      });
      await db.repo('Keys').insert([keyRow(21, 21), keyRow(22, 22)]);
      const before = queries;
      const batch = await db.repo('Keys').upsert(
        [keyRow(31, 21), keyRow(32, 22), keyRow(33, 21)],
        { conflictKeys: ['ref'], updateOnConflict: [] },
      );
      asserts.assertEquals(batch.count, 0, 'nothing was written');
      asserts.assertEquals(batch.data.map((r) => r.id), [21, 22, 21]);
      // The conflict lookup, the upsert, and one read of the rows whose
      // key no stored value equals as sent. MySQL has no RETURNING: the
      // engine also looks the table up and reads the rows back.
      asserts.assert(
        queries - before <= 3 + (mysql ? 2 : 0),
        `${queries - before} queries`,
      );
    });

    it('returns each row of a batch whose conflict key is null', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const batch = await db.repo('Tags').upsert(
        [{ id: 1, tag: null }, { id: 2, tag: null }],
        { conflictKeys: ['tag'], updateOnConflict: [] },
      );
      asserts.assertEquals(batch.count, 2, 'a null never conflicts');
      asserts.assertEquals(batch.data.map((r) => r.id), [1, 2]);
    });
  });
}
