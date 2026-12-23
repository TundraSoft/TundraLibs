/**
 * The SQLite database and the adapters over it. The apps own all of this;
 * the modules know a `ShopDb` and nothing else.
 *
 * @module
 */

import { createContext } from '@tundralibs/ambient';
import type { ModuleJobLock, ModuleUnitOfWork } from '@tundralibs/modulator';
import { Norm } from '@tundralibs/norm';
// The norm barrel does not register SQLite, a native binding; this does.
import '@tundralibs/norm/engines/sqlite';
import { Migrator } from '@tundralibs/norm/migrations';
import { type ShopDb, ShopSchema } from './models/mod.ts';

/** Where the demo keeps its data. */
export const DATA_DIR = new URL('../.data/', import.meta.url).pathname;
const MIGRATIONS = new URL('../migrations', import.meta.url).pathname;

/** Connect to the database under `dir`. It does not touch the tables. */
export async function openDatabase(
  dir: string,
): Promise<{ db: ShopDb; close: () => Promise<void> }> {
  const norm = new Norm({
    name: 'shop',
    // Several processes write to this file; without a wait the second fails.
    database: { dialect: 'sqlite', path: dir, busyTimeoutMs: 5000 },
  });
  await norm.connect();
  return { db: norm.use(ShopSchema), close: () => norm.disconnect() };
}

export const migrator = (db: ShopDb): Migrator =>
  new Migrator(db, { dir: MIGRATIONS });

const unit = createContext<{ open: boolean }>();

/**
 * `db`, but it refuses to be used while a unit of work is open. The unit
 * holds SQLite's one connection, so a module that kept this handle would
 * wait 30 seconds for it and then fail.
 */
const outsideUnits = (db: ShopDb): ShopDb =>
  new Proxy(db, {
    get: (target, key) => {
      if (unit.get()?.open) {
        throw new Error(
          'A unit of work is open: take the database from this.unit() again',
        );
      }
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

/**
 * One transaction for each outermost change. `this.unit()` is its handle, and
 * the plain one when none is open.
 */
export const transactions = (db: ShopDb) => ({
  run: async (work) => {
    const mine = { open: true };
    try {
      return await db.transaction((tx) => unit.run(mine, () => work(tx)));
    } finally {
      mine.open = false;
    }
  },
  outside: outsideUnits(db),
} satisfies ModuleUnitOfWork<ShopDb>);

/** A job lock every process on this database shares. */
export const databaseLock = (db: ShopDb): ModuleJobLock => ({
  acquire: async (name, leaseMs) => {
    const locks = db.repo('JobLocks');
    const owner = crypto.randomUUID();
    const ends = (ms: number) => new Date(Date.now() + ms);
    try {
      await locks.insert({ name, owner, expiresAt: ends(leaseMs) });
    } catch (error) {
      if ((error as { code?: string }).code !== 'DUPLICATE_KEY') throw error;
      const { count } = await locks.update(
        { owner, expiresAt: ends(leaseMs) },
        { '@name': name, '@expiresAt': { $lt: new Date() } },
      );
      if (count === 0) return undefined;
    }
    const mine = { '@name': name, '@owner': owner };
    return {
      renew: async (ms) =>
        (await locks.update({ expiresAt: ends(ms) }, mine)).count === 1,
      release: async () => void await locks.delete(mine),
    };
  },
});
