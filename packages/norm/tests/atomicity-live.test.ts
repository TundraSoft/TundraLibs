/**
 * Audit and temporal writes are all-or-nothing on a transaction-capable
 * engine, against REAL databases: SQLite, Postgres and MariaDB. Each
 * write here is several statements, and a `CHECK` constraint makes a
 * later one fail after the earlier ones ran: the source write before its
 * replica row, the close of a version before the insert of the next.
 * Nothing of the failed write may remain.
 *
 * MongoDB and the engines without transactions (Neon, Turso, D1) are not
 * here: there the same writes are best-effort, as `docs/NORM-Audit.md`
 * and `docs/NORM-Temporal.md` say, so the statements that ran before the
 * failure stay. Engines that are unreachable are skipped, not failed,
 * unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  type DatabaseConfig,
  Entity,
  Norm,
  type NormDb,
  Schema,
} from '../mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const SENTINEL = new Date('2099-12-31T23:59:59.999Z').getTime();
const ms = (v: unknown) => new Date(v as string | Date).getTime();

const Tasks = Entity('atom_tasks', {
  Id: Column.integer(),
  Status: Column.varchar(10),
}, { pk: ['Id'], audit: { name: 'AtomTaskAudit' } });

const Fees = Entity('atom_fees', {
  Id: Column.varchar(40).default(() => crypto.randomUUID()),
  Name: Column.varchar(30),
  Amount: Column.integer(),
}, { pk: ['Id'], temporal: { key: ['Name'] } });

const AtomSchema = Schema('Atom', { Tasks, Fees });
type Registry = (typeof AtomSchema)['entities'];

const TABLES = ['atom_task_audit', 'atom_tasks', 'atom_fees'];

/**
 * The three tables. The replica refuses the status `reject` and the
 * temporal table refuses the amount 13, so a write of either fails at its
 * last statement. A replica version with the status `kept` cannot be
 * closed, so a truncate fails at its last statement too.
 *
 * @param q Quotes an identifier for the dialect.
 * @param time The column type of the period columns.
 */
const ddl = (q: (name: string) => string, time: string): string[] => [
  `CREATE TABLE atom_tasks (${q('Id')} INTEGER PRIMARY KEY, ` +
  `${q('Status')} VARCHAR(10) NOT NULL)`,
  `CREATE TABLE atom_task_audit (${q('_auditId')} VARCHAR(26) PRIMARY KEY, ` +
  `${q('Id')} INTEGER NOT NULL, ${q('Status')} VARCHAR(10) NOT NULL, ` +
  `${q('EffectiveFrom')} ${time} NOT NULL, ` +
  `${q('EffectiveTo')} ${time} NOT NULL, ` +
  `UNIQUE (${q('Id')}, ${q('EffectiveTo')}), ` +
  `CHECK (${q('Status')} <> 'reject'), ` +
  `CHECK (${q('Status')} <> 'kept' OR ${q('EffectiveTo')} > '2090-01-01'))`,
  `CREATE TABLE atom_fees (${q('Id')} VARCHAR(40) PRIMARY KEY, ` +
  `${q('Name')} VARCHAR(30) NOT NULL, ${q('Amount')} INTEGER NOT NULL, ` +
  `${q('EffectiveFrom')} ${time} NOT NULL, ` +
  `${q('EffectiveTo')} ${time} NOT NULL, ` +
  `UNIQUE (${q('Name')}, ${q('EffectiveTo')}), ` +
  `CHECK (${q('Amount')} <> 13))`,
];

const dbName = () =>
  env.get('DB_SCHEMA') ? `${env.get('DB_SCHEMA')}_norm` : undefined;

type Fixture = { name: string; dbConfig: DatabaseConfig; ddl: string[] };

const FIXTURES: Fixture[] = [
  {
    name: 'sqlite',
    dbConfig: { dialect: 'sqlite', path: ':memory:' },
    ddl: ddl((n) => `"${n}"`, 'TEXT'),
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
    ddl: ddl((n) => `"${n}"`, 'TIMESTAMP'),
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
    ddl: ddl((n) => `\`${n}\``, 'DATETIME(6)'),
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
  describe(`norm audit and temporal atomicity — live ${fx.name}`, () => {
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
    const tasks = async (db: NormDb<Registry>) =>
      (await db.repo('Tasks').find(undefined, { orderBy: { '@Id': 'ASC' } }))
        .data.map((r) => [r.Id, r.Status]);
    const versions = async (db: NormDb<Registry>) =>
      (await db.repo('AtomTaskAudit').find(undefined, {
        orderBy: { '@Id': 'ASC', '@EffectiveFrom': 'ASC' },
      })).data.map((r) => [r.Id, r.Status, ms(r.EffectiveTo) === SENTINEL]);

    beforeAll(async () => {
      if (norm === undefined) return;
      db = norm.use(AtomSchema);
      await dropAll();
      for (const statement of fx.ddl) await db.raw(statement);
    });

    afterAll(async () => {
      await dropAll();
      await norm?.disconnect().catch(() => {});
    });

    it('an audited insert whose replica row is refused inserts nothing', async () => {
      const db = live();
      if (db === undefined) return;
      await db.repo('Tasks').insert({ Id: 1, Status: 'open' });
      await asserts.assertRejects(() =>
        db.repo('Tasks').insert({ Id: 2, Status: 'reject' })
      );
      asserts.assertEquals(await tasks(db), [[1, 'open']]);
      asserts.assertEquals(await versions(db), [[1, 'open', true]]);
    });

    it('an audited update whose new version is refused changes nothing', async () => {
      const db = live();
      if (db === undefined) return;
      await asserts.assertRejects(() =>
        db.repo('Tasks').update({ Status: 'reject' }, { '@Id': 1 })
      );
      asserts.assertEquals(await tasks(db), [[1, 'open']]);
      // The version the update closed before it failed is open again.
      asserts.assertEquals(await versions(db), [[1, 'open', true]]);

      // The same rows still take a write the replica accepts.
      await db.repo('Tasks').update({ Status: 'done' }, { '@Id': 1 });
      asserts.assertEquals(await tasks(db), [[1, 'done']]);
      asserts.assertEquals(await versions(db), [
        [1, 'open', false],
        [1, 'done', true],
      ]);
    });

    it('a temporal supersede whose new version is refused leaves the current one open', async () => {
      const db = live();
      if (db === undefined) return;
      const fees = db.repo('Fees');
      await fees.insert({ Name: 'Gold', Amount: 100 });
      await asserts.assertRejects(() =>
        fees.insert({ Name: 'Gold', Amount: 13 })
      );
      const rows = (await fees.find({ '@Name': 'Gold' })).data;
      asserts.assertEquals(
        rows.map((r) => [r.Amount, ms(r.EffectiveTo) === SENTINEL]),
        [[100, true]],
      );
    });

    it('an audited truncate in a transaction that throws is rolled back', async () => {
      const db = live();
      if (db === undefined) return;
      await asserts.assertRejects(() =>
        db.transaction(async (tx) => {
          await tx.repo('Tasks').insert({ Id: 3, Status: 'new' });
          await tx.repo('Tasks').truncate();
          throw new Error('caller fails');
        })
      );
      asserts.assertEquals(await tasks(db), [[1, 'done']]);
      asserts.assertEquals(await versions(db), [
        [1, 'open', false],
        [1, 'done', true],
      ]);
    });

    it('an audited truncate whose replica close is refused removes nothing', async () => {
      const db = live();
      if (db === undefined) return;
      await db.repo('Tasks').insert({ Id: 2, Status: 'kept' });
      await asserts.assertRejects(() => db.repo('Tasks').truncate());
      asserts.assertEquals(await tasks(db), [[1, 'done'], [2, 'kept']]);
      asserts.assertEquals(await versions(db), [
        [1, 'open', false],
        [1, 'done', true],
        [2, 'kept', true],
      ]);
    });
  });
}
