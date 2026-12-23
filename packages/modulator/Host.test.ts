/**
 * @fileoverview The host: mounting, commands, events, jobs, spec, start and stop.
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
  event,
  file,
  HostError,
  Job,
  many,
  Module,
  type ModuleCaller,
  type ModuleClass,
  type ModuleEmittedEvent,
  ModuleError,
  type ModuleEventInfo,
  type ModuleFailure,
  type ModuleFile,
  nothing,
  On,
  one,
  SYSTEM,
} from './mod.ts';

const LOG = label<string[]>('Log');
const Sku = Guardian.string().pattern(/^[A-Z]+$/);
const Added = event('shop.Added', Guardian.object({ sku: Sku }));
const Hidden = event('shop.Hidden', Guardian.object({ sku: Sku }));

const ADA: ModuleCaller = {
  id: 'ada',
  app: 'console',
  permissions: ['shop.add'],
};

@Module({
  namespace: 'shop',
  name: 'Stock',
  description: 'What is for sale',
  events: [Added],
})
class Stock extends BaseModule {
  private readonly __log = inject(LOG);

  protected override _start(): void {
    this.__log.push('start Stock');
  }

  protected override _stop(): void {
    this.__log.push('stop Stock');
  }

  @AccessPoint({
    command: 'shop.stock.add',
    permission: 'shop.add',
    effect: 'change',
    summary: 'Add a product',
    input: { sku: Sku, note: Guardian.string().optional() },
    output: one(Sku),
  })
  async addProduct(sku: string, note?: string): Promise<string> {
    await this.emit(Added, { sku });
    this.__log.push(`added ${sku} ${note}`);
    return sku;
  }

  @AccessPoint({
    command: 'shop.stock.list',
    open: true,
    effect: 'read',
    summary: 'Everything',
    input: {},
    output: many(Sku),
  })
  async list(): Promise<string[]> {
    return await Promise.resolve(['MUG']);
  }

  @AccessPoint({
    command: 'shop.stock.export',
    open: true,
    effect: 'read',
    summary: 'Everything, as a file',
    input: {},
    output: file(),
  })
  async export(): Promise<ModuleFile> {
    return await Promise.resolve({
      kind: 'file',
      name: 'a.txt',
      type: 'text/plain',
      body: 'MUG',
    });
  }

  /** Not an access point. */
  count(): number {
    return 1;
  }

  async emitUndeclared(): Promise<void> {
    await this.emit(Hidden, { sku: 'X' });
  }

  @Job({ name: 'shop.tidy', schedule: '0 2 * * *' })
  async tidy(): Promise<{ by?: string }> {
    return await Promise.resolve({ by: this.caller?.id });
  }
}

@Module({ namespace: 'shop', name: 'Trail', description: 'Listens' })
class Trail extends BaseModule {
  private readonly __log = inject(LOG);

  protected override _start(): void {
    this.__log.push('start Trail');
  }

  protected override _stop(): void {
    this.__log.push('stop Trail');
  }

  @On(Added)
  async record(payload: { sku: string }, info: ModuleEventInfo) {
    await Promise.resolve();
    this.__log.push(
      `${info.name} ${payload.sku} by ${info.caller?.id}/${this.caller?.app}`,
    );
  }
}

@Module({ namespace: 'shop', name: 'Broken', description: 'Always throws' })
class Broken extends BaseModule {
  protected override _start(): void {
    throw new Error('no start');
  }

  @On(Added)
  fail(): void {
    throw new Error('no listener');
  }
}

const mount = (
  modules: readonly ModuleClass[],
  onFailure?: (failure: ModuleFailure) => void,
) => {
  const container = Doctor.createContainer();
  const log: string[] = [];
  container.stock(LOG, log);
  const host = createHost({ modules, container, onFailure });
  return { host, log, container };
};

const refusal = async (call: () => Promise<unknown>): Promise<ModuleError> =>
  await asserts.assertRejects(call, ModuleError);

describe('ModuleHost', () => {
  it('gives the container the mounted instance', () => {
    const { host, container } = mount([Stock]);
    asserts.assertStrictEquals(container.dispense(Stock), host.get(Stock));
  });

  it('refuses a module it does not hold', () => {
    const { host } = mount([Stock]);
    asserts.assertThrows(() => host.get(Trail), HostError, 'not mounted');
  });

  it('refuses names declared twice, a class without @Module, a bad schedule', () => {
    @Module({ namespace: 'shop', name: 'Again', description: '' })
    class Again extends BaseModule {
      @AccessPoint({
        command: 'shop.stock.list',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: many(Sku),
      })
      async list(): Promise<string[]> {
        return await Promise.resolve([]);
      }
    }
    @Module({ namespace: 'shop', name: 'Never', description: '' })
    class Never extends BaseModule {
      @Job({ name: 'shop.never', schedule: 'at noon' })
      run(): void {}
    }
    class Bare extends Stock {}
    const attempts: [ModuleClass[], string][] = [
      [[Stock, Stock], "module 'shop.Stock' is declared twice"],
      [[Stock, Again], "command 'shop.stock.list' is declared twice"],
      [[Bare], 'has no @Module'],
      [[Never], 'not a cron schedule'],
    ];
    for (const [modules, message] of attempts) {
      asserts.assertThrows(() => mount(modules), HostError, message);
    }
  });

  describe('command', () => {
    it('maps a named input onto the parameters, in the declared order', async () => {
      const { host, log } = mount([Stock]);
      const answer = await host.command(
        'shop.stock.add',
        { note: 'new', sku: 'MUG' },
        ADA,
      );
      asserts.assertEquals(answer, 'MUG');
      asserts.assertEquals(log, ['added MUG new']);
    });

    it('needs no caller for a point without a permission', async () => {
      const { host } = mount([Stock]);
      asserts.assertEquals(await host.command('shop.stock.list'), ['MUG']);
    });

    it('refuses an unknown command, an unknown input and a missing right', async () => {
      const { host } = mount([Stock]);
      const unknown = await refusal(() => host.command('Stock.count'));
      asserts.assertEquals(unknown.code, 'COMMAND_UNKNOWN');
      const extra = await refusal(() =>
        host.command('shop.stock.add', { sku: 'MUG', admin: true }, ADA)
      );
      asserts.assertEquals(extra.fields, { admin: 'Not taken' });
      const unscoped = await refusal(() =>
        host.command('shop.stock.add', { sku: 'MUG' })
      );
      asserts.assertEquals(unscoped.category, 'UNPROVEN');
    });
  });

  describe('allows', () => {
    it('answers for a caller without running the command', () => {
      const { host, log } = mount([Stock]);
      asserts.assertEquals(host.allows('shop.stock.add', ADA), true);
      asserts.assertEquals(host.allows('shop.stock.add', SYSTEM), true);
      asserts.assertEquals(
        host.allows('shop.stock.add', { id: 'bob', permissions: [] }),
        false,
      );
      asserts.assertEquals(host.allows('shop.stock.add'), false);
      asserts.assertEquals(host.allows('shop.stock.list'), true);
      asserts.assertEquals(log, []);
    });

    it('refuses a command that does not exist', () => {
      const { host } = mount([Stock]);
      const error = asserts.assertThrows(
        () => host.allows('shop.stock.ad', ADA),
        ModuleError,
      );
      asserts.assertEquals(error.code, 'COMMAND_UNKNOWN');
    });
  });

  it('refuses to start without a module another one asks', () => {
    @Module({ namespace: 'shop', name: 'Till', description: '', asks: [Stock] })
    class Till extends BaseModule {}
    asserts.assertThrows(
      () => mount([Till]),
      HostError,
      'shop.Till asks Stock, which is not mounted',
    );
    const { host } = mount([Till, Stock]);
    asserts.assertEquals(host.spec().modules[0]!.asks, ['shop.Stock']);
  });

  describe('events', () => {
    it('are all heard by onEvent, after the listeners, until it is stopped', async () => {
      const { host, log } = mount([Stock, Trail]);
      const heard: ModuleEmittedEvent[] = [];
      const stop = host.onEvent((event) => {
        asserts.assertEquals(log.length, 1);
        heard.push(event);
      });
      await host.get(Stock).as(ADA).addProduct('MUG');
      stop();
      await host.get(Stock).as(ADA).addProduct('CUP');
      asserts.assertEquals(
        heard.map((e) => [e.name, e.module, e.payload, e.caller?.id]),
        [['shop.Added', 'shop.Stock', { sku: 'MUG' }, 'ada']],
      );
    });

    it('report an onEvent function that throws, and run the rest', async () => {
      const failures: ModuleFailure[] = [];
      const { host } = mount([Stock], (failure) => failures.push(failure));
      let heard = 0;
      host.onEvent(() => Promise.reject(new Error('no audit')));
      host.onEvent(() => heard++);
      asserts.assertEquals(
        await host.get(Stock).as(ADA).addProduct('MUG'),
        'MUG',
      );
      asserts.assertEquals(
        failures.map(({ source, name, module }) => [source, name, module]),
        [['listener', 'shop.Added', 'shop.Stock']],
      );
      asserts.assertEquals(heard, 1);
    });

    it('carry the trust of the emitter, no more', async () => {
      const Asked = event('trust.Asked', Sku);
      const answers: string[] = [];
      @Module({ namespace: 'trust', name: 'Vault', description: '' })
      class Vault extends BaseModule {
        @AccessPoint({
          command: 'trust.vault.open',
          permission: 'vault',
          effect: 'read',
          summary: '',
          input: {},
          output: one(Sku),
        })
        async unlock(): Promise<string> {
          return await Promise.resolve('GOLD');
        }

        @On(Asked)
        async answer(_payload: string, info: ModuleEventInfo): Promise<void> {
          answers.push(
            `${await this.unlock()} ${info.caller?.id} ${info.raisedFrom?.id}`,
          );
        }
      }
      @Module({
        namespace: 'trust',
        name: 'Door',
        description: '',
        events: [Asked],
      })
      class Door extends BaseModule {
        @AccessPoint({
          command: 'trust.door.open',
          open: true,
          effect: 'read',
          summary: '',
          input: {},
          output: nothing(),
        })
        async knock(): Promise<void> {
          await this.emit(Asked, 'X');
        }

        @AccessPoint({
          command: 'trust.door.judged',
          permission: 'shop.add',
          effect: 'read',
          summary: '',
          input: {},
          output: nothing(),
        })
        async judged(): Promise<void> {
          await this.emit(Asked, 'X');
        }

        @AccessPoint({
          command: 'trust.door.raised',
          open: true,
          effect: 'read',
          summary: '',
          input: {},
          output: nothing(),
        })
        async raised(): Promise<void> {
          await this.askAsSystem(Door).knock();
        }
      }
      const failures: ModuleFailure[] = [];
      const { host } = mount(
        [Vault, Door],
        (failure) => failures.push(failure),
      );
      await host.command('trust.door.open', {}, ADA);
      asserts.assertEquals(answers, []);
      asserts.assertEquals(
        (failures[0]!.error as ModuleError).category,
        'FORBIDDEN',
      );
      await host.command('trust.door.judged', {}, ADA);
      await host.command('trust.door.raised', {}, ADA);
      asserts.assertEquals(answers, ['GOLD ada undefined', 'GOLD system ada']);
    });

    it('run listeners as the emitting caller before emit settles', async () => {
      const { host, log } = mount([Stock, Trail]);
      await host.get(Stock).as(ADA).addProduct('MUG');
      asserts.assertEquals(log, [
        'shop.Added MUG by ada/console',
        'added MUG undefined',
      ]);
    });

    it('report a listener that throws, and run the rest', async () => {
      const failures: ModuleFailure[] = [];
      const { host, log } = mount(
        [Stock, Broken, Trail],
        (failure) => failures.push(failure),
      );
      asserts.assertEquals(
        await host.get(Stock).as(ADA).addProduct('MUG'),
        'MUG',
      );
      asserts.assertEquals(
        failures.map(({ source, name, module }) => [source, name, module]),
        [['listener', 'shop.Added', 'shop.Broken']],
      );
      asserts.assertEquals(log.length, 2);
    });

    it('cannot be emitted when @Module does not list them', async () => {
      const { host } = mount([Stock]);
      await asserts.assertRejects(
        () => host.get(Stock).emitUndeclared(),
        HostError,
        'does not list',
      );
    });
  });

  describe('jobs', () => {
    it('are listed, and run as the system caller', async () => {
      const { host } = mount([Stock]);
      asserts.assertEquals(host.jobs(), [
        { name: 'shop.tidy', schedule: '0 2 * * *', module: 'shop.Stock' },
      ]);
      asserts.assertEquals(await host.runJob('shop.tidy'), { by: 'system' });
      const unknown = await refusal(() => host.runJob('tidy'));
      asserts.assertEquals(unknown.code, 'JOB_UNKNOWN');
    });

    it('start arms nothing; stop ends the schedule and waits for a running job', async () => {
      let finish = () => {};
      const events: string[] = [];
      @Module({ namespace: 't', name: 'Slow', description: '' })
      class Slow extends BaseModule {
        protected override _stop(): void {
          events.push('stopped');
        }
        @Job({ name: 't.slow', schedule: '* * * * *' })
        async run(): Promise<void> {
          await new Promise<void>((resolve) => finish = resolve);
          events.push('job done');
        }
      }
      const host = createHost({ modules: [Slow] });
      const cron = () => (host as unknown as { __cron?: unknown }).__cron;
      await host.start();
      asserts.assertEquals(cron(), undefined);
      await host.startJobs();
      asserts.assertExists(cron());
      const running = host.runJob('t.slow');
      const stopping = host.stop();
      finish();
      await Promise.all([running, stopping]);
      asserts.assertEquals(cron(), undefined);
      asserts.assertEquals(events, ['job done', 'stopped']);
    });
  });

  it('starts in order and stops in reverse', async () => {
    const { host, log } = mount([Stock, Trail]);
    await host.start();
    await host.stop();
    asserts.assertEquals(log, [
      'start Stock',
      'start Trail',
      'stop Trail',
      'stop Stock',
    ]);
  });

  it('stops what it started when a later module cannot start', async () => {
    const { host, log } = mount([Stock, Broken, Trail]);
    await asserts.assertRejects(() => host.start(), Error, 'no start');
    asserts.assertEquals(log, ['start Stock', 'stop Stock']);
  });

  it('describes itself as plain JSON, without the ordinary methods', () => {
    const { host } = mount([Stock]);
    const spec = host.spec();
    asserts.assertEquals(JSON.parse(JSON.stringify(spec)), spec);
    asserts.assertEquals(spec.version, 1);
    const [stock] = spec.modules;
    asserts.assertEquals(stock!.module, 'shop.Stock');
    asserts.assertEquals(stock!.points.map((p) => [p.command, p.output.kind]), [
      ['shop.stock.add', 'one'],
      ['shop.stock.list', 'many'],
      ['shop.stock.export', 'file'],
    ]);
    asserts.assertEquals(stock!.points[0], {
      command: 'shop.stock.add',
      permission: 'shop.add',
      effect: 'change',
      summary: 'Add a product',
      input: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: '^[A-Z]+$' },
          note: { type: 'string' },
        },
        required: ['sku'],
        additionalProperties: false,
      },
      output: {
        kind: 'one',
        schema: { type: 'string', pattern: '^[A-Z]+$' },
      },
    });
    asserts.assertEquals(stock!.events.map((e) => e.name), ['shop.Added']);
    asserts.assertEquals(stock!.jobs.map((j) => j.name), ['shop.tidy']);
  });
});
