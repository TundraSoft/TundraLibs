/**
 * @fileoverview The job lock: the in-process one, and running a job under
 * any.
 *
 * @module
 */

import type { ModuleJobLock } from './types/mod.ts';

/**
 * How long after a job began its lock is kept, however fast the job was. A
 * process whose clock runs behind by less than this finds it taken; one that
 * runs ahead by up to ten seconds finds it free in its next minute.
 */
const HOLD_MS = 50_000;

/**
 * A job lock held in memory. Give one to several hosts in a process to run
 * each job once among them. Other processes do not see it.
 */
export function memoryLock(): ModuleJobLock {
  const held = new Map<string, { until: number }>();
  return {
    acquire: (name, leaseMs) => {
      if ((held.get(name)?.until ?? 0) > Date.now()) {
        return Promise.resolve(undefined);
      }
      const mine = { until: Date.now() + leaseMs };
      held.set(name, mine);
      const mineStill = () =>
        held.get(name) === mine && mine.until > Date.now();
      return Promise.resolve({
        renew: (ms) => {
          const kept = mineStill();
          if (kept) mine.until = Date.now() + ms;
          return Promise.resolve(kept);
        },
        release: () => {
          if (mineStill()) held.delete(name);
          return Promise.resolve();
        },
      });
    },
  };
}

/** How one scheduled run takes its lock. */
type Locking = {
  lock: ModuleJobLock;
  name: string;
  leaseMs: number;
  /** Told what goes wrong with the lock. The job is not interrupted by it. */
  report: (error: unknown) => void;
  /** Whether the schedule ended while the lock was being taken. */
  stopped: () => boolean;
};

/** Run `work` if the lock called `name` is free, renewing it meanwhile. */
export async function underLock(
  { lock, name, leaseMs, report, stopped }: Locking,
  work: () => Promise<void>,
): Promise<void> {
  const began = Date.now();
  const attempt = async <T>(call: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await call();
    } catch (error) {
      report(error);
    }
  };
  const lease = await attempt(() => lock.acquire(name, leaseMs));
  if (lease === undefined) return;
  if (stopped()) return void await attempt(() => lease.release());
  let lost = false;
  let renewing = false;
  const timer = setInterval(async () => {
    if (renewing) return;
    renewing = true;
    if (await attempt(() => lease.renew(leaseMs)) === false) {
      lost = true;
      clearInterval(timer);
      report(new Error(`The lock of '${name}' was lost while it ran`));
    }
    renewing = false;
  }, leaseMs / 3);
  try {
    await work();
  } finally {
    clearInterval(timer);
    const hold = began + HOLD_MS - Date.now();
    if (!lost) {
      await attempt<unknown>(() =>
        hold > 0 ? lease.renew(hold) : lease.release()
      );
    }
  }
}
