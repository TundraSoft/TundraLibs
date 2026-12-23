# Events and jobs

Events let one module react to another without the second knowing it. Jobs are
methods that run on a cron schedule.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)

```ts
// Needs a separate install: deno add @tundralibs/doctor @tundralibs/guardian
import { Doctor, inject, label } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  BaseModule,
  createHost,
  event,
  Job,
  Module,
  type ModuleEventInfo,
  On,
} from '@tundralibs/modulator';

const MAILER = label<{ send(text: string): Promise<void> }>('Mailer');
const Expired = event(
  'demo.Expired',
  Guardian.object({ count: Guardian.number() }),
);

@Module({
  namespace: 'demo',
  name: 'Drafts',
  description: 'Drafts that expire',
  events: [Expired],
})
class Drafts extends BaseModule {
  @Job({ name: 'demo.expireDrafts', schedule: '0 2 * * *' })
  async expire(): Promise<number> {
    await this.emit(Expired, { count: 3 });
    return 3;
  }
}

@Module({ namespace: 'demo', name: 'Mail', description: 'Tells the team' })
class Mail extends BaseModule {
  private readonly __mailer = inject(MAILER);

  @On(Expired)
  async tell(payload: { count: number }, info: ModuleEventInfo) {
    await this.__mailer.send(`${payload.count} expired by ${info.caller?.id}`);
  }
}

const container = Doctor.createContainer();
container.stock(MAILER, { send: (text) => Promise.resolve(console.log(text)) });
const host = createHost({ modules: [Drafts, Mail], container });

await host.runJob('demo.expireDrafts'); // 3
```

## Events

A module emits only the events its `@Module` lists. The compiler checks the
payload; it is not validated at run time.

Listeners run one after another, for the emitting caller and with the
emitter's [trust](Modulator-Callers.md#trust), before `emit` settles. One that
throws does not fail the emitter: the host's `onFailure` is told, or
`console.error` when there is none.

`@On` runs inside the emitter's
[unit of work](Modulator-Host.md#units-of-work), so what it writes is undone
with the rest. What cannot be undone, such as a mail, goes in `@OnKept`:

```ts
// Needs a separate install: deno add @tundralibs/guardian
import { Guardian } from '@tundralibs/guardian';
import { BaseModule, event, Module, OnKept } from '@tundralibs/modulator';

const Paid = event('demo.Paid', Guardian.object({ email: Guardian.string() }));

@Module({ namespace: 'demo', name: 'Receipts', description: 'Receipts' })
class Receipts extends BaseModule {
  @OnKept(Paid)
  async send(payload: { email: string }) {
    await Promise.resolve(console.log(`mail to ${payload.email}`));
  }
}
```

It runs once the unit is kept, outside it, and before the command returns. It
never runs when the unit is undone, and runs at once when none is open.

`host.onEvent(listener)` hears every event of every module, for audit or live
updates, and returns a function that stops it. It runs after both kinds of
listener. In a [unit of work](Modulator-Host.md#units-of-work) it waits until
the unit is kept, and hears nothing when it is undone.

Events stay in the process. A crash between the change and its listener loses
the event.

## Jobs

A job acts as `SYSTEM`, which holds every permission, in the host's `app` when
`createHost({ app })` names one. It has no tenant:
[work for each in turn](Modulator-Callers.md#the-system). `host.runJob(name)` runs
one now and returns what it returned. `host.jobs()` lists them.

No job runs on its schedule until a process calls `await host.startJobs()`.
Schedules are five-field cron, in the process's own time zone. A job still
running when its next time comes is skipped that time.

### Several processes

By default every process that calls `startJobs()` runs every job. Give them
one lock to run each job once:

```ts
import type { ModuleHost, ModuleJobLock } from '@tundralibs/modulator';

/** What a shared store must offer. Each is one atomic step. */
type Store = {
  /** Set when absent, as Redis does with `SET key value NX PX ms`. */
  setIfAbsent(key: string, value: string, ms: number): Promise<boolean>;
  /** Extend when the value is still this one. */
  extendIf(key: string, value: string, ms: number): Promise<boolean>;
  /** Delete when the value is still this one. */
  deleteIf(key: string, value: string): Promise<void>;
};

const sharedLock = (store: Store): ModuleJobLock => ({
  acquire: async (name, leaseMs) => {
    const mine = crypto.randomUUID();
    if (!await store.setIfAbsent(name, mine, leaseMs)) return undefined;
    return {
      renew: (ms) => store.extendIf(name, mine, ms),
      release: () => store.deleteIf(name, mine),
    };
  },
});

export const startJobs = (host: ModuleHost, store: Store) =>
  host.startJobs({ lock: sharedLock(store), leaseMs: 60_000 });
```

- The lock is renewed every third of `leaseMs` while the job runs. When a
  process dies, its lock is free after `leaseMs`.
- After a quick job the lock is kept until 50 seconds after the job began, so
  that a process with a slightly slow clock does not run it again.
- A lost lock goes to `onFailure` with source `lock`. The job is not
  interrupted, so another process may start it as well: a job must survive
  running twice.
- `runJob` takes no lock.

`memoryLock()` does the same for several hosts in one process.

### Cloudflare Workers

No timer outlives a request there, so `startJobs()` rejects with
`UnsupportedRuntimeError`. Call `runJob` from a cron trigger:

```ts
import { createHost } from '@tundralibs/modulator';

const host = createHost({ modules: [] });

export default {
  scheduled: async (event: { cron: string }) => {
    for (const { name, schedule } of host.jobs()) {
      if (schedule === event.cron) await host.runJob(name);
    }
  },
};
```

---

[← Back to Modulator](../README.md)
