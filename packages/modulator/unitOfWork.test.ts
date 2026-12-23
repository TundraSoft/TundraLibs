/**
 * @fileoverview One unit of work across modules: kept, undone, joined.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { inject, label } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  event,
  Job,
  Module,
  ModuleError,
  type ModuleUnitOfWork,
  nothing,
  On,
  one,
  OnKept,
  systemCaller,
} from './mod.ts';
import { fakeUnitOfWork, testHost } from './testing/mod.ts';

const STORE = label<Set<string>>('Store');
const text = Guardian.string();
const Sold = event('t.Sold', text);

@Module({ namespace: 't', name: 'Stock', description: '' })
class Stock extends BaseModule {
  private readonly __store = inject(STORE);

  @AccessPoint({
    command: 't.stock.take',
    open: true,
    effect: 'change',
    summary: '',
    input: { sku: text },
    output: one(text.optional()),
  })
  async take(sku: string): Promise<string | undefined> {
    this.__store.add(`took ${sku}`);
    if (sku === 'none') {
      throw new ModuleError('CONFLICT', 'OUT_OF_STOCK', 'None left');
    }
    return await Promise.resolve(this.unit<string>());
  }

  @On(Sold)
  note(sku: string): void {
    this.__store.add(`noted ${sku} in ${this.unit<string>()}`);
  }

  @Job({ name: 't.restock', schedule: '0 0 * * *' })
  async restock(): Promise<void> {
    await this.take('a');
    await this.take('b');
  }
}

@Module({
  namespace: 't',
  name: 'Orders',
  description: '',
  asks: [Stock],
  events: [Sold],
})
class Orders extends BaseModule {
  private readonly __store = inject(STORE);

  @AccessPoint({
    command: 't.orders.place',
    open: true,
    effect: 'change',
    summary: '',
    input: { skus: Guardian.array(text), forgive: Guardian.boolean() },
    output: nothing(),
  })
  async place(skus: string[], forgive: boolean): Promise<void> {
    this.__store.add('order');
    for (const sku of skus) {
      await this.emit(Sold, sku);
      try {
        await this.ask(Stock).take(sku);
      } catch (error) {
        if (!forgive) throw error;
      }
    }
  }

  @AccessPoint({
    command: 't.orders.look',
    open: true,
    effect: 'read',
    summary: '',
    input: {},
    output: nothing(),
  })
  async look(): Promise<void> {
    asserts.assertEquals(this.unit(), undefined);
    await Promise.resolve();
  }
}

const mount = (
  unitOfWork?: ModuleUnitOfWork,
  store: Set<string> = new Set(),
) => ({
  store,
  ...testHost({
    modules: [Stock, Orders],
    ports: (container) => container.stock(STORE, store),
    unitOfWork,
  }),
});

const undoable = () => {
  const store = new Set<string>();
  const unit = fakeUnitOfWork(() => {
    const before = [...store];
    return () => {
      store.clear();
      for (const entry of before) store.add(entry);
    };
  });
  return { ...mount(unit, store), log: unit.log };
};

describe('unit of work', () => {
  it('is one for a change and everything it asks', async () => {
    const { command, store, log } = undoable();
    await command('t.orders.place', { skus: ['a', 'b'], forgive: false });
    asserts.assertEquals(log, ['kept']);
    asserts.assertEquals(store.size, 5);
  });

  it('undoes every module when an inner one refuses, and passes the refusal on', async () => {
    const { command, store, log, events } = undoable();
    const refused = await asserts.assertRejects(
      () => command('t.orders.place', { skus: ['a', 'none'], forgive: false }),
      ModuleError,
    );
    asserts.assertEquals(refused.code, 'OUT_OF_STOCK');
    asserts.assertEquals(log, ['undone']);
    asserts.assertEquals([...store], []);
    asserts.assertEquals(events, []);
  });

  it('is kept when the outer command forgives the inner refusal', async () => {
    const { command, log } = undoable();
    await command('t.orders.place', { skus: ['none', 'b'], forgive: true });
    asserts.assertEquals(log, ['kept']);
  });

  it('is not opened for a read, nor for a refused input', async () => {
    const { command, log } = undoable();
    await command('t.orders.look');
    await asserts.assertRejects(() => command('t.stock.take', { sku: {} }));
    asserts.assertEquals(log, []);
  });

  it('is one per command for a job', async () => {
    const { host, log } = undoable();
    await host.runJob('t.restock');
    asserts.assertEquals(log, ['kept', 'kept']);
  });

  it('gives modules and listeners its context', async () => {
    const { command, store } = mount({ run: (work) => work('tx1') });
    asserts.assertEquals(await command('t.stock.take', { sku: 'a' }), 'tx1');
    await command('t.orders.place', { skus: ['b'], forgive: false });
    asserts.assert(store.has('noted b in tx1'));
  });

  it('tells onEvent once it is kept, and only about the attempt that was', async () => {
    const order: string[] = [];
    const { host, events } = mount({
      run: async (work) => {
        await work('first');
        const result = await work('second');
        order.push('kept');
        return result;
      },
    });
    host.onEvent(({ payload }) => order.push(`heard ${payload}`));
    await host.command('t.orders.place', { skus: ['a'], forgive: false });
    asserts.assertEquals(order, ['kept', 'heard a']);
    asserts.assertEquals(events.length, 1);
  });

  it('is none when the host has no port', async () => {
    const { command } = mount();
    asserts.assertEquals(
      await command('t.stock.take', { sku: 'a' }),
      undefined,
    );
  });

  it('gives the outside handle when none is open, and after one ended', async () => {
    const seen: unknown[] = [];
    let late = () => {};
    @Module({ namespace: 't', name: 'Handles', description: '' })
    class Handles extends BaseModule {
      @AccessPoint({
        command: 't.write',
        open: true,
        effect: 'change',
        summary: '',
        input: {},
        output: nothing(),
      })
      async write(): Promise<void> {
        seen.push(this.unit());
        late = () => void seen.push(this.unit());
        await this.read();
      }

      @AccessPoint({
        command: 't.read',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: nothing(),
      })
      async read(): Promise<void> {
        await Promise.resolve(seen.push(this.unit()));
      }
    }
    const { command } = testHost({
      modules: [Handles],
      unitOfWork: { run: (work) => work('tx'), outside: 'db' },
    });
    await command('t.read');
    await command('t.write');
    late();
    asserts.assertEquals(seen, ['db', 'tx', 'tx', 'db']);
  });
});

describe('@OnKept', () => {
  const order: string[] = [];

  @Module({ namespace: 't', name: 'Mail', description: '', asks: [Stock] })
  class Mail extends BaseModule {
    @On(Sold)
    inside(sku: string): void {
      order.push(`on ${sku} ${this.unit<string>()}`);
    }

    @OnKept(Sold)
    async send(sku: string): Promise<void> {
      const inner = await this.ask(Stock).take(`mailed ${sku}`);
      order.push(
        `kept ${sku} ${this.unit<string>()} ${inner} ${this.caller?.tenant}`,
      );
      if (sku === 'bad') throw new Error('no mail');
    }
  }

  const mountMail = (unitOfWork?: ModuleUnitOfWork) => {
    order.length = 0;
    const store = new Set<string>();
    const mounted = testHost({
      modules: [Stock, Orders, Mail],
      ports: (container) => container.stock(STORE, store),
      caller: systemCaller({ tenant: 'north' }),
      unitOfWork,
    });
    mounted.host.onEvent(({ payload }) => order.push(`heard ${payload}`));
    return mounted;
  };

  let units = 0;
  const numbered: ModuleUnitOfWork = {
    run: async (work) => {
      const name = `tx${++units}`;
      const result = await work(name);
      order.push(`${name} kept`);
      return result;
    },
  };

  it('runs after the unit, outside it, and before onEvent', async () => {
    units = 0;
    const { command } = mountMail(numbered);
    await command('t.orders.place', { skus: ['a'], forgive: false });
    asserts.assertEquals(order, [
      'on a tx1',
      'tx1 kept',
      'tx2 kept',
      'kept a undefined tx2 north',
      'heard a',
    ]);
  });

  it('never runs when the unit is undone', async () => {
    const { command } = mountMail(numbered);
    await asserts.assertRejects(() =>
      command('t.orders.place', { skus: ['a', 'none'], forgive: false })
    );
    asserts.assert(!order.some((line) => line.startsWith('kept')));
  });

  it('runs at once without a unit, and reports what it throws', async () => {
    const { command, failures } = mountMail();
    await command('t.orders.place', { skus: ['bad'], forgive: false });
    asserts.assertEquals(order, [
      'on bad undefined',
      'kept bad undefined undefined north',
      'heard bad',
    ]);
    asserts.assertEquals(failures.map(({ source }) => source), ['listener']);
  });
});
