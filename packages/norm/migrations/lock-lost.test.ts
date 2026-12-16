/**
 * A migrator whose file or table lock is taken over stops with
 * `LOCK_LOST` before its next statement, and a live one keeps its lock
 * through a statement longer than `lockStaleMs`. Real SQLite.
 *
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import {
  deleteFile,
  makeTempDir,
  pathExists,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import '@tundralibs/norm/engines/sqlite';
import { Column, Entity, Norm, Schema } from '../mod.ts';
import { NormMigrationError } from '../errors/mod.ts';
import { runtimeOf } from '../Norm.ts';
import type { Executor } from '../executor.ts';
import {
  buildSnapshot,
  dirSource,
  FileLock,
  memorySource,
  type MigrationLock,
  Migrator,
  TableLock,
} from './mod.ts';

const LOCK = 'migrator.lock';

const Items = (index?: 'a' | 'b') =>
  Entity('lt_items', {
    id: Column.integer(),
    a: Column.integer(),
    b: Column.integer(),
  }, { pk: ['id'], ...(index ? { index: { ix: [index] } } : {}) });

/** Two Norms on one SQLite file, as two processes would be. */
async function open() {
  const dbDir = await makeTempDir({ prefix: 'norm-lock-lost-db-' });
  const dir = await makeTempDir({ prefix: 'norm-lock-lost-mig-' });
  // One name: the engine keeps its file at `<path>/<name>/main.db`.
  const database = { dialect: 'sqlite', path: dbDir } as const;
  const a = new Norm({ name: 'lock-lost', database });
  const b = new Norm({ name: 'lock-lost', database });
  const close = async () => {
    await a.disconnect();
    await b.disconnect();
    await removeDir(dbDir, { recursive: true });
    await removeDir(dir, { recursive: true });
  };
  return { a, b, dir, close };
}

/** Replace `db`'s executor with `wrap(real)`. */
function wrapExecutor(db: object, wrap: (real: Executor) => Executor) {
  const rt = runtimeOf(db) as { executor: Executor };
  rt.executor = wrap(rt.executor);
}

describe('norm.migrations lock loss', () => {
  it('FileLock.touch reports a lock a contender took over, and does not overwrite it', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-lost-file-' });
    try {
      const holder = new FileLock(dir, 60_000);
      await holder.acquire();
      asserts.assertEquals(await holder.touch(), true);
      const contender = new FileLock(dir, 0); // judges any lock stale
      await contender.acquire(500);
      const taken = await readTextFile(`${dir}/${LOCK}`);
      asserts.assertEquals(await holder.touch(), false);
      asserts.assertEquals(holder.held, false);
      asserts.assertEquals(await readTextFile(`${dir}/${LOCK}`), taken);
      asserts.assertEquals(await contender.touch(), true);
      await contender.release();

      const deleted = new FileLock(dir, 60_000);
      await deleted.acquire();
      await deleteFile(`${dir}/${LOCK}`);
      asserts.assertEquals(await deleted.touch(), false);
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('FileLock.touch looks again for a file a contender moved aside for a moment', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-lost-aside-' });
    try {
      const holder = new FileLock(dir, 60_000);
      await holder.acquire();
      // A contender's reclaim renames the file aside, reads it, and puts
      // back one that changed. The file comes back while touch waits its
      // 100ms to look again: that wait is held until the write lands, so
      // a slow runner cannot make it look before.
      const path = `${dir}/${LOCK}`;
      const text = await readTextFile(path);
      await deleteFile(path);
      const realSetTimeout = globalThis.setTimeout;
      let restored: Promise<void> | undefined;
      globalThis.setTimeout = ((fn: () => void, ms?: number) => {
        if (ms !== 100 || restored !== undefined) {
          return realSetTimeout(fn, ms);
        }
        restored = writeTextFile(path, text).then(() => {
          realSetTimeout(fn, 0);
        });
        return 0;
      }) as typeof setTimeout;
      let touched;
      try {
        touched = await holder.touch();
      } finally {
        globalThis.setTimeout = realSetTimeout;
      }
      asserts.assert(restored !== undefined, 'touch did not look again');
      asserts.assertEquals(touched, true);
      asserts.assertEquals(holder.held, true);
      await holder.release();
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('FileLock does not reclaim a lock that changed after it was judged stale', async () => {
    const dir = await makeTempDir({ prefix: 'norm-lock-lost-judge-' });
    try {
      // A legacy lock file is aged by its mtime. While the contender reads
      // it, a live holder replaces it with a fresh lock.
      await writeTextFile(`${dir}/${LOCK}`, 'legacy-bare-token');
      const live = JSON.stringify({
        token: 'live',
        stampedAt: Date.now() + 60_000,
        owner: 'live-pod/1',
      });
      const contender = new FileLock(dir, 60_000);
      Object.assign(contender, {
        __mtimeMs: async () => {
          await writeTextFile(`${dir}/${LOCK}`, live);
          return Date.now() - 3_600_000;
        },
      });
      const err = await asserts.assertRejects(
        () => contender.acquire(150),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertEquals(await readTextFile(`${dir}/${LOCK}`), live);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('TableLock.touch reports a lock a contender took over', async () => {
    const { a, close } = await open();
    try {
      const db = a.use(Schema('App', { Items: Items() }));
      const holder = new TableLock(db, 60_000);
      await holder.acquire();
      asserts.assertEquals(await holder.touch(), true);
      const contender = new TableLock(db, 0);
      await contender.acquire(500);
      asserts.assertEquals(await holder.touch(), false);
      asserts.assertEquals(holder.held, false);
      asserts.assertEquals(await contender.touch(), true);
      await contender.release();
    } finally {
      await close();
    }
  });

  it('apply() stops with LOCK_LOST before the next statement once touch reports the lock lost', async () => {
    const { a, close } = await open();
    try {
      const db = a.use(Schema('App', {
        Items: Items(),
        Other: Entity('lt_other', { id: Column.integer() }, { pk: ['id'] }),
      }));
      const source = memorySource({
        snapshots: {
          1: buildSnapshot(runtimeOf(db).registry, '2026-01-01T00:00:00.000Z'),
        },
      });
      let lost = false;
      const lock: MigrationLock = {
        acquire: () => Promise.resolve(),
        touch: () => Promise.resolve(!lost),
        release: () => Promise.resolve(),
      };
      const ran: string[] = [];
      wrapExecutor(db, (real) => ({
        ...real,
        ddl: async (q, txId) => {
          ran.push((q as { table: string }).table);
          const res = await real.ddl(q, txId);
          lost = true;
          return res;
        },
      }));
      const mig = new Migrator(db, { source, lock });
      const err = await asserts.assertRejects(
        () => mig.apply(),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_LOST');
      asserts.assertEquals(ran.length, 1);
      asserts.assertEquals((await mig.status()).dbVersion, 0);

      // A lock whose touch resolves nothing counts as held.
      lock.touch = () => Promise.resolve();
      asserts.assertEquals((await mig.apply()).applied, [1]);
    } finally {
      await close();
    }
  });

  it('the heartbeat re-stamps the lock during a statement longer than lockStaleMs', async () => {
    const { a, dir, close } = await open();
    try {
      const db = a.use(Schema('App', { Items: Items() }));
      const mig = new Migrator(db, { dir, lockStaleMs: 300 });
      await mig.snapshot();
      const stampOf = async () => {
        try {
          const text = await readTextFile(`${dir}/${LOCK}`);
          return (JSON.parse(text) as { stampedAt: number }).stampedAt;
        } catch {
          return undefined; // read while the heartbeat rewrites it
        }
      };
      wrapExecutor(db, (real) => ({
        ...real,
        ddl: async (q, txId) => {
          // The statement lasts until the heartbeat has re-stamped the
          // file lock twice and lockStaleMs has passed. A contender reads
          // these stamps; racing one against the clock flaked on slow
          // runners, while a missing heartbeat still fails at the deadline.
          const began = Date.now();
          const stamps = new Set([await stampOf()]);
          stamps.delete(undefined);
          while (stamps.size < 3 || Date.now() - began < 300) {
            if (Date.now() - began > 5_000) {
              throw new Error('the heartbeat did not re-stamp the lock');
            }
            await new Promise((r) => setTimeout(r, 20));
            const stamp = await stampOf();
            if (stamp !== undefined) stamps.add(stamp);
          }
          return real.ddl(q, txId);
        },
      }));
      asserts.assertEquals((await mig.apply()).applied, [1]);
    } finally {
      await close();
    }
  });

  it('a lockStaleMs past the timer maximum does not re-stamp the lock every millisecond', async () => {
    const { a, close } = await open();
    try {
      const db = a.use(Schema('App', { Items: Items() }));
      const source = memorySource({
        snapshots: {
          1: buildSnapshot(runtimeOf(db).registry, '2026-01-01T00:00:00.000Z'),
        },
      });
      let touches = 0;
      const lock: MigrationLock = {
        acquire: () => Promise.resolve(),
        touch: () => {
          touches++;
          return Promise.resolve(true);
        },
        release: () => Promise.resolve(),
      };
      wrapExecutor(db, (real) => ({
        ...real,
        ddl: async (q, txId) => {
          await new Promise((r) => setTimeout(r, 100));
          return real.ddl(q, txId);
        },
      }));
      // A third of it is 2^32 ms, past the 2^31 - 1 a timer takes.
      const mig = new Migrator(db, { source, lock, lockStaleMs: 3 * 2 ** 32 });
      asserts.assertEquals((await mig.apply()).applied, [1]);
      // One touch before the version, one before its statement and one
      // before its history row.
      asserts.assertEquals(touches, 3);
    } finally {
      await close();
    }
  });

  it('a second call on the same Migrator that times out leaves the first call its locks', async () => {
    const { a, b, dir, close } = await open();
    try {
      await new Migrator(a.use(Schema('App', { Items: Items() })), { dir })
        .snapshot();
      const db = a.use(Schema('App', { Items: Items('a') }));
      await new Migrator(db, { dir }).snapshot();
      // Pause the first call between version 1 and version 2.
      let paused!: () => void;
      const stopped = new Promise<void>((r) => paused = r);
      let resume!: () => void;
      const resumed = new Promise<void>((r) => resume = r);
      let txs = 0;
      wrapExecutor(db, (real) => ({
        ...real,
        transaction: async (fn, opts) => {
          const out = await real.transaction(fn, opts);
          if (++txs === 1) {
            paused();
            await resumed;
          }
          return out;
        },
      }));
      const mig = new Migrator(db, { dir });
      const first = mig.apply();
      await stopped;

      const err = await asserts.assertRejects(
        () => mig.apply({ lockTimeoutMs: 200 }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
      const rows = await runtimeOf(b.use(Schema('App', { Items: Items() })))
        .executor.raw('SELECT token FROM _norm_migration_lock');
      asserts.assertEquals(rows.data.length, 1);
      await asserts.assertRejects(() => new FileLock(dir).acquire(300));

      resume();
      asserts.assertEquals((await first).applied, [1, 2]);
    } finally {
      await close();
    }
  });

  it('clearProgress() waits for the locks of a running apply()', async () => {
    const { a, b, dir, close } = await open();
    try {
      const db = a.use(Schema('App', { Items: Items() }));
      await new Migrator(db, { dir }).snapshot();
      let paused!: () => void;
      const stopped = new Promise<void>((r) => paused = r);
      let resume!: () => void;
      const resumed = new Promise<void>((r) => resume = r);
      wrapExecutor(db, (real) => ({
        ...real,
        transaction: async (fn, opts) => {
          paused();
          await resumed;
          return real.transaction(fn, opts);
        },
      }));
      const applying = new Migrator(db, { dir }).apply();
      await stopped;
      const other = new Migrator(b.use(Schema('App', { Items: Items() })), {
        dir,
      });
      const err = await asserts.assertRejects(
        () => other.clearProgress(1, { lockTimeoutMs: 200 }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      asserts.assertEquals(await pathExists(`${dir}/${LOCK}`), true);
      resume();
      asserts.assertEquals((await applying).applied, [1]);
      asserts.assertEquals(await other.clearProgress(1), false);
    } finally {
      await close();
    }
  });

  it('two migrators with their own migrations folders, as on two hosts, exclude each other', async () => {
    const { a, b, dir, close } = await open();
    const other = await makeTempDir({ prefix: 'norm-lock-lost-host-b-' });
    try {
      const dbA = a.use(Schema('App', { Items: Items() }));
      await new Migrator(dbA, { dir }).snapshot();
      await writeTextFile(
        `${other}/0001.json`,
        await readTextFile(`${dir}/0001.json`),
      );
      let paused!: () => void;
      const stopped = new Promise<void>((r) => paused = r);
      let resume!: () => void;
      const resumed = new Promise<void>((r) => resume = r);
      wrapExecutor(dbA, (real) => ({
        ...real,
        transaction: async (fn, opts) => {
          paused();
          await resumed;
          return real.transaction(fn, opts);
        },
      }));
      const applying = new Migrator(dbA, { dir }).apply();
      await stopped;
      const dbB = b.use(Schema('App', { Items: Items() }));
      const err = await asserts.assertRejects(
        () => new Migrator(dbB, { dir: other }).apply({ lockTimeoutMs: 300 }),
        NormMigrationError,
      );
      asserts.assertEquals(err.code, 'LOCK_TIMEOUT');
      resume();
      asserts.assertEquals((await applying).applied, [1]);
      asserts.assertEquals(
        (await new Migrator(dbB, { dir: other }).apply()).applied,
        [],
      );
    } finally {
      await removeDir(other, { recursive: true });
      await close();
    }
  });

  for (const kind of ['FileLock', 'TableLock'] as const) {
    it(`a migrator that stopped while a contender took its ${kind} over stops with LOCK_LOST and leaves the contender's index`, async () => {
      const { a, b, dir, close } = await open();
      try {
        const v1 = b.use(Schema('App', { Items: Items('a') }));
        await new Migrator(v1, { dir }).snapshot();
        await new Migrator(v1, { dir }).apply();
        // v2 drops index `ix`; v3 creates a new `ix` on another column.
        const v2 = b.use(Schema('App', { Items: Items() }));
        await new Migrator(v2, { dir }).snapshot();
        const v3 = b.use(Schema('App', { Items: Items('b') }));
        await new Migrator(v3, { dir }).snapshot();

        // A's lock is re-stamped every 5 minutes (the default
        // lockStaleMs): within this test it is never re-stamped, as if
        // A's process were stopped. B judges it stale after 300ms.
        const options = (staleMs?: number) =>
          kind === 'FileLock'
            ? { dir, lockStaleMs: staleMs }
            : { source: dirSource(dir), lockStaleMs: staleMs };
        const dbA = a.use(Schema('App', { Items: Items('b') }));
        let paused!: () => void;
        const stopped = new Promise<void>((r) => paused = r);
        let resume!: () => void;
        const resumed = new Promise<void>((r) => resume = r);
        wrapExecutor(dbA, (real) => ({
          ...real,
          transaction: async (fn, opts) => {
            paused();
            await resumed;
            return real.transaction(fn, opts);
          },
        }));
        const migA = new Migrator(dbA, options());
        const applying = migA.apply({ allowDrop: true }).catch((e) => e);
        await stopped;
        const migB = new Migrator(v3, options(300));
        asserts.assertEquals(
          (await migB.apply({ allowDrop: true })).applied,
          [2, 3],
        );
        resume();
        const err = await applying;
        asserts.assertInstanceOf(err, NormMigrationError);
        asserts.assertEquals(err.code, 'LOCK_LOST');
        const indexes = await v3.raw<{ sql: string }>(
          `SELECT sql FROM sqlite_master WHERE type = 'index' AND ` +
            `tbl_name = 'lt_items' AND sql IS NOT NULL`,
        );
        asserts.assertEquals(indexes.data.length, 1);
        asserts.assertMatch(indexes.data[0]!.sql, /\("?b"?\)/);
        asserts.assertEquals((await migB.status()).dbVersion, 3);
      } finally {
        await close();
      }
    });
  }
});
