/**
 * A default goes through the same steps as a value the caller writes:
 * `beforeWrite`, then the column's guard. Checked on insert, upsert and
 * update, with the column inside and outside the pick-list, against REAL
 * databases: SQLite, Postgres and MariaDB. Engines that are unreachable
 * are skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Guardian } from '@tundralibs/guardian';
import { envArgs } from '@tundralibs/utils';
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

const dashes = (v: string) => v.replace(/\s+/g, '-');

// Each set of columns twice: in the pick-lists, and outside them but for
// the key and `note`.
const slugs = () => ({
  id: Column.integer(),
  note: Column.varchar(9).nullable(),
  slug: Column.varchar(40).guard(Guardian.string().trim())
    .beforeWrite(dashes).default(' hello world ')
    .defaultOnUpdate(' new  one '),
  made: Column.varchar(40).guard(Guardian.string().trim())
    .beforeWrite(dashes).default(() => ' hello world '),
});
const skus = () => ({
  id: Column.integer(),
  sku: Column.varchar(20).guard(Guardian.string().maxLength(6))
    .beforeWrite((v) => `SKU-${v}`).default('ABCDE'),
});
const revs = () => ({
  id: Column.integer(),
  note: Column.varchar(9).nullable(),
  rev: Column.integer().guard(Guardian.number().max(5))
    .beforeWrite((v) => v * 2).default(4).defaultOnUpdate(4),
});
const OUT = { insert: ['id'], update: ['note'] } as const;

const App = Schema('DefaultOrder', {
  Slugs: Entity('do_slugs', slugs(), { pk: ['id'] }),
  SlugsOut: Entity('do_slugs_out', slugs(), { pk: ['id'], ...OUT }),
  Skus: Entity('do_skus', skus(), { pk: ['id'] }),
  SkusOut: Entity('do_skus_out', skus(), { pk: ['id'], insert: ['id'] }),
  Revs: Entity('do_revs', revs(), { pk: ['id'] }),
  RevsOut: Entity('do_revs_out', revs(), { pk: ['id'], ...OUT }),
});
type Registry = (typeof App)['entities'];

const DDL = [
  ...['do_slugs', 'do_slugs_out'].map((t) =>
    `CREATE TABLE ${t} (id INTEGER NOT NULL PRIMARY KEY, note VARCHAR(9), ` +
    `slug VARCHAR(40) NOT NULL, made VARCHAR(40) NOT NULL)`
  ),
  ...['do_skus', 'do_skus_out'].map((t) =>
    `CREATE TABLE ${t} (id INTEGER NOT NULL PRIMARY KEY, ` +
    `sku VARCHAR(20) NOT NULL)`
  ),
  ...['do_revs', 'do_revs_out'].map((t) =>
    `CREATE TABLE ${t} (id INTEGER NOT NULL PRIMARY KEY, note VARCHAR(9), ` +
    `rev INTEGER NOT NULL)`
  ),
];
const TABLES = DDL.map((s) => s.split(' ')[2]!);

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

/**
 * Each fixture's connected Norm, or why it could not connect. Opened while
 * the file loads, not in `beforeAll`, so an unreachable server is a skip
 * and not a hook timeout on Bun.
 */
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
  describe(`norm a default is written like a value — live ${fx.name}`, () => {
    const { norm, reason } = OPENED[i]!;
    let db: NormDb<Registry> | undefined;
    const dropAll = async () => {
      for (const table of TABLES) {
        await db?.raw(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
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
      for (const statement of DDL) await db.raw(statement);
    });

    afterAll(async () => {
      await dropAll();
      await norm?.disconnect().catch(() => {});
    });

    it('beforeWrite runs before the guard on a default, in and out of the pick-list', async () => {
      const db = live();
      if (db === undefined) return;
      const stored = async (table: string) =>
        (await db.raw<{ id: number; slug: string; made: string }>(
          `SELECT id, slug, made FROM ${table} ORDER BY id`,
        )).data.map((r) => [Number(r.id), r.slug, r.made]);
      for (const key of ['Slugs', 'SlugsOut'] as const) {
        const repo = db.repo(key);
        await repo.insert([{ id: 1 }, { id: 2 }]);
        await repo.upsert({ id: 3 }, { conflictKeys: ['id'] });
      }
      // The value the defaults hold, written by the caller.
      await db.repo('Slugs').insert({
        id: 4,
        slug: ' hello world ',
        made: ' hello world ',
      });
      const inserted = [1, 2, 3].map((
        id,
      ) => [id, '-hello-world-', '-hello-world-']);
      asserts.assertEquals(await stored('do_slugs_out'), inserted);
      asserts.assertEquals(await stored('do_slugs'), [
        ...inserted,
        [4, '-hello-world-', '-hello-world-'],
      ]);

      for (const key of ['Slugs', 'SlugsOut'] as const) {
        await db.repo(key).update({ note: 'x' }, { '@id': 1 });
        await db.repo(key).upsert({ id: 2 }, {
          conflictKeys: ['id'],
          update: { note: 'y' },
        });
      }
      for (const table of ['do_slugs', 'do_slugs_out']) {
        asserts.assertEquals(
          (await stored(table)).slice(0, 2).map((r) => r[1]),
          ['-new-one-', '-new-one-'],
        );
      }
    });

    it('a default that fails its guard after beforeWrite fails the insert', async () => {
      const db = live();
      if (db === undefined) return;
      for (const key of ['Skus', 'SkusOut'] as const) {
        const repo = db.repo(key);
        asserts.assertEquals(await paths(() => repo.insert({ id: 1 })), [
          'sku',
        ]);
        asserts.assertEquals(
          await paths(() => repo.upsert({ id: 1 }, { conflictKeys: ['id'] })),
          ['sku'],
        );
        asserts.assertEquals((await repo.count()).count, 0);
      }
      // As the same value written by the caller does.
      asserts.assertEquals(
        await paths(() => db.repo('Skus').insert({ id: 1, sku: 'ABCDE' })),
        ['sku'],
      );
    });

    it('a default that fails its guard after beforeWrite fails insert and update', async () => {
      const db = live();
      if (db === undefined) return;
      for (const key of ['Revs', 'RevsOut'] as const) {
        const repo = db.repo(key);
        asserts.assertEquals(await paths(() => repo.insert({ id: 1 })), [
          'rev',
        ]);
        await db.raw(
          `INSERT INTO ${key === 'Revs' ? 'do_revs' : 'do_revs_out'} ` +
            `(id, rev) VALUES (1, 1)`,
        );
        asserts.assertEquals(
          await paths(() => repo.update({ note: 'x' }, { '@id': 1 })),
          ['rev'],
        );
        asserts.assertEquals(
          Number((await repo.getByPK({ id: 1 })).data!.rev),
          1,
        );
      }
      // As the same value written by the caller does.
      const revs = db.repo('Revs');
      asserts.assertEquals(
        await paths(() => revs.insert({ id: 2, rev: 4 })),
        ['rev'],
      );
      asserts.assertEquals(
        await paths(() => revs.update({ rev: 4 }, { '@id': 1 })),
        ['rev'],
      );
    });
  });
}
