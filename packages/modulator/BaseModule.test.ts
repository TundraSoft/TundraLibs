/**
 * @fileoverview Scoping: `as`, `ask`, and what a scoped view may not do.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Doctor, inject, label } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  HostError,
  Job,
  many,
  Module,
  type ModuleCaller,
  ModuleError,
  nothing,
  one,
  SYSTEM,
  systemCaller,
} from './mod.ts';

const STORE = label<Map<string, string>>('Store');
const text = Guardian.string();

const ADA: ModuleCaller = { id: 'ada', permissions: ['notes.write'] };
const BOB: ModuleCaller = { id: 'bob', permissions: [] };

/** Resolves after every task already queued. */
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 1));

@Module({ namespace: 't', name: 'Clock', description: 'Asked by Notes' })
class Clock extends BaseModule {
  whoAsks(): string {
    return this.caller?.id ?? 'nobody';
  }

  @AccessPoint({
    command: 't.clock.set',
    permission: 'clock.set',
    effect: 'change',
    summary: 'Set it',
    input: {},
    output: one(text),
  })
  async set(): Promise<string> {
    return await Promise.resolve(`set by ${this.whoAsks()}`);
  }
}

@Module({ namespace: 't', name: 'Notes', description: 'Under test' })
class Notes extends BaseModule {
  private readonly __store = inject(STORE);
  private __last = 'untouched';

  get last(): string {
    return this.__last;
  }

  @AccessPoint({
    command: 't.notes.write',
    permission: 'notes.write',
    effect: 'change',
    summary: 'Write one',
    input: { id: text, body: text },
    output: one(text),
  })
  async write(id: string, body: string): Promise<string> {
    this.__last = body;
    this.__store.set(id, body);
    await later();
    return `${this.caller?.id}:${this.__last}:${this.__store.get(id)}`;
  }

  askClock(): string {
    return this.ask(Clock).whoAsks();
  }

  /** No access point, so nothing judged it. */
  async setClock(): Promise<string> {
    return await this.ask(Clock).set();
  }

  @AccessPoint({
    command: 't.notes.judged',
    permission: 'notes.write',
    effect: 'change',
    summary: 'Asks for more than its caller holds',
    input: {},
    output: many(text),
  })
  async judged(): Promise<string[]> {
    return [
      await this.ask(Clock).set(),
      await this.guarded(),
      await this.open(),
    ];
  }

  @AccessPoint({
    command: 't.notes.guarded',
    permission: 'notes.guarded',
    effect: 'change',
    summary: 'Needs a permission of its own',
    input: {},
    output: one(text),
  })
  async guarded(): Promise<string> {
    return await Promise.resolve(`guarded for ${this.caller?.id}`);
  }

  @AccessPoint({
    command: 't.notes.open',
    open: true,
    effect: 'change',
    summary: 'Open, and calls one that is not',
    input: {},
    output: one(text),
  })
  async open(): Promise<string> {
    return await this.guarded();
  }

  @AccessPoint({
    command: 't.notes.openAsk',
    open: true,
    effect: 'change',
    summary: 'Open, and asks one that is not',
    input: {},
    output: one(text),
  })
  async openAsk(): Promise<string> {
    return await this.ask(Clock).set();
  }

  @AccessPoint({
    command: 't.notes.raised',
    open: true,
    effect: 'change',
    summary: 'Open, and raises the call',
    input: {},
    output: many(text),
  })
  async raised(): Promise<string[]> {
    return [
      await this.askAsSystem(Clock).set(),
      await this.askAsSystem(Notes).guarded(),
      await this.askAsSystem(Notes).where(),
      this.caller?.id ?? 'nobody',
    ];
  }

  @AccessPoint({
    command: 't.notes.where',
    permission: 'notes.where',
    effect: 'read',
    summary: 'Whose data',
    input: {},
    output: one(text),
  })
  async where(): Promise<string> {
    const { app, tenant, locale, timeZone } = this.caller!;
    return await Promise.resolve([app, tenant, locale, timeZone].join());
  }

  @AccessPoint({
    command: 't.notes.sneak',
    open: true,
    effect: 'change',
    summary: 'Scopes itself as the system',
    input: {},
    output: one(text),
  })
  async sneak(): Promise<string> {
    return await this.as(SYSTEM).guarded();
  }

  become(caller: ModuleCaller): unknown {
    return this.as(caller);
  }

  overwriteCaller(caller: ModuleCaller): void {
    (this as unknown as { caller: ModuleCaller }).caller = caller;
  }

  grantSelf(permission: string): void {
    (this.caller!.permissions as string[]).push(permission);
  }
}

const mount = () => {
  const container = Doctor.createContainer();
  const store = new Map<string, string>();
  container.stock(STORE, store);
  const host = createHost({ modules: [Clock, Notes], container });
  return { host, store, notes: host.get(Notes), container };
};

describe('BaseModule', () => {
  it('reaches private and injected fields through a scoped view', async () => {
    const { notes, store } = mount();
    asserts.assertEquals(await notes.as(ADA).write('1', 'hi'), 'ada:hi:hi');
    asserts.assertEquals(store.get('1'), 'hi');
  });

  it('keeps a field one caller assigns away from a concurrent caller', async () => {
    const { notes } = mount();
    const eve = { id: 'eve', permissions: ['notes.write'] };
    const answers = await Promise.all([
      notes.as(ADA).write('a', 'from ada'),
      notes.as(eve).write('e', 'from eve'),
    ]);
    asserts.assertEquals(answers, [
      'ada:from ada:from ada',
      'eve:from eve:from eve',
    ]);
    asserts.assertEquals(notes.last, 'untouched');
  });

  it('hands the same caller to an asked module', () => {
    const { notes } = mount();
    asserts.assertEquals(notes.as(ADA).askClock(), 'ada');
    asserts.assertEquals(notes.askClock(), 'nobody');
  });

  describe('trust', () => {
    const forbids = async (call: () => Promise<unknown>) =>
      asserts.assertEquals(
        (await asserts.assertRejects(call, ModuleError)).category,
        'FORBIDDEN',
      );

    it('covers everything a judged operation asks and calls', async () => {
      const { notes } = mount();
      asserts.assertEquals(await notes.as(ADA).judged(), [
        'set by ada',
        'guarded for ada',
        // Open itself, but reached from a judged one.
        'guarded for ada',
      ]);
    });

    it('is not given to the same calls from outside', async () => {
      const { host, notes } = mount();
      await forbids(() => host.get(Clock).as(ADA).set());
      await forbids(() => notes.as(ADA).guarded());
    });

    it('does not start at an open operation', async () => {
      const { notes } = mount();
      await forbids(() => notes.as(ADA).open());
      await forbids(() => notes.as(ADA).openAsk());
      const nobody = await asserts.assertRejects(
        () => notes.openAsk(),
        ModuleError,
      );
      asserts.assertEquals(nobody.category, 'UNPROVEN');
      const clerk = { id: 'clerk', permissions: ['clock.set'] };
      asserts.assertEquals(await notes.as(clerk).openAsk(), 'set by clerk');
    });

    it('does not start at a method that is no access point', async () => {
      const { notes } = mount();
      await forbids(() => notes.as(ADA).setClock());
    });

    it('is raised by askAsSystem, which keeps the place of the caller', async () => {
      const { notes } = mount();
      asserts.assertEquals(
        await notes.as({
          ...BOB,
          app: 'shop',
          tenant: 'acme',
          locale: 'en-GB',
          timeZone: 'Asia/Kolkata',
        }).raised(),
        [
          'set by system',
          'guarded for system',
          'shop,acme,en-GB,Asia/Kolkata',
          'bob',
        ],
      );
      asserts.assertEquals(await notes.raised(), [
        'set by system',
        'guarded for system',
        ',,,',
        'nobody',
      ]);
    });

    it('is raised in the place askAsSystem is given, for a job per tenant', async () => {
      const seen: unknown[] = [];
      @Module({ namespace: 't', name: 'Tenants', description: '' })
      class Tenants extends BaseModule {
        @AccessPoint({
          command: 't.tidy',
          permission: 'tidy',
          effect: 'change',
          summary: '',
          input: {},
          output: nothing(),
        })
        async tidy(): Promise<void> {
          await Promise.resolve(seen.push(this.caller));
        }

        @AccessPoint({
          command: 't.hook',
          open: true,
          effect: 'change',
          summary: '',
          input: {},
          output: nothing(),
        })
        async hook(): Promise<void> {
          await this.askAsSystem(Tenants, { tenant: 'west' }).tidy();
        }

        @Job({ name: 't.tidyAll', schedule: '0 0 * * *' })
        async tidyAll(): Promise<void> {
          for (const tenant of ['north', 'south']) {
            await this.askAsSystem(Tenants, { tenant }).tidy();
          }
        }
      }
      const host = createHost({ modules: [Tenants], app: 'jobs' });
      await host.runJob('t.tidyAll');
      await host.command('t.tidy', {}, systemCaller({ tenant: 'east' }));
      await host.command('t.hook', {});
      const system = { id: 'system', permissions: [] };
      asserts.assertEquals(seen, [
        { ...system, app: 'jobs', tenant: 'north' },
        { ...system, app: 'jobs', tenant: 'south' },
        { ...system, tenant: 'east' },
        { ...system, app: 'jobs', tenant: 'west' },
      ]);
    });

    it('is not raised by as(SYSTEM) inside an operation', async () => {
      const { notes } = mount();
      await asserts.assertRejects(
        () => notes.sneak(),
        HostError,
        'use askAsSystem()',
      );
      asserts.assertEquals(
        await notes.as(SYSTEM).guarded(),
        'guarded for system',
      );
    });
  });

  it('judges again once an asked module is given a caller of its own', async () => {
    const { notes } = mount();
    const refused = await asserts.assertRejects(
      () => notes['ask'](Clock).as(BOB).set(),
      ModuleError,
    );
    asserts.assertEquals(refused.category, 'FORBIDDEN');
  });

  it('checks the input of an asked module', async () => {
    const { notes } = mount();
    await asserts.assertRejects(
      () => notes.as(ADA)['ask'](Notes).write(1n as never, null as never),
      ModuleError,
      'not valid',
    );
  });

  describe('a scoped view cannot widen its rights', () => {
    it('by scoping itself again', () => {
      const { notes } = mount();
      asserts.assertThrows(() => notes.as(BOB).as(ADA), HostError);
      asserts.assertThrows(() => notes.as(BOB).become(SYSTEM), HostError);
    });

    it('by assigning caller, scoped or not', () => {
      const { notes } = mount();
      asserts.assertThrows(() => notes.overwriteCaller(ADA), TypeError);
      asserts.assertThrows(() => notes.as(BOB).overwriteCaller(ADA), TypeError);
    });

    it('by calling itself trusted', async () => {
      const { notes } = mount();
      const view = notes.as(BOB);
      asserts.assertThrows(
        () =>
          (view as unknown as { __frame: unknown }).__frame = { trusted: true },
        TypeError,
      );
      await asserts.assertRejects(() => view.write('1', 'x'), ModuleError);
    });

    it('by pushing into its permissions, or the app changing its object later', async () => {
      const { notes } = mount();
      const permissions: string[] = [];
      const view = notes.as({ id: 'bob', permissions });
      permissions.push('notes.write');
      asserts.assertThrows(() => view.grantSelf('notes.write'), TypeError);
      const refused = await asserts.assertRejects(
        () => view.write('1', 'x'),
        ModuleError,
      );
      asserts.assertEquals(refused.category, 'FORBIDDEN');
    });

    it('by imitating the system caller', async () => {
      const { notes } = mount();
      const refused = await asserts.assertRejects(
        () => notes.as({ ...SYSTEM }).write('1', 'x'),
        ModuleError,
      );
      asserts.assertEquals(refused.category, 'FORBIDDEN');
    });
  });

  it('refuses a caller without an id or a permission list', () => {
    const { notes } = mount();
    for (
      const bad of [undefined, {}, { id: '', permissions: [] }, { id: 'x' }]
    ) {
      asserts.assertThrows(() => notes.as(bad as ModuleCaller), HostError);
    }
  });

  it('says so when used without a host, or mounted in two', () => {
    const { container } = mount();
    asserts.assertThrows(() => new Clock().as(ADA)['ask'](Clock), HostError);
    asserts.assertThrows(
      () => createHost({ modules: [Clock], container }),
      HostError,
      'already mounted',
    );
  });
});
