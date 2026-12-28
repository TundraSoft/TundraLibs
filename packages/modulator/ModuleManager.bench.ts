/**
 * @fileoverview What `ModuleManager` adds to work that does almost nothing:
 * calls between and into modules, emits by listener shape, and start-up with
 * 200 module classes. Methods and listeners only add numbers, so each row is
 * the package's own overhead.
 *
 * A call site shared by many benches in one process gets slower to run, so
 * compare rows run one at a time, with `BENCH_FILTER`.
 *
 * Each start-up row builds a new manager, so subtract the `from` row to get the
 * cost of the first use.
 *
 * @module
 */

import { bench } from '@tundralibs/compat/bench';
import {
  BaseModule,
  type ModuleClass,
  type ModuleEvent,
  ModuleManager,
} from './mod.ts';

type Payload = { readonly n: number };
type Tick = ModuleEvent<string, Payload>;
const PAYLOAD: Payload = Object.freeze({ n: 1 });

/** Written by every listener, so their work cannot be removed. */
let heard = 0;

class A extends BaseModule<{ tick: Payload }> {
  public static readonly module = 'ns:A';
  public static readonly events = { tick: '' };

  public method(x: number): number {
    return x + 1;
  }

  public fire(): void {
    this._emit('tick', PAYLOAD);
  }

  public emit(): Promise<void> {
    return this._emit('tick', PAYLOAD);
  }

  public emitSync(): Promise<this> {
    return this._emitSync('tick', PAYLOAD);
  }
}

class B extends BaseModule {
  public static readonly module = 'ns:B';
  declare protected readonly _app: ModuleManager<typeof A>;

  public relay(x: number): number {
    return this._app.getModule('ns:A').method(x);
  }
}

const app = ModuleManager.from([A, B]);
const a = app.getModule('ns:A');
const b = app.getModule('ns:B');

let x = 0;
bench(
  'plain method call',
  { group: 'call', baseline: true },
  () => a.method(x++),
);
bench(
  'module to module: getModule().method',
  { group: 'call' },
  () => b.relay(x++),
);
bench(
  'outside: getModule().method',
  { group: 'call' },
  () => app.getModule('ns:A').method(x++),
);
bench(
  'outside: call()',
  { group: 'call' },
  () => app.call('ns:A', 'method', x++),
);
// `await` on a plain value, to set beside an API that returns a promise.
bench(
  'module to module, awaited',
  { group: 'call' },
  async () => await b.relay(x++),
);
bench(
  'outside: call(), awaited',
  { group: 'call' },
  async () => await app.call('ns:A', 'method', x++),
);

const sync = () => ({ data }: Tick): void => {
  heard += data.n;
};
const later = () => ({ data }: Tick): Promise<void> => {
  heard += data.n;
  return Promise.resolve();
};

const SHAPES = [
  { label: '0 listeners', count: 0, make: sync },
  { label: '1 sync listener', count: 1, make: sync },
  { label: '5 sync listeners', count: 5, make: sync },
  { label: '1 async listener', count: 1, make: later },
  { label: '5 async listeners', count: 5, make: later },
];

for (const catchAll of [false, true]) {
  for (const { label, count, make } of SHAPES) {
    const own = ModuleManager.from([A]);
    for (let i = 0; i < count; i++) own.on('ns:A:tick', make());
    if (catchAll) {
      own.on('ns:A:*', make());
    }
    const module = own.getModule('ns:A');
    const shape = catchAll ? `${label} + catch-all` : label;
    bench(`_emit not awaited, ${shape}`, { group: shape }, () => module.fire());
    bench(`_emit awaited, ${shape}`, { group: shape }, () => module.emit());
    bench(`_emitSync, ${shape}`, { group: shape }, () => module.emitSync());
  }
}

/** A distinct module class named `gen:M<i>`. */
const generate = (i: number): ModuleClass =>
  class extends BaseModule {
    public static readonly module: string = `gen:M${i}`;

    public method(x: number): number {
      return x + 1;
    }
  };
const CLASSES = Array.from({ length: 200 }, (_, i) => generate(i));
const NAMES = CLASSES.map((each) => each.module);

bench('start-up: from 200 classes', () => ModuleManager.from(CLASSES));
bench(
  'start-up: from + first use of 1',
  () => ModuleManager.from(CLASSES).getModule(NAMES[100]!),
);
bench('start-up: from + first use of 200', () => {
  const fresh = ModuleManager.from(CLASSES);
  for (const name of NAMES) fresh.getModule(name);
  return fresh;
});

// The counter escapes, so the listeners' work is observable.
Object.assign(globalThis, { __modulatorHeard: () => heard });
