/**
 * @fileoverview Scheduled jobs: one runner per job, renewal, a lost lock,
 * stopping, and a runtime without timers. A test fires the schedule itself.
 * @module
 */

import * as asserts from '@std/asserts';
import { UnsupportedRuntimeError } from '@tundralibs/compat';
import { describe, it } from '@tundralibs/compat/test';
import type { Cronus } from '@tundralibs/cronus';
import {
  BaseModule,
  createHost,
  HostError,
  Job,
  memoryLock,
  Module,
  type ModuleFailure,
  type ModuleHost,
  type ModuleJobLock,
} from './mod.ts';

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What the ticker does when the job's minute comes. */
const fire = (host: ModuleHost): Promise<boolean> =>
  (host as unknown as { __cron: Cronus }).__cron.trigger('t.slow');

const mount = (work: () => unknown) => {
  @Module({ namespace: 't', name: 'Slow', description: '' })
  class Slow extends BaseModule {
    @Job({ name: 't.slow', schedule: '0 0 1 1 *' })
    async run(): Promise<void> {
      await work();
    }
  }
  const failures: ModuleFailure[] = [];
  const host = createHost({
    modules: [Slow],
    onFailure: (failure) => failures.push(failure),
  });
  return { host, failures };
};

/** A lock that logs, and answers a renewal with `renewed`. */
const loggedLock = (renewed: () => Promise<boolean>) => {
  const log: string[] = [];
  const lock: ModuleJobLock = {
    acquire: (name, ms) => {
      log.push(`acquire ${name} ${ms}`);
      return Promise.resolve({
        renew: (ms) => {
          log.push(`renew ${ms}`);
          return renewed();
        },
        release: () => {
          log.push('release');
          return Promise.resolve();
        },
      });
    },
  };
  return { lock, log };
};

describe('memoryLock', () => {
  it('is held until released or expired, and not renewed after that', async () => {
    const lock = memoryLock();
    const first = (await lock.acquire('a', 1000))!;
    asserts.assertEquals(await lock.acquire('a', 1000), undefined);
    asserts.assertExists(await lock.acquire('b', 1000));
    await first.release();
    const second = (await lock.acquire('a', 5))!;
    asserts.assertEquals(await first.renew(1000), false);
    await wait(15);
    asserts.assertEquals(await second.renew(1000), false);
    const third = await lock.acquire('a', 1000);
    asserts.assertExists(third);
    // A holder that lost it cannot free it for a fourth.
    await second.release();
    asserts.assertEquals(await lock.acquire('a', 1000), undefined);
  });
});

describe('startJobs', () => {
  it('runs a job in one of the hosts that share a lock, fast as it may be', async () => {
    let runs = 0;
    const lock = memoryLock();
    const hosts = [mount(() => runs++).host, mount(() => runs++).host];
    for (const host of hosts) await host.startJobs({ lock });
    for (const host of hosts) await fire(host);
    asserts.assertEquals(runs, 1);
    for (const host of hosts) await host.stop();
  });

  it('runs it in both without one', async () => {
    let runs = 0;
    const hosts = [mount(() => runs++).host, mount(() => runs++).host];
    for (const host of hosts) await host.startJobs();
    for (const host of hosts) await fire(host);
    asserts.assertEquals(runs, 2);
    for (const host of hosts) await host.stop();
  });

  it('renews the lock while the job runs', async () => {
    const { lock, log } = loggedLock(() => Promise.resolve(true));
    const { host, failures } = mount(() => wait(100));
    await host.startJobs({ lock, leaseMs: 30 });
    await fire(host);
    await host.stop();
    asserts.assertEquals(log[0], 'acquire t.slow 30');
    asserts.assert(log.filter((line) => line === 'renew 30').length >= 2);
    asserts.assertEquals(failures, []);
  });

  it('reports a lost lock once, lets the job finish, and frees nothing', async () => {
    let finished = false;
    const { lock, log } = loggedLock(() => Promise.resolve(false));
    const { host, failures } = mount(async () => {
      await wait(100);
      finished = true;
    });
    await host.startJobs({ lock, leaseMs: 30 });
    await fire(host);
    await host.stop();
    asserts.assert(finished);
    asserts.assertEquals(log, ['acquire t.slow 30', 'renew 30']);
    asserts.assertEquals(failures.map(({ source }) => source), ['lock']);
  });

  it('reports a lock that throws and skips the job', async () => {
    let runs = 0;
    const { host, failures } = mount(() => runs++);
    await host.startJobs({
      lock: { acquire: () => Promise.reject(new Error('no store')) },
    });
    await fire(host);
    await host.stop();
    asserts.assertEquals(runs, 0);
    asserts.assertEquals(
      failures.map(({ source, name, module }) => [source, name, module]),
      [['lock', 't.slow', 't.Slow']],
    );
  });

  it('reports a job that throws', async () => {
    const { host, failures } = mount(() => {
      throw new Error('broken');
    });
    await host.startJobs();
    await fire(host);
    await host.stop();
    asserts.assertEquals(failures.map(({ source }) => source), ['job']);
  });

  it('stop waits for a scheduled job, and one waiting for its lock does not start', async () => {
    let runs = 0;
    let grant = () => {};
    const { lock, log } = loggedLock(() => Promise.resolve(true));
    const { host } = mount(() => runs++);
    await host.startJobs({
      lock: {
        acquire: async (name, ms) => {
          await new Promise<void>((resolve) => grant = resolve);
          return await lock.acquire(name, ms);
        },
      },
    });
    const fired = fire(host);
    const stopped = host.stop();
    grant();
    await Promise.all([fired, stopped]);
    asserts.assertEquals(runs, 0);
    asserts.assertEquals(log.at(-1), 'release');
  });

  it('refuses a lease that cannot work', async () => {
    const { host } = mount(() => {});
    for (const leaseMs of [0, -1, NaN, Infinity]) {
      await asserts.assertRejects(
        () => host.startJobs({ leaseMs }),
        HostError,
        'lease',
      );
    }
  });

  it('is refused on Workers, where runJob still works', async () => {
    let runs = 0;
    const { host } = mount(() => runs++);
    Object.defineProperty(host, '__runtime', { value: 'WORKERS' });
    const error = await asserts.assertRejects(
      () => host.startJobs(),
      UnsupportedRuntimeError,
      'runJob()',
    );
    asserts.assertEquals(error.detectedRuntime, 'WORKERS');
    await host.runJob('t.slow');
    asserts.assertEquals(runs, 1);
  });
});
