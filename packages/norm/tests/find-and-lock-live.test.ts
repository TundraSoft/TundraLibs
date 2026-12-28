/**
 * `findAndLock()` against REAL databases, with a second connection that
 * tries to write: SQLite on a file (default journal and WAL), Postgres and
 * MariaDB. Point `MARIA_*` at a MySQL server to run it there. Engines that
 * are unreachable are skipped, not failed, unless `LIVE_DB_REQUIRED=true`.
 *
 * @module
 */

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@tundralibs/compat/test';
import { makeTempDir, removeDir } from '@tundralibs/compat/file';
import { isBun, isNode } from '@tundralibs/compat/runtime';
import * as asserts from '@std/asserts';
import { envArgs } from '@tundralibs/utils';
import '@tundralibs/norm/engines/sqlite';
import {
  Column,
  type DatabaseConfig,
  EngineError,
  Entity,
  Norm,
  type NormDb,
  Schema,
} from '../mod.ts';
import { requireLive } from './requireLive.ts';

const env = envArgs('./packages/norm/');
const SECRET = 'find-and-lock-live-secret';

const Owners = Entity('fal_owners', {
  Id: Column.integer(),
  Name: Column.varchar(20),
}, { pk: ['Id'] });

let hookRuns = 0;
const Accounts = Entity('fal_accounts', {
  Id: Column.integer(),
  TenantId: Column.integer(),
  OwnerId: Column.integer(),
  Balance: Column.integer(),
  Email: Column.varchar(255).encrypt().hash(),
  EmailEnd: Column.mask('Email', (v: string) => v.split('@')[1]!),
  Pin: Column.hash('SHA-256').hidden(),
}, {
  pk: ['Id'],
  fk: {
    Owner: {
      model: 'Owners',
      on: { OwnerId: 'Id' },
      project: true,
      reverseAs: 'Accounts',
    },
  },
  audit: { name: 'FalAccountAudit' },
  hooks: {
    beforeUpdate: () => void hookRuns++,
  },
});

const LockSchema = Schema('Fal', { Owners, Accounts });
type Registry = (typeof LockSchema)['entities'];
type Db = NormDb<Registry>;

const TABLES = ['fal_account_audit', 'fal_accounts', 'fal_owners'];

const ddl = (q: (name: string) => string, time: string): string[] => {
  const columns = `${q('TenantId')} INTEGER NOT NULL, ` +
    `${q('OwnerId')} INTEGER NOT NULL, ${q('Balance')} INTEGER NOT NULL, ` +
    `${q('Email')} VARCHAR(255) NOT NULL, ` +
    `${q('Email_hash')} VARCHAR(64) NOT NULL, ` +
    `${q('Pin')} VARCHAR(64) NOT NULL`;
  return [
    `CREATE TABLE fal_owners (${q('Id')} INTEGER PRIMARY KEY, ` +
    `${q('Name')} VARCHAR(20) NOT NULL)`,
    `CREATE TABLE fal_accounts (${q('Id')} INTEGER PRIMARY KEY, ${columns})`,
    `CREATE TABLE fal_account_audit (${q('_auditId')} VARCHAR(26) ` +
    `PRIMARY KEY, ${q('Id')} INTEGER NOT NULL, ${columns}, ` +
    `${q('EffectiveFrom')} ${time} NOT NULL, ` +
    `${q('EffectiveTo')} ${time} NOT NULL)`,
  ];
};

const dbName = () =>
  env.get('DB_SCHEMA') ? `${env.get('DB_SCHEMA')}_norm` : undefined;

type Fixture = {
  name: string;
  dbConfig: DatabaseConfig;
  ddl: string[];
  wal?: boolean;
};

const DIRS = await Promise.all(
  ['journal', 'wal'].map((kind) =>
    makeTempDir({ prefix: `norm-fal-${kind}-` })
  ),
);

const FIXTURES: Fixture[] = [
  ...DIRS.map((path, i): Fixture => ({
    name: i === 0 ? 'sqlite' : 'sqlite in WAL mode',
    dbConfig: { dialect: 'sqlite', path },
    ddl: ddl((n) => `"${n}"`, 'TEXT'),
    wal: i === 1,
  })),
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
      pool: { min: 1, max: 10 },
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
      pool: { min: 1, max: 10 },
    },
    ddl: ddl((n) => `\`${n}\``, 'DATETIME(6)'),
  },
];

/** One name for every connection to a fixture: it names SQLite's file. */
const open = (dbConfig: DatabaseConfig) =>
  new Norm({ name: 'fal', database: dbConfig, secret: SECRET });

/**
 * Each fixture's connected Norm, or why it could not connect. Opened while
 * the file loads, not in `beforeAll`, so an unreachable server is a skip
 * and not a hook timeout on Bun. It needs a pool `min` of 1: with 0,
 * `connect()` opens nothing and never finds the server missing.
 */
const OPENED = await Promise.all(FIXTURES.map(async (fx) => {
  let norm: Norm | undefined;
  try {
    norm = open(fx.dbConfig);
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

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** `'done'` or `'failed'` once `work` settles, `'waiting'` if it has not
 * after `ms`. */
const stateOf = (work: Promise<unknown>, ms: number) =>
  Promise.race([
    work.then(() => 'done', () => 'failed'),
    sleep(ms).then(() => 'waiting'),
  ]);

/** A callback that lets everyone through once `count` callers arrived. */
const barrier = (count: number) => {
  const { promise, resolve } = Promise.withResolvers<void>();
  return () => {
    if (--count === 0) resolve();
    return promise;
  };
};

const engineCode = (e: unknown) => e instanceof EngineError ? e.code : e;

afterAll(async () => {
  for (const dir of DIRS) await removeDir(dir, { recursive: true });
});

for (const [i, fx] of FIXTURES.entries()) {
  describe(`norm findAndLock — live ${fx.name}`, () => {
    const { norm, reason } = OPENED[i]!;
    const { dialect } = fx.dbConfig;
    const sqlite = dialect === 'sqlite';
    let db: Db | undefined;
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
    /** Run `fn` on a connection of its own, as another process would. */
    const elsewhere = async <T>(
      fn: (db: Db) => Promise<T>,
      options: { busyTimeoutMs?: number } = {},
    ): Promise<T> => {
      const other = open({ ...fx.dbConfig, ...options } as DatabaseConfig);
      try {
        await other.connect();
        return await fn(other.use(LockSchema));
      } finally {
        await other.disconnect();
      }
    };
    const setBalance = (Id: number, Balance: number) =>
      elsewhere((other) =>
        other.repo('Accounts').update({ Balance }, { '@Id': Id })
      );
    const balance = async (db: Db, Id = 1) =>
      (await db.repo('Accounts').findOne({ '@Id': Id })).data?.Balance;
    /** The state of a second connection's write while `hold` runs in a
     * transaction, and once that transaction is over. */
    const contend = async (
      db: Db,
      hold: (tx: Db) => Promise<unknown>,
      write: () => Promise<unknown>,
    ) => {
      let work: Promise<unknown> | undefined;
      let during: string | undefined;
      await db.transaction(async (tx) => {
        await hold(tx);
        work = write();
        during = await stateOf(work, 400);
      });
      return [during, await stateOf(work!, 5000)];
    };
    /** A write that meets a lock waits for it, or on SQLite fails. */
    const BLOCKED = sqlite ? ['failed', 'failed'] : ['waiting', 'done'];
    const FREE = ['done', 'done'];

    beforeAll(async () => {
      if (norm === undefined) return;
      db = norm.use(LockSchema);
      await dropAll();
      if (fx.wal) await db.raw('PRAGMA journal_mode = WAL');
      for (const statement of fx.ddl) await db.raw(statement);
      await db.repo('Owners').insert({ Id: 1, Name: 'Ann' });
    });

    beforeEach(async () => {
      if (db === undefined) return;
      await db.repo('Accounts').delete({});
      await db.raw('DELETE FROM fal_account_audit');
      // Written out of key order, so an unordered read shows.
      await db.repo('Accounts').insert([3, 1, 2].map((Id) => ({
        Id,
        TenantId: Id === 3 ? 2 : 1,
        OwnerId: 1,
        Balance: 0,
        Email: `a${Id}@example.com`,
        Pin: `000${Id}`,
      })));
    });

    afterAll(async () => {
      await dropAll();
      await norm?.disconnect().catch(() => {});
    });

    it('keeps every other connection from writing the row', async () => {
      const db = live();
      if (db === undefined) return;
      const hold = (tx: Db) => tx.repo('Accounts').findAndLock({ '@Id': 1 });
      asserts.assertEquals(
        await contend(db, hold, () => setBalance(1, 5)),
        BLOCKED,
      );
      asserts.assertEquals(
        await contend(
          db,
          hold,
          () =>
            elsewhere((other) => other.repo('Accounts').deleteByPK({ Id: 1 })),
        ),
        BLOCKED,
      );
      // SQLite has no row locks: the whole database is held.
      asserts.assertEquals(
        await contend(db, hold, () => setBalance(2, 5)),
        sqlite ? BLOCKED : FREE,
      );
      // Reads go on.
      asserts.assertEquals(
        await contend(db, hold, () => elsewhere((other) => balance(other))),
        FREE,
      );
    });

    it('loses no update where a plain find does', async () => {
      const db = live();
      if (db === undefined) return;
      const add = (db: Db, read: 'find' | 'findAndLock') =>
        db.transaction(async (tx) => {
          const accounts = tx.repo('Accounts');
          const { data } = await accounts[read]({ '@Id': 1 });
          await sleep(10);
          await accounts.update(
            { Balance: data[0]!.Balance + 1 },
            { '@Id': 1 },
          );
        });
      const twenty = (run: () => Promise<unknown>) =>
        Promise.all(Array.from({ length: 20 }, run));
      if (!sqlite) {
        await twenty(() => add(db, 'findAndLock'));
        asserts.assertEquals(await balance(db), 20);
        await db.repo('Accounts').update({ Balance: 0 }, { '@Id': 1 });
        // MariaDB 11.8 refuses a stale update; MariaDB 11.4 and MySQL lose it.
        await twenty(() =>
          add(db, 'find').catch((e) => {
            asserts.assertEquals(dialect, 'maria');
            asserts.assertEquals(engineCode(e), 'QUERY_EXECUTION_FAILED');
          })
        );
        asserts.assertLess((await balance(db))!, 20);
        return;
      }
      // SQLite refuses a transaction that cannot have the lock, so each
      // runs again until it can.
      const untilDone = async (): Promise<void> => {
        try {
          await elsewhere((other) => add(other, 'findAndLock'));
        } catch (e) {
          asserts.assertEquals(engineCode(e), 'QUERY_EXECUTION_FAILED');
          await sleep(5 + Math.random() * 20);
          await untilDone();
        }
      };
      await twenty(untilDone);
      asserts.assertEquals(await balance(db), 20);
    });

    if (sqlite) {
      it('refuses the second transaction at its read, where a plain find lets both decide', async () => {
        const db = live()!;
        for (const read of ['find', 'findAndLock'] as const) {
          let decided = 0;
          const bothRead = barrier(2);
          const run = () =>
            elsewhere((other) =>
              other.transaction(async (tx) => {
                const accounts = tx.repo('Accounts');
                try {
                  await accounts[read]({ '@Id': 1 });
                  decided++;
                } finally {
                  await bothRead();
                }
                await accounts.update({ Balance: 1 }, { '@Id': 1 });
              })
            );
          const outcomes = await Promise.allSettled([run(), run()]);
          asserts.assertEquals(decided, read === 'find' ? 2 : 1);
          asserts.assert(
            outcomes.some(({ status }) => status === 'rejected'),
          );
        }
        asserts.assertEquals(await balance(db), 1);
      });

      it('waits up to busyTimeoutMs for the lock', async () => {
        const db = live()!;
        await db.transaction(async (tx) => {
          await tx.repo('Accounts').findAndLock({ '@Id': 1 });
          const started = Date.now();
          const error = await asserts.assertRejects(
            () =>
              elsewhere(
                (other) =>
                  other.transaction((tx2) =>
                    tx2.repo('Accounts').findAndLock({ '@Id': 1 })
                  ),
                { busyTimeoutMs: 300 },
              ),
            EngineError,
            'database is locked',
          );
          asserts.assertEquals(error.code, 'QUERY_EXECUTION_FAILED');
          asserts.assertGreaterOrEqual(Date.now() - started, 290);
        });
      });

      it('takes the lock without touching rows, hooks, triggers or the audit replica', async () => {
        const db = live()!;
        await db.raw('CREATE TABLE fal_fired (what TEXT)');
        await db.raw(
          'CREATE TRIGGER fal_trigger AFTER UPDATE ON fal_accounts ' +
            "BEGIN INSERT INTO fal_fired VALUES ('update'); END",
        );
        const read = async (sql: string) => (await db.raw(sql)).data;
        const before = await read('SELECT * FROM fal_account_audit');
        const rows = await read('SELECT * FROM fal_accounts');
        hookRuns = 0;
        try {
          const { count } = await db.transaction((tx) =>
            tx.repo('Accounts').findAndLock({ '@Id': 1 })
          );
          asserts.assertEquals(count, 1);
          asserts.assertEquals(await read('SELECT * FROM fal_fired'), []);
          asserts.assertEquals(
            await read('SELECT * FROM fal_account_audit'),
            before,
          );
          asserts.assertEquals(await read('SELECT * FROM fal_accounts'), rows);
          asserts.assertEquals(hookRuns, 0);
        } finally {
          await db.raw('DROP TRIGGER fal_trigger');
          await db.raw('DROP TABLE fal_fired');
        }
      });
    }

    if (fx.wal) {
      it('fails after another connection wrote since the transaction first read', async () => {
        const db = live()!;
        const error = await asserts.assertRejects(
          () =>
            elsewhere((other) =>
              other.transaction(async (tx) => {
                await tx.repo('Accounts').find({ '@Id': 1 });
                await setBalance(2, 5);
                await tx.repo('Accounts').findAndLock({ '@Id': 1 });
              })
            ),
          EngineError,
          'database is locked',
        );
        asserts.assertEquals(error.code, 'QUERY_EXECUTION_FAILED');
        // Asked first, the lock keeps that writer out.
        await db.transaction(async (tx) => {
          await tx.repo('Accounts').findAndLock({ '@Id': 1 });
          await asserts.assertRejects(() => setBalance(2, 6));
        });
      });
    }

    it('frees the row on commit and on a throw', async () => {
      const db = live();
      if (db === undefined) return;
      await db.transaction(async (tx) => {
        await tx.repo('Accounts').findAndLock({ '@Id': 1 });
        await tx.repo('Accounts').update({ Balance: 7 }, { '@Id': 1 });
      });
      asserts.assertEquals(await stateOf(setBalance(1, 8), 5000), 'done');
      await asserts.assertRejects(
        () =>
          db.transaction(async (tx) => {
            await tx.repo('Accounts').findAndLock({ '@Id': 1 });
            await tx.repo('Accounts').update({ Balance: 9 }, { '@Id': 1 });
            throw new Error('caller fails');
          }),
        Error,
        'caller fails',
      );
      asserts.assertEquals(await balance(db), 8);
      asserts.assertEquals(await stateOf(setBalance(1, 10), 5000), 'done');
      asserts.assertEquals(await balance(db), 10);
    });

    it('frees the row at the transaction limit and refuses the late write', async () => {
      const db = live();
      if (db === undefined) return;
      let late: unknown;
      const holder = db.transaction(async (tx) => {
        await tx.repo('Accounts').findAndLock({ '@Id': 1 });
        await tx.repo('Accounts').update({ Balance: 9 }, { '@Id': 1 });
        await sleep(1300);
        // The callback still runs, and the row is another's to write.
        asserts.assertEquals(await stateOf(setBalance(1, 4), 5000), 'done');
        await tx.repo('Accounts').update({ Balance: 99 }, { '@Id': 1 })
          .catch((e) => late = e);
      }, { timeout: 1 });
      const error = await asserts.assertRejects(() => holder);
      asserts.assertEquals(engineCode(late), 'TRANSACTION_NOT_FOUND');
      asserts.assertEquals(engineCode(error), 'TRANSACTION_OPERATION_ERROR');
      asserts.assertEquals(await balance(db), 4);
    });

    it('keeps or frees a lock taken in a savepoint that rolls back, by engine', async () => {
      const db = live();
      if (db === undefined) return;
      const state = await contend(
        db,
        async (tx) => {
          await tx.repo('Accounts').find({ '@Id': 2 });
          await asserts.assertRejects(
            () =>
              tx.transaction(async (sp) => {
                await sp.repo('Accounts').findAndLock({ '@Id': 1 });
                throw new Error('undo');
              }),
            Error,
            'undo',
          );
        },
        () => setBalance(1, 5),
      );
      asserts.assertEquals(state, dialect === 'postgres' ? FREE : BLOCKED);
      // One that succeeds keeps it, on every engine.
      asserts.assertEquals(
        await contend(
          db,
          (tx) =>
            tx.transaction((sp) =>
              sp.repo('Accounts').findAndLock({ '@Id': 1 })
            ),
          () => setBalance(1, 5),
        ),
        BLOCKED,
      );
    });

    it('returns an empty list when nothing matches, and may not keep such a row out', async () => {
      const db = live();
      if (db === undefined) return;
      let found: unknown;
      const state = await contend(
        db,
        async (tx) => {
          const { data, count } = await tx.repo('Accounts').findAndLock({
            '@Id': 9,
          });
          found = { data, count };
        },
        () =>
          elsewhere((other) =>
            other.repo('Accounts').insert({
              Id: 9,
              TenantId: 1,
              OwnerId: 1,
              Balance: 0,
              Email: 'a9@example.com',
              Pin: '0009',
            })
          ),
      );
      asserts.assertEquals(found, { data: [], count: 0 });
      asserts.assertEquals(state, dialect === 'postgres' ? FREE : BLOCKED);
    });

    it('reads as find does: scope, encrypted and hashed columns, masks', async () => {
      const db = live();
      if (db === undefined) return;
      await db.scope({ '@TenantId': 1 }).transaction(async (tx) => {
        const accounts = tx.repo('Accounts');
        // By primary key, without tenant 2's row.
        const all = await accounts.findAndLock({ '@Balance': 0 });
        asserts.assertEquals(
          all.data.map((row) => [row.Id, row.Email, row.EmailEnd]),
          [1, 2].map((Id) => [Id, `a${Id}@example.com`, 'example.com']),
        );
        // Neither the eager relation nor the hidden column.
        asserts.assertEquals(
          ['Owner', 'Pin'].filter((key) => key in all.data[0]!),
          [],
        );
        asserts.assertEquals(all.scoped, { '@TenantId': 1 });
        const byEmail = await accounts.findAndLock({
          '@Email': 'a2@example.com',
        });
        asserts.assertEquals(byEmail.data.map((row) => row.Id), [2]);
        const byPin = await accounts.findAndLock({ '@Pin': '0001' }, {
          project: { '@Id': true, '@EmailEnd': 'domain' },
        });
        asserts.assertEquals(byPin.data, [{ Id: 1, domain: 'example.com' }]);
        const last = await accounts.findAndLock({ '@Balance': 0 }, {
          orderBy: { '@Id': 'DESC' },
          limit: 1,
          decrypt: false,
        });
        asserts.assertEquals(last.data.map((row) => row.Id), [2]);
        asserts.assertNotEquals(last.data[0]!.Email, 'a2@example.com');
      });
      // The eager relation that find() adds.
      asserts.assertEquals(
        (await db.repo('Accounts').findOne({ '@Id': 1 })).data?.Owner,
        { Id: 1, Name: 'Ann' },
      );
    });

    if (!sqlite) {
      it('never returns an older value after an earlier read', async () => {
        const db = live();
        if (db === undefined) return;
        const read = db.transaction(async (tx) => {
          const accounts = tx.repo('Accounts');
          await accounts.find({ '@Id': 1 });
          await setBalance(1, 7);
          return (await accounts.findAndLock({ '@Id': 1 })).data[0]!.Balance;
        });
        // MariaDB 11.8 refuses the call instead.
        const outcome = await read.catch(engineCode);
        asserts.assert(
          outcome === 7 ||
            (dialect === 'maria' && outcome === 'QUERY_EXECUTION_FAILED'),
          `got ${outcome}`,
        );
      });

      it('two calls for the same rows do not deadlock', async () => {
        const db = live();
        if (db === undefined) return;
        const run = (ids: number[]) =>
          db.transaction(async (tx) => {
            const { data } = await tx.repo('Accounts').findAndLock({
              '@Id': { $in: ids },
            });
            await sleep(2);
            return data.map((row) => row.Id);
          });
        const reads = await Promise.all(
          Array.from(
            { length: 20 },
            (_, n) => run(n % 2 === 0 ? [3, 1, 2] : [2, 3, 1]),
          ),
        );
        for (const ids of reads) asserts.assertEquals(ids, [1, 2, 3]);
      });

      it('two transactions locking in opposite order: one gets DEADLOCK', async () => {
        const db = live();
        if (db === undefined) return;
        const bothHold = barrier(2);
        const run = (first: number, second: number) =>
          db.transaction(async (tx) => {
            await tx.repo('Accounts').findAndLock({ '@Id': first });
            await bothHold();
            await tx.repo('Accounts').findAndLock({ '@Id': second });
          });
        const outcomes = await Promise.allSettled([run(1, 2), run(2, 1)]);
        asserts.assertEquals(
          outcomes.flatMap((o) =>
            o.status === 'rejected' ? [engineCode(o.reason)] : []
          ),
          ['DEADLOCK'],
        );
      });

      it('a waiter gives up at its own transaction limit or the server lock timeout', async () => {
        const db = live();
        if (db === undefined) return;
        const setting = dialect === 'postgres'
          ? "SET LOCAL lock_timeout = '1s'"
          : 'SET innodb_lock_wait_timeout = 1';
        const wait = (timeout: number, first?: string) =>
          elsewhere((other) =>
            other.transaction(async (tx) => {
              if (first !== undefined) await tx.raw(first);
              await tx.repo('Accounts').findAndLock({ '@Id': 1 });
            }, { timeout })
          ).then(() => 'done', engineCode);
        await db.transaction(async (tx) => {
          await tx.repo('Accounts').findAndLock({ '@Id': 1 });
          asserts.assertEquals(await wait(30, setting), 'LOCK_TIMEOUT');
          // Not on Node and Bun with Postgres: compat's socket there may
          // never settle a read that closing it cut off, so the statement
          // hangs.
          if ((isNode || isBun) && dialect === 'postgres') return;
          asserts.assertEquals(
            await wait(1),
            dialect === 'postgres' ? 'CONNECTION_LOST' : 'QUERY_TIMEOUT',
          );
        });
      });

      it('locks only the rows it returns when an index finds them', async () => {
        const db = live();
        if (db === undefined) return;
        const hold = (tx: Db) =>
          tx.repo('Accounts').findAndLock({ '@TenantId': 1 });
        // Row 3 is another tenant's. InnoDB locks each row it reads.
        const write = () => setBalance(3, 5);
        asserts.assertEquals(
          await contend(db, hold, write),
          dialect === 'postgres' ? FREE : BLOCKED,
        );
        const q = dialect === 'postgres' ? '"' : '`';
        await db.raw(
          `CREATE INDEX fal_tenant ON fal_accounts (${q}TenantId${q})`,
        );
        try {
          asserts.assertEquals(await contend(db, hold, write), FREE);
        } finally {
          await db.raw(
            dialect === 'postgres'
              ? 'DROP INDEX fal_tenant'
              : 'DROP INDEX fal_tenant ON fal_accounts',
          );
        }
      });
    }
  });
}
