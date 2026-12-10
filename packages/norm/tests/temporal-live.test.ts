/**
 * Temporal (effective-dating) tables against REAL databases — Postgres,
 * MariaDB, SQLite, and MongoDB. The unit/mock suite (`../temporal.test.ts`)
 * pins the query sequence and error paths; this proves the end-to-end
 * behaviour on every engine, and (on the SQL engines) that the Migrator
 * creates the injected `EffectiveFrom`/`EffectiveTo` columns + the
 * one-current `UNIQUE`. Engines that are unreachable are skipped, not
 * failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { envArgs } from '@tundralibs/utils';
import { MongoEngine } from '@tundralibs/drivers/mongo';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  type NormDb,
  NormQueryError,
  NormUnsupportedError,
  Schema,
} from '../mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const SENTINEL = '2099-12-31T23:59:59.999Z';
const ms = (v: unknown) => new Date(v as string | Date).getTime();

const FeeSchedule = Entity('fee_schedule', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Fees: Column.integer(),
}, { pk: ['Id'], temporal: { key: ['Name'] } });

/** Keyed on a digest column: the key a row is matched by is its digest. */
const FeeTokens = Entity('fee_tokens', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Token: Column.hash('SHA-256'),
  Fees: Column.integer(),
}, { pk: ['Id'], temporal: { key: ['Token'] } });

/** `replaceScheduled` on, keyed on a plain and a digest column. */
const FeePlans = Entity('fee_plans', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Token: Column.hash('SHA-256'),
  Fees: Column.integer(),
  Note: Column.varchar(20).nullable(),
}, {
  pk: ['Id'],
  temporal: { key: ['Name', 'Token'], replaceScheduled: true },
});

const dbName = () =>
  env.get('DB_SCHEMA') ? `${env.get('DB_SCHEMA')}_norm` : undefined;

/** Shared by the Mongo `dbConfig` (Norm's engine) and its `clear()`
 * throwaway engine, so both hit the same server database. */
const MONGO = {
  host: env.get('MONGO_HOST') || 'localhost',
  port: Number.parseInt(env.get('MONGO_PORT') || '27017', 10),
  database: env.get('MONGO_DB') || 'mongo',
  username: env.get('MONGO_USERNAME') || env.get('MONGO_USER') || undefined,
  password: env.get('MONGO_PASSWORD') || undefined,
  authSource: env.get('MONGO_AUTHSOURCE') || undefined,
};

type Fixture = {
  name: string;
  /** The database config Norm builds its engine from — the same env-var
   * params the fixture used to hand a raw engine constructor, now that
   * `new Norm({ engine })` is gone. */
  dbConfig: DatabaseConfig;
  /** Dialect DDL for the temporal table (undefined = schemaless / Mongo). */
  ddl?: string;
  /** The same for `fee_tokens`. */
  tokensDdl?: string;
  /** The same for `fee_plans`. */
  plansDdl?: string;
  /** Schemaless engines only: wipe leftover docs before a run. truncate()
   * is disabled on a temporal entity (it would erase the whole history),
   * and Norm exposes no filterless delete, so go straight at the driver
   * through a throwaway connection — same intent as the SQL DROP TABLE. */
  clear?: () => Promise<void>;
};

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    dbConfig: { dialect: 'sqlite', path: ':memory:' },
    ddl: `CREATE TABLE fee_schedule (
      Id TEXT PRIMARY KEY, Name TEXT NOT NULL, Fees INTEGER NOT NULL,
      EffectiveFrom TEXT NOT NULL, EffectiveTo TEXT NOT NULL,
      UNIQUE (Name, EffectiveTo))`,
    tokensDdl: `CREATE TABLE fee_tokens (
      Id TEXT PRIMARY KEY, Token TEXT NOT NULL, Fees INTEGER NOT NULL,
      EffectiveFrom TEXT NOT NULL, EffectiveTo TEXT NOT NULL,
      UNIQUE (Token, EffectiveTo))`,
    plansDdl: `CREATE TABLE fee_plans (
      Id TEXT PRIMARY KEY, Name TEXT NOT NULL, Token TEXT NOT NULL,
      Fees INTEGER NOT NULL, Note TEXT,
      EffectiveFrom TEXT NOT NULL, EffectiveTo TEXT NOT NULL,
      UNIQUE (Name, Token, EffectiveTo))`,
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
    ddl: `CREATE TABLE fee_schedule (
      "Id" VARCHAR(40) PRIMARY KEY, "Name" VARCHAR(30) NOT NULL,
      "Fees" INTEGER NOT NULL,
      "EffectiveFrom" TIMESTAMP NOT NULL, "EffectiveTo" TIMESTAMP NOT NULL,
      UNIQUE ("Name", "EffectiveTo"))`,
    tokensDdl: `CREATE TABLE fee_tokens (
      "Id" VARCHAR(40) PRIMARY KEY, "Token" VARCHAR(128) NOT NULL,
      "Fees" INTEGER NOT NULL,
      "EffectiveFrom" TIMESTAMP NOT NULL, "EffectiveTo" TIMESTAMP NOT NULL,
      UNIQUE ("Token", "EffectiveTo"))`,
    plansDdl: `CREATE TABLE fee_plans (
      "Id" VARCHAR(40) PRIMARY KEY, "Name" VARCHAR(30) NOT NULL,
      "Token" VARCHAR(128) NOT NULL, "Fees" INTEGER NOT NULL,
      "Note" VARCHAR(20),
      "EffectiveFrom" TIMESTAMP NOT NULL, "EffectiveTo" TIMESTAMP NOT NULL,
      UNIQUE ("Name", "Token", "EffectiveTo"))`,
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
    // DATETIME(6) — MariaDB TIMESTAMP caps at 2038; the sentinel is 2099.
    ddl: 'CREATE TABLE fee_schedule (' +
      '`Id` VARCHAR(40) PRIMARY KEY, `Name` VARCHAR(30) NOT NULL, ' +
      '`Fees` INT NOT NULL, ' +
      '`EffectiveFrom` DATETIME(6) NOT NULL, `EffectiveTo` DATETIME(6) NOT NULL, ' +
      'UNIQUE (`Name`, `EffectiveTo`))',
    tokensDdl: 'CREATE TABLE fee_tokens (' +
      '`Id` VARCHAR(40) PRIMARY KEY, `Token` VARCHAR(128) NOT NULL, ' +
      '`Fees` INT NOT NULL, ' +
      '`EffectiveFrom` DATETIME(6) NOT NULL, `EffectiveTo` DATETIME(6) NOT NULL, ' +
      'UNIQUE (`Token`, `EffectiveTo`))',
    plansDdl: 'CREATE TABLE fee_plans (' +
      '`Id` VARCHAR(40) PRIMARY KEY, `Name` VARCHAR(30) NOT NULL, ' +
      '`Token` VARCHAR(128) NOT NULL, `Fees` INT NOT NULL, `Note` VARCHAR(20), ' +
      '`EffectiveFrom` DATETIME(6) NOT NULL, `EffectiveTo` DATETIME(6) NOT NULL, ' +
      'UNIQUE (`Name`, `Token`, `EffectiveTo`))',
  },
  {
    name: 'mongo',
    dbConfig: { dialect: 'mongo', ...MONGO },
    // Schemaless — no CREATE/UNIQUE; the supersede is norm-managed and
    // best-effort (no transactions).
    clear: async () => {
      const clean = new MongoEngine('tmp-live-mongo-clean', MONGO);
      try {
        await clean.connect();
        await clean.deleteMany('fee_schedule', {});
        await clean.deleteMany('fee_tokens', {});
        await clean.deleteMany('fee_plans', {});
      } finally {
        await clean.disconnect().catch(() => {});
      }
    },
  },
];

/**
 * Each fixture's connected Norm, or why it could not connect. Opened while
 * the file loads, not in `beforeAll`: an unreachable MongoDB gives up after
 * 30 s, past Bun's 5 s hook limit, so on Bun the hook timed out instead of
 * the test skipping.
 */
const OPENED = await Promise.all(FIXTURES.map(async (fx) => {
  let norm: Norm | undefined;
  try {
    // `connect()` warms the pool and rejects when the database is
    // unreachable.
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
  describe(`norm temporal — live ${fx.name}`, () => {
    const { norm, reason } = OPENED[i]!;
    let db:
      | NormDb<{
        FeeSchedule: typeof FeeSchedule;
        FeeTokens: typeof FeeTokens;
        FeePlans: typeof FeePlans;
      }>
      | undefined;

    beforeAll(async () => {
      if (norm === undefined) return;
      db = norm.use(Schema('T', { FeeSchedule, FeeTokens, FeePlans }));
      if (
        fx.ddl !== undefined && fx.tokensDdl !== undefined &&
        fx.plansDdl !== undefined
      ) {
        await db.raw('DROP TABLE IF EXISTS fee_schedule').catch(() => {});
        await db.raw(fx.ddl);
        await db.raw('DROP TABLE IF EXISTS fee_tokens').catch(() => {});
        await db.raw(fx.tokensDdl);
        await db.raw('DROP TABLE IF EXISTS fee_plans').catch(() => {});
        await db.raw(fx.plansDdl);
      } else {
        // Mongo: clear any leftover documents from a previous run.
        await fx.clear?.();
      }
    });

    afterAll(async () => {
      if (db !== undefined && fx.ddl !== undefined) {
        await db.raw('DROP TABLE IF EXISTS fee_schedule').catch(() => {});
        await db.raw('DROP TABLE IF EXISTS fee_tokens').catch(() => {});
        await db.raw('DROP TABLE IF EXISTS fee_plans').catch(() => {});
      }
      await norm?.disconnect().catch(() => {});
    });

    it('a key whose only version is scheduled takes earlier versions', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeeSchedule');
      const start = new Date(Date.now() + 3_600_000);
      const earlier = new Date(start.getTime() - 60_000);
      await repo.insert({ Name: 'Sched', Fees: 1, EffectiveFrom: start });
      await repo.insert({ Name: 'Sched', Fees: 2 });
      await repo.insert({ Name: 'Sched', Fees: 3, EffectiveFrom: earlier });

      const all = await repo.find({ '@Name': 'Sched' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(all.data.map((r) => r.Fees), [2, 3, 1]);
      asserts.assertEquals(
        all.data.map((r) => ms(r.EffectiveTo)),
        [earlier.getTime(), start.getTime(), ms(SENTINEL)],
        `${fx.name}: each version ends where the next starts`,
      );

      // The scheduled version's own start is still taken.
      const err = await asserts.assertRejects(
        () => repo.insert({ Name: 'Sched', Fees: 4, EffectiveFrom: start }),
        NormQueryError,
      );
      asserts.assertEquals(err.code, 'TEMPORAL_OVERLAP');
      asserts.assertStringIncludes(err.message, 'temporal.replaceScheduled');
    });

    it('replaceScheduled: a write at the start of a scheduled version replaces it', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeePlans');
      const key = { Name: 'Swap', Token: 'swap' };
      const s1 = new Date(Date.now() + 3_600_000);
      const s2 = new Date(s1.getTime() + 3_600_000);
      const now = await repo.insert({ ...key, Fees: 1 });
      const mid = await repo.insert({
        ...key,
        Fees: 2,
        Note: 'first',
        EffectiveFrom: s1,
      });
      const last = await repo.insert({ ...key, Fees: 3, EffectiveFrom: s2 });
      await repo.insert({ ...key, Fees: 20, EffectiveFrom: s1 }); // middle
      await repo.insert({ ...key, Fees: 30, EffectiveFrom: s2 }); // last

      const all = await repo.find({ '@Name': 'Swap', '@Token': 'swap' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(
        all.data.map((
          r,
        ) => [r.Id, r.Fees, r.Note, ms(r.EffectiveFrom), ms(r.EffectiveTo)]),
        [
          [
            now.data[0]!.Id,
            1,
            null,
            ms(now.data[0]!.EffectiveFrom),
            s1.getTime(),
          ],
          [mid.data[0]!.Id, 20, null, s1.getTime(), s2.getTime()],
          [last.data[0]!.Id, 30, null, s2.getTime(), ms(SENTINEL)],
        ],
        fx.name,
      );

      // A version in force is not replaced.
      const err = await asserts.assertRejects(
        () =>
          repo.insert({
            ...key,
            Fees: 4,
            EffectiveFrom: now.data[0]!.EffectiveFrom,
          }),
        NormQueryError,
      );
      asserts.assertEquals(err.code, 'TEMPORAL_OVERLAP');
    });

    it('replaceScheduled: two writers replacing one version leave one version', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeePlans');
      const key = { Name: 'Race', Token: 'race' };
      const s1 = new Date(Date.now() + 3_600_000);
      const first = await repo.insert({ ...key, Fees: 1, EffectiveFrom: s1 });
      const results = await Promise.allSettled([
        repo.insert({ ...key, Fees: 2, EffectiveFrom: s1 }),
        repo.insert({ ...key, Fees: 3, EffectiveFrom: s1 }),
      ]);
      const all = await repo.find({ '@Name': 'Race', '@Token': 'race' });
      asserts.assertEquals(all.data.map((r) => r.Id), [first.data[0]!.Id]);
      asserts.assert([2, 3].includes(all.data[0]!.Fees), fx.name);
      asserts.assert(results.some((r) => r.status === 'fulfilled'));
    });

    it('a batch applies its rows in order', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeeSchedule');
      const res = await repo.insert([
        { Name: 'Twice', Fees: 1 },
        { Name: 'Twice', Fees: 2 },
      ]);
      asserts.assertEquals(res.count, 2);

      const all = await repo.find({ '@Name': 'Twice' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(all.data.map((r) => r.Fees), [1, 2]);
      asserts.assertEquals(
        ms(all.data[0]!.EffectiveTo),
        ms(all.data[1]!.EffectiveFrom),
        `${fx.name}: the second row closes the first`,
      );
      asserts.assertEquals(ms(all.data[1]!.EffectiveTo), ms(SENTINEL));
    });

    it('supersede timeline, @AsOf, update/upsert/truncate/delete-disabled, supplied-from', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeeSchedule');

      // Three supersedes build a contiguous, one-current timeline.
      await repo.insert({ Name: 'Gold', Fees: 100 });
      await repo.insert({ Name: 'Gold', Fees: 120 });
      await repo.insert({ Name: 'Gold', Fees: 150 });

      const current = await repo.find({
        '@Name': 'Gold',
        '@EffectiveTo': new Date(SENTINEL),
      });
      asserts.assertEquals(current.count, 1, `${fx.name}: one current`);
      asserts.assertEquals(current.data[0]!.Fees, 150);

      const all = await repo.find({ '@Name': 'Gold' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(all.data.map((r) => r.Fees), [100, 120, 150]);
      for (let i = 0; i < all.data.length - 1; i++) {
        asserts.assertEquals(
          ms(all.data[i]!.EffectiveTo),
          ms(all.data[i + 1]!.EffectiveFrom),
          `${fx.name}: contiguous periods`,
        );
      }

      // @AsOf: the version in force at an instant.
      const v1 = all.data[0]!;
      const mid = new Date((ms(v1.EffectiveFrom) + ms(v1.EffectiveTo)) / 2);
      const asOf = await repo.find({ '@Name': 'Gold', '@AsOf': mid });
      asserts.assertEquals(asOf.count, 1);
      asserts.assertEquals(asOf.data[0]!.Fees, 100);
      // "Now" per real wall-clock can race the supersede's monotonic
      // cutover clock (which strictly increases even within the SAME
      // millisecond of real time, to keep rapid same-key supersedes
      // ordered) — a fast runtime can finish all 3 inserts before real
      // time catches up to the manufactured cutover of the last one, so
      // `new Date()` here would sometimes still read as "before" it.
      // Probe just after the CURRENT version's own EffectiveFrom instead
      // — exactly what "now" needs to mean for this assertion, without
      // the race.
      const asOfNow = new Date(ms(current.data[0]!.EffectiveFrom) + 1);
      const now = await repo.find({ '@Name': 'Gold', '@AsOf': asOfNow });
      asserts.assertEquals(now.data[0]!.Fees, 150);

      // update()/upsert()/truncate()/delete() are all disabled — insert()
      // is the only write verb on a temporal table (it already
      // supersedes).
      await asserts.assertRejects(
        () => repo.update({ Name: 'Gold', Fees: 180 }),
        NormUnsupportedError,
      );
      await asserts.assertRejects(
        () =>
          repo.upsert({ Name: 'Gold', Fees: 180 }, { conflictKeys: ['Id'] }),
        NormUnsupportedError,
      );
      await asserts.assertRejects(
        () => repo.truncate(),
        NormUnsupportedError,
      );
      await asserts.assertRejects(
        () => repo.delete({ '@Name': 'Gold' }),
        NormUnsupportedError,
      );
      // None of the above touched the timeline — still 150 current.
      const stillCurrent = await repo.find({
        '@Name': 'Gold',
        '@EffectiveTo': new Date(SENTINEL),
      });
      asserts.assertEquals(stillCurrent.data[0]!.Fees, 150);

      // Supplied future EffectiveFrom schedules a version.
      const future = new Date(Date.now() + 60_000);
      const platFirst = await repo.insert({ Name: 'Plat', Fees: 500 });
      await repo.insert({ Name: 'Plat', Fees: 600, EffectiveFrom: future });
      // Same race as the Gold "now" probe above: probe just after the
      // FIRST version's own EffectiveFrom rather than an independently
      // captured `new Date()`.
      const platAsOfNow = new Date(
        ms(platFirst.data[0]!.EffectiveFrom) + 1,
      );
      const platNow = await repo.find({
        '@Name': 'Plat',
        '@AsOf': platAsOfNow,
      });
      asserts.assertEquals(platNow.data[0]!.Fees, 500);
      const platLater = await repo.find({
        '@Name': 'Plat',
        '@AsOf': new Date(future.getTime() + 1000),
      });
      asserts.assertEquals(platLater.data[0]!.Fees, 600);

      // Past EffectiveFrom is rejected.
      const err = await asserts.assertRejects(
        () =>
          repo.insert({
            Name: 'Plat',
            Fees: 700,
            EffectiveFrom: new Date(Date.now() - 60_000),
          }),
        NormQueryError,
      );
      asserts.assertEquals((err as NormQueryError).code, 'TEMPORAL_PAST');
    });

    it('a key on a hashed column supersedes', async () => {
      if (db === undefined) {
        requireLive(reason);
        console.warn(`  (skipped) ${reason}`);
        return;
      }
      const repo = db.repo('FeeTokens');
      await repo.insert({ Token: 'tok-1', Fees: 1 });
      await repo.insert({ Token: 'tok-1', Fees: 2 });
      await repo.insert({ Token: 'tok-2', Fees: 9 });

      const all = await repo.find({ '@Token': 'tok-1' }, {
        orderBy: { '@EffectiveFrom': 'ASC' },
      });
      asserts.assertEquals(all.data.map((r) => r.Fees), [1, 2]);
      asserts.assertEquals(
        ms(all.data[0]!.EffectiveTo),
        ms(all.data[1]!.EffectiveFrom),
        `${fx.name}: the second version closes the first`,
      );
      asserts.assertEquals(ms(all.data[1]!.EffectiveTo), ms(SENTINEL));
    });
  });
}
