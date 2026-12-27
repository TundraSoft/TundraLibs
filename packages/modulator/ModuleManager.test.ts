import { AsyncLocalStorage } from 'node:async_hooks';
import * as asserts from '@std/asserts';
import { onUnhandledRejection } from '@tundralibs/compat/runtime';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { ModuleError } from './errors/mod.ts';
import * as fixtures from './fixtures/barrel/mod.ts';
import { ModuleManager } from './ModuleManager.ts';
import { type Harness, harness, stub } from './testing/mod.ts';
import type {
  EventsOf,
  Hears,
  ModuleClass,
  ModuleEvent,
  RunningEvent,
} from './types/mod.ts';

let built = 0;

/** Reaches any module name. */
abstract class Loose extends BaseModule {
  // deno-lint-ignore no-explicit-any
  declare protected readonly _app: ModuleManager<any>;
}

/** An app's own base class: its methods are public methods of each module. */
abstract class AppModule extends BaseModule {
  public shared(): string {
    return `shared by ${this.name}`;
  }
}

class Notes extends AppModule {
  public static readonly module = 'demo:Notes';
  declare protected readonly _app: ModuleManager<typeof Quota>;
  public readonly items: string[] = [];
  public readonly handler = (text: string): string => `${this.name}:${text}`;
  public readonly pending = Promise.resolve(1);

  public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
    super(app);
    built++;
  }

  public add(id: string, text: string): number {
    if (!this._app.getModule('demo:Quota').allows()) return -1;
    return this.items.push(`${id} ${text}`);
  }

  public count(): number {
    return this.items.length;
  }

  public load(): Promise<number> {
    return this.pending;
  }

  public get size(): () => number {
    return () => this.items.length;
  }

  protected _secret(): string {
    return 'secret';
  }
}

class Quota extends BaseModule {
  public static readonly module = 'demo:Quota';
  declare protected readonly _app: ModuleManager<typeof Notes>;

  public allows(): boolean {
    return this._app.getModule('demo:Notes').count() < 1;
  }
}

const manager = () => ModuleManager.from([Notes, Quota]);

const code = (action: () => unknown): [string, string] => {
  const error = asserts.assertThrows(action, ModuleError);
  return [error.code, error.module];
};

describe('modulator.ModuleManager', () => {
  it('builds a module on first use, once per manager', () => {
    built = 0;
    const app = manager();
    asserts.assertStrictEquals(built, 0);
    const notes = app.getModule('demo:Notes');
    asserts.assertStrictEquals(app.getModule('demo:Notes'), notes);
    asserts.assertStrictEquals(built, 1);
    asserts.assertNotStrictEquals(manager().getModule('demo:Notes'), notes);
  });

  it('lets two modules call each other in methods', () => {
    const app = manager();
    asserts.assertStrictEquals(app.call('demo:Notes', 'add', '1', 'a'), 1);
    asserts.assertStrictEquals(app.call('demo:Notes', 'add', '2', 'b'), -1);
  });

  it('refuses a name with an empty part at creation', () => {
    for (const name of ['', ':Notes', 'Notes:', 'a::b']) {
      class Invalid extends BaseModule {
        public static readonly module = name;
      }
      asserts.assertEquals(
        code(() => ModuleManager.from([Invalid])),
        ['INVALID_MODULE_NAME', name],
      );
      asserts.assertEquals(
        code(() => ModuleManager.from({ Invalid })),
        ['INVALID_MODULE_NAME', name],
      );
    }
  });

  it('refuses an unregistered name from data', () => {
    const app = manager();
    for (const name of ['demo:Nope', 'toString', '__proto__', 'constructor']) {
      asserts.assertFalse(app.hasModule(name));
      asserts.assertEquals(
        code(() => app.getModule(name as 'demo:Notes')),
        ['MODULE_NOT_FOUND', name],
      );
    }
    const array = ['demo:Notes'] as unknown as string;
    asserts.assertFalse(app.hasModule(array));
    asserts.assert(app.hasModule('demo:Notes'));
  });

  it('keeps the classes it was given', () => {
    const list = [Quota];
    const app = ModuleManager.from(list);
    list.length = 0;
    asserts.assert(app.hasModule('demo:Quota'));
  });

  it('passes on a constructor error and builds again next time', () => {
    const boom = new Error('boom');
    let fail = true;
    class Flaky extends BaseModule {
      public static readonly module = 'demo:Flaky';
      private readonly __check = (() => {
        if (fail) throw boom;
      })();
    }
    const app = ModuleManager.from([Flaky]);
    asserts.assertStrictEquals(
      asserts.assertThrows(() => app.getModule('demo:Flaky')),
      boom,
    );
    fail = false;
    asserts.assertInstanceOf(app.getModule('demo:Flaky'), Flaky);
  });

  it('refuses modules that ask for each other while being built', () => {
    class Ping extends Loose {
      public static readonly module = 'test:Ping';
      public readonly other = this._app.getModule('test:Pong');
    }
    class Pong extends Loose {
      public static readonly module = 'test:Pong';
      public readonly other = this._app.getModule('test:Ping');
    }
    class Self extends Loose {
      public static readonly module = 'test:Self';
      public readonly other = this._app.getModule('test:Self');
    }
    const app = ModuleManager.from([Ping, Pong, Self]);
    // Twice: the names being built are forgotten after a failure.
    for (let i = 0; i < 2; i++) {
      asserts.assertEquals(
        code(() => app.getModule('test:Ping')),
        ['MODULE_BUILD_CYCLE', 'test:Ping'],
      );
    }
    asserts.assertEquals(
      code(() => app.getModule('test:Self')),
      ['MODULE_BUILD_CYCLE', 'test:Self'],
    );
  });

  it('returns exactly what the method returns', () => {
    const app = manager();
    const { pending } = app.getModule('demo:Notes');
    asserts.assertStrictEquals(app.call('demo:Notes', 'load'), pending);
    asserts.assertStrictEquals(app.call('demo:Notes', 'count'), 0);
  });

  it('calls inherited app methods and public function fields', () => {
    const app = manager();
    asserts.assertStrictEquals(
      app.call('demo:Notes', 'shared'),
      'shared by demo:Notes',
    );
    asserts.assertStrictEquals(
      app.call('demo:Notes', 'handler', 'x'),
      'demo:Notes:x',
    );
  });

  it('refuses what is not a public method', () => {
    const app = manager();
    const refused = [
      '_secret',
      '_emit',
      '_emitSync',
      '__proto__',
      '__defineGetter__',
      'constructor',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'namespace',
      'moduleName',
      'size',
      'name',
      'items',
      'nope',
    ];
    for (const method of refused) {
      asserts.assertEquals(
        code(() => app.call('demo:Notes', method as 'count')),
        ['METHOD_NOT_FOUND', 'demo:Notes'],
        method,
      );
    }
    for (const method of [123, null, undefined, ['count']]) {
      asserts.assertEquals(
        code(() => app.call('demo:Notes', method as unknown as 'count')),
        ['METHOD_NOT_FOUND', 'demo:Notes'],
        String(method),
      );
    }
  });

  it('types names, methods, arguments and results', () => {
    const app = manager();
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      const count: number = app.call('demo:Notes', 'add', '1', 'a');
      // @ts-expect-error: not a registered name
      app.getModule('demo:Nope');
      // @ts-expect-error: not a method of Notes
      app.call('demo:Notes', 'allows');
      // @ts-expect-error: not a method
      app.call('demo:Notes', 'items');
      // @ts-expect-error: protected
      app.call('demo:Notes', '_secret');
      // @ts-expect-error: wrong argument
      app.call('demo:Notes', 'add', 1, 'a');
      // @ts-expect-error: missing argument
      app.call('demo:Notes', 'add', '1');
      // @ts-expect-error: wrong result
      const text: string = app.call('demo:Notes', 'count');
      return [count, text];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Its static is not `readonly`, so its type is only `string`. */
class Unlisted extends BaseModule {
  public static module = 'demo:Unlisted';
}

describe('modulator.ModuleManager loosely typed', () => {
  it('calls a method by a name from data', () => {
    const app: ModuleManager<ModuleClass> = manager();
    const [name, method, args]: [string, string, unknown[]] = [
      'demo:Notes',
      'handler',
      ['x'],
    ];
    asserts.assertStrictEquals(app.call(name, method, ...args), 'demo:Notes:x');
    asserts.assertEquals(
      code(() => app.call(name, 'nope')),
      ['METHOD_NOT_FOUND', 'demo:Notes'],
    );
  });

  it('takes any name and method and returns unknown', () => {
    // Never called: only the compiler reads it.
    const typeOnly = <C extends ModuleClass>(
      generic: ModuleManager<C>,
      // deno-lint-ignore no-explicit-any
      any: ModuleManager<any>,
      name: string,
      args: unknown[],
    ) => {
      const loose: ModuleManager<ModuleClass> = generic;
      const result = loose.call(name, name, ...args);
      // @ts-expect-error: unknown
      result.length;
      const other = any.call(name, name, ...args);
      // @ts-expect-error: unknown
      other.length;
      // @ts-expect-error: not a method name
      loose.call(name, 1);
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('keeps the types of a literal name beside a class without one', () => {
    const app = ModuleManager.from([Notes, Unlisted]);
    // Never called: only the compiler reads it.
    const typeOnly = (name: string) => {
      const count: number = app.call('demo:Notes', 'count');
      // @ts-expect-error: wrong argument
      app.call('demo:Notes', 'add', 1, 'a');
      // @ts-expect-error: not a method of Notes
      app.call('demo:Notes', 'allows');
      return [count, app.call(name, 'anything', 1)];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

class Posts extends BaseModule<
  { added: { id: string; size: number }; 'a:b': void }
> {
  public static readonly module = 'demo:Posts';
  public static readonly events = { added: '' };

  public add(id: string, size: number): void {
    this._emit('added', { id, size });
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', { id, size: 0 });
  }

  public typos(): void {
    // @ts-expect-error: not an event of Posts
    this._emit('addded', { id: '1', size: 1 });
    // @ts-expect-error: wrong payload
    this._emit('added', { id: 1, size: 1 });
    // @ts-expect-error: missing payload
    this._emit('added');
    // @ts-expect-error: wrong payload
    this._emitSync('added', { id: 1, size: 1 });
    // @ts-expect-error: missing payload
    this._emitSync('added');
    // @ts-expect-error: an event name with a colon
    this._emit('a:b');
  }
}

class Tags extends BaseModule<{ added: string }> {
  public static readonly module = 'demo:Tags';
  public static readonly events = { added: '' };

  public add(tag: string): void {
    this._emit('added', tag);
  }
}

/** An app's own base class between `BaseModule` and its modules. */
abstract class EventedModule<
  E extends object = Record<never, never>,
> extends BaseModule<E> {}

class Invoices extends EventedModule<{ paid: number }> {
  public static readonly module = 'brevily:billing:Invoices';
  public static readonly events = { paid: '' };

  public pay(amount: number): void {
    this._emit('paid', amount);
  }
}

class Bare extends BaseModule<{ added: void }> {
  public static readonly module = 'Bare';
  public static readonly events = { added: '' };

  public add(): void {
    this._emit('added');
  }
}

const eventful = () => ModuleManager.from([Posts, Tags, Invoices, Bare]);

describe('modulator.ModuleManager events', () => {
  it('delivers the first event to a listener added before the build', () => {
    const app = eventful();
    const seen: [string, number][] = [];
    app.on(
      'demo:Posts:added',
      ({ data }) => seen.push([data.id, data.size]),
    );
    app.getModule('demo:Posts').add('1', 5);
    asserts.assertEquals(seen, [['1', 5]]);
  });

  it('keeps the events of two managers apart', () => {
    const [a, b] = [eventful(), eventful()];
    const heard: string[] = [];
    a.on('demo:Tags:added', ({ data }) => heard.push(`a ${data}`));
    b.on('demo:Tags:added', ({ data }) => heard.push(`b ${data}`));
    a.getModule('demo:Tags').add('x');
    asserts.assertEquals(heard, ['a x']);
  });

  it('keeps the same short name of two modules apart', () => {
    const app = eventful();
    const tags: string[] = [];
    app.once('demo:Tags:added', ({ data }) => tags.push(data));
    app.getModule('demo:Posts').add('post', 1);
    app.getModule('demo:Tags').add('tag');
    app.getModule('demo:Tags').add('again');
    asserts.assertEquals(tags, ['tag']);
  });

  it('emits a deep namespace and no namespace under the whole name', () => {
    const app = eventful();
    const seen: unknown[] = [];
    app.on('brevily:billing:Invoices:paid', ({ data }) => seen.push(data))
      .on('Bare:added', () => seen.push('bare'));
    app.getModule('brevily:billing:Invoices').pay(3);
    app.getModule('Bare').add();
    asserts.assertEquals(seen, [3, 'bare']);
  });

  it('removes only the listener given to off', () => {
    const app = eventful();
    type Added = ModuleEvent<string, { id: string }>;
    const seen: string[] = [];
    const a = ({ data }: Added) => seen.push(`a${data.id}`);
    const b = ({ data }: Added) => seen.push(`b${data.id}`);
    const c = ({ data }: Added) => seen.push(`c${data.id}`);
    app.on('demo:Posts:added', [a, b]).once('demo:Posts:added', c);
    app.off('demo:Posts:added', b).off('demo:Posts:added', c);
    asserts.assertThrows(
      // @ts-expect-error: no listener
      () => app.off('demo:Posts:added'),
      TypeError,
    );
    app.getModule('demo:Posts').add('1', 1);
    asserts.assertEquals(seen, ['a1']);
  });

  it('reports a throwing listener under _emit and runs the others', () => {
    const app = eventful();
    const boom = new Error('boom');
    const reported: unknown[] = [];
    let ran = false;
    app.on('demo:Tags:added', () => {
      throw boom;
    }).on('demo:Tags:added', () => ran = true);
    const original = console.error;
    console.error = (...args: unknown[]) => reported.push(args[1]);
    try {
      app.getModule('demo:Tags').add('x');
    } finally {
      console.error = original;
    }
    asserts.assert(ran);
    asserts.assertEquals(reported, [boom]);
  });

  it('awaits listeners under _emitSync and passes on their error', async () => {
    const app = eventful();
    const boom = new Error('boom');
    const seen: string[] = [];
    app.on('demo:Posts:added', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push('slow');
    });
    await app.getModule('demo:Posts').addAndWait('1');
    asserts.assertEquals(seen, ['slow']);
    app.on('demo:Posts:added', () => {
      throw boom;
    }).on('demo:Posts:added', () => seen.push('after'));
    const error = await asserts.assertRejects(() =>
      app.getModule('demo:Posts').addAndWait('2')
    );
    asserts.assertStrictEquals(error, boom);
    asserts.assertEquals(seen, ['slow', 'slow']);
  });

  it('accepts any name when loosely typed', () => {
    const app = eventful();
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    const seen: unknown[] = [];
    loose.on('demo:Tags:added', ({ data }: ModuleEvent) => seen.push(data));
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen, ['x']);
  });

  it('has no public way to emit', () => {
    const app = eventful();
    for (
      const key of ['emit', 'publish', '_emit', '_emitRaw', '_emitSync']
    ) {
      asserts.assertFalse(key in app, key);
    }
  });

  it('refuses wrong names and listeners at compile time', () => {
    const app = eventful();
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: a short name
      app.on('added', () => {});
      // @ts-expect-error: a misspelt full name
      app.on('demo:Posts:addded', () => {});
      // @ts-expect-error: a colon event is not emitted
      app.on('demo:Posts:a:b', () => {});
      // @ts-expect-error: wrong payload
      app.on('demo:Posts:added', ({ data }: { data: number }) => data);
      // @ts-expect-error: wrong payload
      app.once('demo:Tags:added', ({ data }: { data: number }) => data);
      // @ts-expect-error: wrong payload
      app.off('brevily:billing:Invoices:paid', (_: { data: string }) => {});
      // @ts-expect-error: wrong name
      app.on('demo:Tags:added', (_: { name: 'demo:Posts:added' }) => {});
      // @ts-expect-error: no listener, on a chained call
      app.on('Bare:added', () => {}).off('Bare:added');
      // @ts-expect-error: a module of another manager
      manager().on('demo:Tags:added', () => {});
      // @ts-expect-error: the module has no `on`
      app.getModule('demo:Tags').on('added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Emits what it is given, past the types. */
class Forger extends BaseModule<{ added: void }> {
  public static readonly module = 'demo:Forger';
  public static readonly events = { added: '' };

  public raw(event: unknown): void {
    this._emit(event as 'added');
  }

  public rawAndWait(event: unknown): Promise<this> {
    return this._emitSync(event as 'added');
  }
}

/** Its static is changed by a test. */
class Renamed extends BaseModule<{ added: void }> {
  public static readonly module = 'demo:Renamed';
  public static readonly events = { added: '' };

  public add(): void {
    this._emit('added');
  }
}

class Early extends BaseModule<{ added: void }> {
  public static readonly module = 'demo:Early';
  public static readonly events = { added: '' };

  public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
    super(app);
    this._emit('added');
  }
}

class Silent extends BaseModule {
  public static readonly module = 'demo:Silent';

  public attempts(): void {
    // @ts-expect-error: no declared events
    this._emit('added');
    // @ts-expect-error: no declared events
    this._emitSync('added');
    // @ts-expect-error: lists no module
    this._app.getModule('demo:Tags');
    // @ts-expect-error: lists no module
    this._app.call('demo:Tags', 'add', 'x');
  }
}

/** Lists `Tags` and no other module. */
class Reader extends BaseModule {
  public static readonly module = 'demo:Reader';
  declare protected readonly _app: ModuleManager<typeof Tags>;

  public read(): void {
    this._app.getModule('demo:Tags').add('x');
    this._app.call('demo:Tags', 'add', 'y');
  }

  public unlisted(): void {
    // @ts-expect-error: registered in the app, but not listed here
    this._app.getModule('demo:Posts');
    // @ts-expect-error: registered in the app, but not listed here
    this._app.call('demo:Posts', 'add', '1', 1);
  }
}

describe('modulator.ModuleManager strictness', () => {
  it('lets a module without events be subscribed to under no name', () => {
    const app = ModuleManager.from([Silent, Tags]);
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: Silent declares no events
      app.on('demo:Silent:added', () => {});
      // @ts-expect-error: Silent declares no events
      app.once('demo:Silent:added', () => {});
      // @ts-expect-error: Silent declares no events
      app.off('demo:Silent:added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('reaches the modules a module lists', () => {
    const app = ModuleManager.from([Reader, Tags, Posts]);
    const seen: string[] = [];
    app.on('demo:Tags:added', ({ data }) => seen.push(data));
    app.getModule('demo:Reader').read();
    asserts.assertEquals(seen, ['x', 'y']);
  });

  it('refuses all but a bare event name and publishes nothing', async () => {
    const app = ModuleManager.from([Forger, Posts]);
    const heard: unknown[] = [];
    const forger = app.getModule('demo:Forger');
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    loose.on('demo:Posts:added', () => heard.push('posts'));
    loose.on('demo:Forger:*', ({ name }: ModuleEvent) => heard.push(name));
    for (
      const event of ['Other:added', ':added', '', '*', 123, undefined, null]
    ) {
      const error = asserts.assertThrows(() => forger.raw(event), ModuleError);
      asserts.assertStrictEquals(error.code, 'INVALID_EVENT_NAME');
      asserts.assertStrictEquals(error.module, 'demo:Forger');
      const rejected = await asserts.assertRejects(
        () => forger.rawAndWait(event),
        ModuleError,
      );
      asserts.assertStrictEquals(rejected.code, 'INVALID_EVENT_NAME');
    }
    asserts.assertEquals(heard, []);
  });

  it('refuses a bad event name with nothing subscribed', () => {
    const forger = ModuleManager.from([Forger]).getModule('demo:Forger');
    const error = asserts.assertThrows(() => forger.raw('a:b'), ModuleError);
    asserts.assertStrictEquals(error.code, 'INVALID_EVENT_NAME');
  });

  it('emits under the name it registered the class under', () => {
    const app = ModuleManager.from([Renamed, Posts]);
    const module = app.getModule('demo:Renamed');
    const heard: string[] = [];
    app.on('demo:Renamed:added', () => heard.push('own'));
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    loose.on('demo:Posts:added', () => heard.push('posts'));
    const writable = Renamed as { module: string };
    writable.module = 'demo:Posts';
    try {
      module.add();
    } finally {
      writable.module = 'demo:Renamed';
    }
    asserts.assertEquals(heard, ['own']);
  });

  it('refuses an emit from a constructor or an unbuilt module', () => {
    const app = ModuleManager.from([Early]);
    const heard: unknown[] = [];
    app.on('demo:Early:added', () => heard.push('early'));
    asserts.assertEquals(
      code(() => app.getModule('demo:Early')),
      ['MODULE_NOT_BUILT', 'demo:Early'],
    );
    const own = ModuleManager.from([Renamed]);
    own.on('demo:Renamed:added', () => heard.push('by hand'));
    asserts.assertEquals(
      code(() => new Renamed(own).add()),
      ['MODULE_NOT_BUILT', 'demo:Renamed'],
    );
    asserts.assertEquals(heard, []);
  });
});

/** The names a manager registered, in the order it took them. */
const names = (app: object): string[] => {
  const { __modules } = app as { __modules: Map<string, { name: string }> };
  return [...new Set(__modules.values())].map(({ name }) => name);
};

abstract class Unnamed extends BaseModule {}

/** Has the static, but is not a module. */
class NotModule {
  public static readonly module = 'test:NotModule';
}

/** Inherits `demo:Quota`. */
class StrictQuota extends Quota {
  public override allows(): boolean {
    return false;
  }
}

describe('modulator.ModuleManager.from', () => {
  it('takes only the module classes of a barrel', () => {
    const app = ModuleManager.from({
      Notes,
      Quota,
      Unnamed,
      NotModule,
      BaseModule,
      LIMIT: 3,
      nothing: null,
      default: 'demo:Default',
    });
    asserts.assertEquals(names(app), ['demo:Notes', 'demo:Quota']);
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      const count: number = app.getModule('demo:Notes').count();
      // @ts-expect-error: not a module
      app.getModule('test:NotModule');
      return count;
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('reads a barrel of files with a sub-barrel and an aliased export', () => {
    const app = ModuleManager.from(fixtures);
    asserts.assertEquals(names(app).sort(), [
      'fixture:Alpha',
      'fixture:sub:Beta',
    ]);
    asserts.assertStrictEquals(
      app.getModule('fixture:sub:Beta').namespace,
      'fixture:sub',
    );
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: the export's name is not the module's
      app.getModule('Renamed');
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('counts a class exported twice once', () => {
    const app = ModuleManager.from({ Quota, Again: Quota });
    asserts.assertEquals(names(app), ['demo:Quota']);
  });

  it('refuses two classes with one name, a subclass included', () => {
    class Copy extends BaseModule {
      public static readonly module = 'demo:Quota';
    }
    for (
      const action of [
        () => ModuleManager.from([Quota, Copy]),
        () => ModuleManager.from({ Quota, Copy }),
        () => ModuleManager.from([Quota, StrictQuota]),
      ]
    ) {
      asserts.assertEquals(code(action), [
        'DUPLICATE_MODULE_NAME',
        'demo:Quota',
      ]);
    }
  });

  it('registers a subclass alone under the name it inherits', () => {
    const app = ModuleManager.from([StrictQuota]);
    asserts.assertFalse(app.getModule('demo:Quota').allows());
    asserts.assertInstanceOf(app.getModule('demo:Quota'), StrictQuota);
  });

  it('refuses what a list cannot hold at compile time', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: not a module class
      ModuleManager.from([Quota, NotModule]);
      // @ts-expect-error: created only by `from`
      new ModuleManager([Quota]);
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Runs `action` and returns what it sent to `console.error`. */
const logged = async (action: () => unknown): Promise<unknown[][]> => {
  const calls: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => calls.push(args);
  try {
    await action();
    // A rejection is handled a few turns after the emit.
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    console.error = original;
  }
  return calls;
};

const thrower = (error: Error) => () => {
  throw error;
};

describe('modulator.ModuleManager.onListenerError', () => {
  it('gets the full event name of a throw and of a rejection', async () => {
    const app = eventful();
    const [thrown, rejected, all, allRejected] = [1, 2, 3, 4].map((i) =>
      new Error(`${i}`)
    );
    const seen: [string, unknown][] = [];
    const replaced: unknown[] = [];
    app.onListenerError((event) => replaced.push(event));
    app.onListenerError((event, error) => seen.push([event, error]));
    app.on('demo:Tags:added', thrower(thrown!))
      .on('demo:Tags:added', () => Promise.reject(rejected))
      .on('demo:Tags:*', thrower(all!))
      .on('demo:Tags:*', () => Promise.reject(allRejected));
    const log = await logged(() => app.getModule('demo:Tags').add('x'));
    asserts.assertEquals(seen, [
      ['demo:Tags:added', thrown],
      ['demo:Tags:added', all],
      ['demo:Tags:added', rejected],
      ['demo:Tags:added', allRejected],
    ]);
    asserts.assertEquals(replaced, []);
    asserts.assertEquals(log, []);
  });

  it('is not handed the emitter as `this`', () => {
    const app = eventful();
    const seen: unknown[] = [];
    app.onListenerError(function (this: unknown) {
      seen.push(this);
    }).on('demo:Tags:added', thrower(new Error('boom')));
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen, [undefined]);
  });

  it('leaves a catch-all error on console.error without one', async () => {
    const app = eventful();
    const boom = new Error('boom');
    app.on('demo:Tags:*', () => Promise.reject(boom));
    const log = await logged(() => app.getModule('demo:Tags').add('x'));
    asserts.assertEquals(log, [
      ["[events] 'demo:Tags:added' listener error:", boom],
    ]);
  });

  it('falls back to console.error when the handler fails', async () => {
    for (const rejects of [false, true]) {
      const app = eventful();
      const boom = new Error('boom');
      const fault = new Error('handler');
      let ran = false;
      app.onListenerError(() => {
        if (rejects) return Promise.reject(fault);
        throw fault;
      });
      app.on('demo:Tags:added', thrower(boom))
        .on('demo:Tags:added', () => ran = true);
      const log = await logged(() => app.getModule('demo:Tags').add('x'));
      asserts.assert(ran);
      asserts.assertEquals(log.map((call) => call[1]), [boom, fault]);
    }
  });

  it('is not used under _emitSync', async () => {
    const app = eventful();
    const boom = new Error('boom');
    const seen: unknown[] = [];
    app.onListenerError((event) => seen.push(event));
    app.on('demo:Posts:added', thrower(boom));
    const error = await asserts.assertRejects(() =>
      app.getModule('demo:Posts').addAndWait('1')
    );
    asserts.assertStrictEquals(error, boom);
    asserts.assertEquals(seen, []);
  });
});

/** Two events of different shapes. */
class Cart extends BaseModule<
  { added: { id: string }; cleared: number }
> {
  public static readonly module = 'demo:Cart';
  public static readonly events = { added: '', cleared: '' };

  public add(id: string): void {
    this._emit('added', { id });
  }

  public clear(): Promise<this> {
    return this._emitSync('cleared', 2);
  }

  public star(): void {
    // @ts-expect-error: reserved
    this._emit('*');
    // @ts-expect-error: reserved
    this._emitSync('*');
  }
}

describe('modulator.ModuleManager catch-all', () => {
  it('hears every event of one module, after the exact listeners', async () => {
    const app = ModuleManager.from([Cart, Tags]);
    const heard: unknown[] = [];
    app.on('demo:Cart:*', ({ name, data }) => heard.push([name, data]))
      .on('demo:Cart:added', () => heard.push('exact'))
      .on('demo:Cart:cleared', () => heard.push('exact'));
    app.getModule('demo:Cart').add('1');
    await app.getModule('demo:Cart').clear();
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(heard, [
      'exact',
      ['demo:Cart:added', { id: '1' }],
      'exact',
      ['demo:Cart:cleared', 2],
    ]);
  });

  it('works with once and off', () => {
    const app = ModuleManager.from([Cart]);
    const heard: string[] = [];
    const kept = ({ name }: ModuleEvent) => heard.push(`on ${name}`);
    const first = ({ name }: ModuleEvent) => heard.push(`once ${name}`);
    const never = () => heard.push('never');
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    loose.on('demo:Cart:*', kept).once('demo:Cart:*', [first])
      .once('demo:Cart:*', never).off('demo:Cart:*', never);
    app.getModule('demo:Cart').add('1');
    app.getModule('demo:Cart').add('2');
    loose.off('demo:Cart:*', kept);
    app.getModule('demo:Cart').add('3');
    asserts.assertEquals(heard, [
      'on demo:Cart:added',
      'once demo:Cart:added',
      'on demo:Cart:added',
    ]);
  });

  it('is awaited in turn under _emitSync and passes on its error', async () => {
    const app = ModuleManager.from([Cart]);
    const boom = new Error('boom');
    const seen: string[] = [];
    app.on('demo:Cart:*', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push('slow');
    }).on('demo:Cart:*', thrower(boom))
      .on('demo:Cart:*', () => seen.push('after'));
    const error = await asserts.assertRejects(() =>
      app.getModule('demo:Cart').clear()
    );
    asserts.assertStrictEquals(error, boom);
    asserts.assertEquals(seen, ['slow']);
  });

  it('types the listener by the module events', () => {
    const app = ModuleManager.from([Cart, Silent]);
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      app.on('demo:Cart:*', (event) => {
        if (event.name === 'demo:Cart:added') {
          const id: string = event.data.id;
          // @ts-expect-error: `added` carries an object
          const count: number = event.data;
          return [id, count];
        }
        const count: number = event.data;
        // @ts-expect-error: `cleared` carries a number
        const id: string = event.data.id;
        return [count, id];
      });
      app.once('demo:Cart:*', ({ name }) => {
        // @ts-expect-error: not an event of Cart
        if (name === 'demo:Cart:removed') return 0;
        return name;
      });
      app.on('demo:Cart:*', () => {}).off('demo:Cart:*', async (heard) => {
        const name: 'demo:Cart:added' | 'demo:Cart:cleared' = heard.name;
        await name;
      });
      // @ts-expect-error: Silent declares no events
      app.on('demo:Silent:*', () => {});
      // @ts-expect-error: no namespace catch-all
      app.on('demo:*', () => {});
      // @ts-expect-error: no application catch-all
      app.on('*', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

describe('modulator.ModuleManager subscribing', () => {
  it('refuses a malformed or unregistered name and builds nothing', () => {
    built = 0;
    // deno-lint-ignore no-explicit-any
    const app: ModuleManager<any> = manager();
    const listener = () => {};
    for (const method of ['on', 'once', 'off'] as const) {
      for (
        const name of [
          'added',
          '*',
          '',
          'demo:Notes:',
          123 as unknown as string,
        ]
      ) {
        asserts.assertEquals(
          code(() => app[method](name, listener))[0],
          'INVALID_EVENT_NAME',
          `${method} ${name}`,
        );
      }
      for (
        const [name, module] of [
          [':added', ''],
          ['demo:Nope:added', 'demo:Nope'],
          ['demo:*', 'demo'],
          ['demo:Notes:a:b', 'demo:Notes:a'],
        ] as const
      ) {
        asserts.assertEquals(
          code(() => app[method](name, listener)),
          ['MODULE_NOT_FOUND', module],
          `${method} ${name}`,
        );
      }
      app[method]('demo:Notes:*', listener);
    }
    asserts.assertStrictEquals(built, 0);
  });

  it('gives no route from the manager to publishing', () => {
    const app = eventful();
    app.onListenerError(() => {}).on('demo:Tags:added', () => {});
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(Object.getOwnPropertySymbols(app), []);
    for (const key of Reflect.ownKeys(app)) {
      const value = (app as unknown as Record<PropertyKey, unknown>)[key];
      asserts.assertInstanceOf(value, key === '__building' ? Set : Map);
    }
    asserts.assertEquals(Reflect.ownKeys(app), Object.keys(app));
  });
});

/** A promise and what settles it. */
const gate = () => {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve;
    fail = reject;
  });
  return { promise, open, fail };
};

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The entries without their time. */
const table = (app: { running(): readonly RunningEvent[] }) =>
  app.running().map(({ event, pending }) => [event, pending]);

/** Runs `action` with a clock that counts its reads and starts at `now`. */
const clocked = async (now: number, action: () => unknown): Promise<number> => {
  const original = Date.now;
  let reads = 0;
  Date.now = () => now + reads++;
  try {
    await action();
  } finally {
    Date.now = original;
  }
  return reads;
};

/** An event without a payload, and one whose payload may be left out. */
class Bell extends BaseModule<{ rung: void; muted: number | undefined }> {
  public static readonly module = 'demo:Bell';
  public static readonly events = { rung: '', muted: '' };

  public ring(): Promise<this> {
    this._emit('rung');
    this._emit('muted');
    this._emit('muted', 5);
    // @ts-expect-error: `rung` has no payload
    if (this.name === '') this._emit('rung', 1);
    return this._emitSync('rung');
  }
}

describe('modulator.ModuleManager event object', () => {
  it('gives every listener of an emit one frozen object, read once', async () => {
    for (const method of ['add', 'clear'] as const) {
      const app = ModuleManager.from([Cart]);
      const heard: ModuleEvent[] = [];
      const listener = (event: ModuleEvent) => {
        heard.push(event);
      };
      const loose: ModuleManager<ModuleClass> = app;
      for (const name of ['demo:Cart:added', 'demo:Cart:cleared']) {
        loose.on(name, listener).once(name, listener);
      }
      loose.on('demo:Cart:*', listener).once('demo:Cart:*', listener);
      const reads = await clocked(
        1_000,
        () => app.getModule('demo:Cart')[method]('1'),
      );
      asserts.assertStrictEquals(reads, 1);
      asserts.assertStrictEquals(heard.length, 4);
      asserts.assertEquals(
        heard[0],
        method === 'add'
          ? { name: 'demo:Cart:added', data: { id: '1' }, timestamp: 1_000 }
          : { name: 'demo:Cart:cleared', data: 2, timestamp: 1_000 },
      );
      asserts.assertStrictEquals(new Set(heard).size, 1);
      asserts.assert(Object.isFrozen(heard[0]));
    }
  });

  it('passes the payload itself, not frozen', () => {
    const app = ModuleManager.from([Cart]);
    app.on('demo:Cart:added', ({ data }) => data.id += '!');
    let last = '';
    app.on('demo:Cart:*', ({ data }) => last = (data as { id: string }).id);
    app.getModule('demo:Cart').add('1');
    asserts.assertStrictEquals(last, '1!');
  });

  it('reads no clock when nobody listens', async () => {
    const app = ModuleManager.from([Cart, Tags]);
    app.on('demo:Tags:*', () => {});
    const cart = app.getModule('demo:Cart');
    const reads = await clocked(0, async () => {
      cart.add('1');
      await cart.clear();
    });
    asserts.assertStrictEquals(reads, 0);
  });

  it('emits without a payload when its type takes undefined', async () => {
    const app = ModuleManager.from([Bell]);
    const heard: unknown[] = [];
    app.on('demo:Bell:*', ({ name, data }) => heard.push([name, data]));
    await app.getModule('demo:Bell').ring();
    asserts.assertEquals(heard, [
      ['demo:Bell:rung', undefined],
      ['demo:Bell:muted', undefined],
      ['demo:Bell:muted', 5],
      ['demo:Bell:rung', undefined],
    ]);
  });
});

type LampEvents = { on: void; off: { by: string } };

class Lamp extends BaseModule<LampEvents> {
  public static readonly module = 'demo:Lamp';
  public static readonly events: Record<keyof LampEvents, string> = {
    on: 'It was switched on',
    off: 'It was switched off',
  };

  public raw(event: string): Promise<void> {
    return this._emit(event as 'on');
  }

  public rawAndWait(event: string): Promise<this> {
    return this._emitSync(event as 'on');
  }
}

/** Declares an event, but has no table. */
class Tableless extends BaseModule<{ added: void }> {
  public static readonly module = 'demo:Tableless';

  public add(): void {
    this._emit('added');
  }

  public addAndWait(): Promise<this> {
    return this._emitSync('added');
  }
}

const missing = (error: ModuleError) => [
  error.code,
  error.module,
  error.context.event,
];

describe('modulator.ModuleManager event table', () => {
  it('refuses to subscribe to an event that is not in it', () => {
    const app = ModuleManager.from([Lamp, Tableless]);
    const loose: ModuleManager<ModuleClass> = app;
    for (const method of ['on', 'once', 'off'] as const) {
      for (
        const [module, event] of [
          ['demo:Lamp', 'onn'],
          ['demo:Lamp', 'toString'],
          ['demo:Tableless', 'added'],
        ] as const
      ) {
        const error = asserts.assertThrows(
          () => loose[method](`${module}:${event}`, () => {}),
          ModuleError,
          `Module "${module}" has no event "${event}"`,
        );
        asserts.assertEquals(missing(error), [
          'EVENT_NOT_FOUND',
          module,
          event,
        ]);
      }
      loose[method]('demo:Lamp:off', () => {});
      loose[method]('demo:Lamp:*', () => {});
      loose[method]('demo:Tableless:*', () => {});
    }
  });

  it('refuses to emit an event that is not in it, heard or not', async () => {
    for (const listen of [false, true]) {
      const app = ModuleManager.from([Lamp, Tableless]);
      const heard: string[] = [];
      if (listen) {
        app.on('demo:Lamp:*', ({ name }) => heard.push(name))
          .on('demo:Tableless:*', ({ name }) => heard.push(name));
      }
      const lamp = app.getModule('demo:Lamp');
      const tableless = app.getModule('demo:Tableless');
      asserts.assertEquals(
        missing(asserts.assertThrows(() => lamp.raw('onn'), ModuleError)),
        ['EVENT_NOT_FOUND', 'demo:Lamp', 'onn'],
      );
      asserts.assertEquals(
        missing(
          await asserts.assertRejects(
            () => lamp.rawAndWait('onn'),
            ModuleError,
          ),
        ),
        ['EVENT_NOT_FOUND', 'demo:Lamp', 'onn'],
      );
      asserts.assertEquals(
        missing(asserts.assertThrows(() => tableless.add(), ModuleError)),
        ['EVENT_NOT_FOUND', 'demo:Tableless', 'added'],
      );
      asserts.assertEquals(
        missing(
          await asserts.assertRejects(
            () => tableless.addAndWait(),
            ModuleError,
          ),
        ),
        ['EVENT_NOT_FOUND', 'demo:Tableless', 'added'],
      );
      asserts.assertEquals(heard, []);
      await lamp.raw('on');
      asserts.assertEquals(heard, listen ? ['demo:Lamp:on'] : []);
    }
  });

  it('refuses a key that no event can be named', () => {
    for (const key of ['', '*', 'a:b', ':']) {
      class Bad extends BaseModule {
        public static readonly module = 'demo:Bad';
        public static readonly events = { fine: '', [key]: '' };
      }
      const error = asserts.assertThrows(
        () => ModuleManager.from([Bad]),
        ModuleError,
      );
      asserts.assertEquals(missing(error), [
        'INVALID_EVENT_NAME',
        'demo:Bad',
        key,
      ]);
    }
  });

  it('is read once, when the class is registered, and is inherited', () => {
    class Lantern extends Lamp {}
    const app = ModuleManager.from([Lantern]);
    const table = Lamp.events as Record<string, string>;
    table.late = '';
    try {
      const loose: ModuleManager<ModuleClass> = app;
      asserts.assertEquals(
        code(() => loose.on('demo:Lamp:late', () => {})),
        ['EVENT_NOT_FOUND', 'demo:Lamp'],
      );
      loose.on('demo:Lamp:on', () => {});
    } finally {
      delete table.late;
    }
  });

  it('has to match the events of the class at compile time', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      class Missing extends BaseModule<LampEvents> {
        public static readonly module = 'demo:Missing';
        // @ts-expect-error: `off` is missing
        public static readonly events: Record<keyof LampEvents, string> = {
          on: '',
        };
      }
      class Extra extends BaseModule<LampEvents> {
        public static readonly module = 'demo:Extra';
        public static readonly events: Record<keyof LampEvents, string> = {
          on: '',
          off: '',
          // @ts-expect-error: not an event
          dim: '',
        };
      }
      class Untexted extends BaseModule<LampEvents> {
        public static readonly module = 'demo:Untexted';
        public static readonly events = { on: 1, off: 2 };
      }
      // @ts-expect-error: a table holds text
      ModuleManager.from([Untexted]);
      return [Missing, Extra];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Declares its event with a capital, and emits what it is given. */
class Links extends BaseModule<{ Created: void }> {
  public static readonly module = 'demo:Links';
  public static readonly events = { Created: '' };

  public raw(event: string): Promise<void> {
    return this._emit(event as 'Created');
  }

  public rawAndWait(event: string): Promise<this> {
    return this._emitSync(event as 'Created');
  }
}

describe('modulator.ModuleManager names in any case', () => {
  it('finds, builds once and calls a module, exact methods only', () => {
    const app = manager();
    const loose: ModuleManager<ModuleClass> = app;
    built = 0;
    for (const name of ['DEMO:NOTES', 'demo:notes', 'dEmO:nOtEs']) {
      asserts.assert(loose.hasModule(name));
      asserts.assertStrictEquals(loose.call(name, 'count'), 0);
      asserts.assertStrictEquals(
        loose.getModule(name),
        app.getModule('demo:Notes'),
      );
      asserts.assertStrictEquals(loose.getModule(name).name, 'demo:Notes');
      asserts.assertEquals(
        code(() => loose.call(name, 'COUNT')),
        ['METHOD_NOT_FOUND', 'demo:Notes'],
      );
    }
    asserts.assertStrictEquals(built, 1);
    asserts.assertFalse(loose.hasModule('DEMO:NOPE'));
  });

  it('subscribes, unsubscribes and reports the declared name', async () => {
    const app = ModuleManager.from([Cart]);
    const loose: ModuleManager<ModuleClass> = app;
    const cart = app.getModule('demo:Cart');
    const heard: string[] = [];
    const one = ({ name }: ModuleEvent) => heard.push(`one ${name}`);
    const all = ({ name }: ModuleEvent) => heard.push(`all ${name}`);
    const once = ({ name }: ModuleEvent) => heard.push(`once ${name}`);
    loose.on('DEMO:CART:ADDED', one).on('Demo:cart:*', all)
      .once('demo:Cart:ADDED', once);
    // The same listener under the same event, so it is added once.
    loose.on('demo:Cart:added', one);
    cart.add('1');
    asserts.assertEquals(heard.splice(0), [
      'one demo:Cart:added',
      'once demo:Cart:added',
      'all demo:Cart:added',
    ]);
    loose.once('demo:cart:added', once).off('DEMO:cart:Added', [one, once])
      .off('DEMO:CART:*', all);
    cart.add('2');
    asserts.assertEquals(heard, []);

    const slow = gate();
    const failed: string[] = [];
    app.onListenerError((event) => failed.push(event));
    loose.on('DEMO:CART:ADDED', () => slow.promise);
    cart.add('3');
    asserts.assertEquals(table(app), [['demo:Cart:added', 1]]);
    slow.fail(new Error('boom'));
    await app.idle();
    asserts.assertEquals(failed, ['demo:Cart:added']);
  });

  it('emits an event under its declared name', async () => {
    const app = ModuleManager.from([Lamp]);
    const heard: string[] = [];
    app.on('demo:Lamp:on', ({ name }) => heard.push(name));
    await app.getModule('demo:Lamp').raw('ON');
    await app.getModule('demo:Lamp').rawAndWait('On');
    asserts.assertEquals(heard, ['demo:Lamp:on', 'demo:Lamp:on']);
  });

  it('hears an event declared with capitals under any casing', () => {
    const app = ModuleManager.from([Links]);
    const loose: ModuleManager<ModuleClass> = app;
    const heard: string[] = [];
    for (const event of ['created', 'CREATED', 'Created']) {
      loose.on(`demo:Links:${event}`, ({ name }) => heard.push(name));
    }
    app.getModule('demo:Links').raw('Created');
    asserts.assertEquals(heard, Array(3).fill('demo:Links:Created'));
  });

  it('removes a listener of such an event under another casing', () => {
    const app = ModuleManager.from([Links]);
    const loose: ModuleManager<ModuleClass> = app;
    const heard: string[] = [];
    const gone = () => heard.push('gone');
    const goneOnce = () => heard.push('gone once');
    loose.on('demo:Links:CREATED', gone).once('demo:Links:Created', goneOnce)
      .on('demo:Links:Created', () => heard.push('kept'));
    loose.off('demo:Links:created', [gone, goneOnce]);
    app.getModule('demo:Links').raw('Created');
    asserts.assertEquals(heard, ['kept']);
  });

  it('emits such an event under any casing as declared', async () => {
    const h: Harness<ModuleClass> = harness([Links]);
    const links = h.app.getModule('demo:Links') as Links;
    const heard: string[] = [];
    h.app.on('demo:Links:Created', ({ name }) => heard.push(name));
    await links.raw('created');
    await links.rawAndWait('CREATED');
    await h.emit('demo:Links:cREATED');
    const expected = Array(3).fill('demo:Links:Created');
    asserts.assertEquals(heard, expected);
    asserts.assertEquals(h.events.map(({ name }) => name), expected);
  });

  it('refuses an event that matches none in any casing', () => {
    const app = ModuleManager.from([Links]);
    const loose: ModuleManager<ModuleClass> = app;
    for (const event of ['Creatd', 'creatd', 'CREATED2']) {
      for (
        const action of [
          () => loose.on(`demo:Links:${event}`, () => {}),
          () => app.getModule('demo:Links').raw(event),
        ]
      ) {
        asserts.assertEquals(
          missing(asserts.assertThrows(action, ModuleError)),
          ['EVENT_NOT_FOUND', 'demo:Links', event],
        );
      }
    }
  });

  it('reports the declared name of the module in errors', () => {
    class Ring extends Loose {
      public static readonly module = 'demo:Ring';
      public readonly other = this._app.getModule('DEMO:RING');
    }
    const app: ModuleManager<ModuleClass> = ModuleManager.from([Cart, Ring]);
    for (
      const [action, expected] of [
        [() => app.on('DEMO:CART:gone', () => {}), 'EVENT_NOT_FOUND'],
        [() => app.on('DEMO:CART:', () => {}), 'INVALID_EVENT_NAME'],
      ] as const
    ) {
      asserts.assertEquals(code(action), [expected, 'demo:Cart']);
    }
    asserts.assertEquals(
      code(() => app.getModule('Demo:ring')),
      ['MODULE_BUILD_CYCLE', 'demo:Ring'],
    );
  });

  it('refuses two classes whose names differ only in case', () => {
    class Upper extends BaseModule {
      public static readonly module = 'demo:Links';
    }
    class Lower extends BaseModule {
      public static readonly module = 'demo:links';
    }
    asserts.assertEquals(
      code(() => ModuleManager.from([Upper, Lower])),
      ['DUPLICATE_MODULE_NAME', 'demo:links'],
    );
    asserts.assertEquals(
      code(() => ModuleManager.from({ Lower, Upper })),
      ['DUPLICATE_MODULE_NAME', 'demo:Links'],
    );
    asserts.assertEquals(names(ModuleManager.from({ Upper, Again: Upper })), [
      'demo:Links',
    ]);
  });

  it('refuses two events of a table that differ only in case', () => {
    class Twice extends BaseModule {
      public static readonly module = 'demo:Twice';
      public static readonly events = { Added: '', ADDED: '' };
    }
    const error = asserts.assertThrows(
      () => ModuleManager.from([Twice]),
      ModuleError,
    );
    asserts.assertEquals(missing(error), [
      'DUPLICATE_EVENT_NAME',
      'demo:Twice',
      'ADDED',
    ]);
  });

  it('still takes only the declared name where names are typed', () => {
    // Never called: only the compiler reads it.
    const typeOnly = (app: ModuleManager<typeof Cart>) => {
      // @ts-expect-error: not as declared
      app.getModule('demo:cart');
      // @ts-expect-error: not as declared
      app.on('demo:Cart:Added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

describe('modulator.ModuleManager running and idle', () => {
  it('is idle at once with nothing running', async () => {
    const app = eventful();
    app.on('demo:Tags:added', () => {});
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(app.running(), []);
    asserts.assertEquals(await app.idle(), []);
  });

  it('holds one entry per emit until its last promise settles', async () => {
    const app = eventful();
    const [a, b] = [gate(), gate()];
    app.on('demo:Tags:added', () => a.promise)
      .on('demo:Tags:added', () => {})
      .on('demo:Tags:*', () => b.promise);
    const before = Date.now();
    app.getModule('demo:Tags').add('x');
    app.getModule('demo:Tags').add('y');
    asserts.assertEquals(table(app), [
      ['demo:Tags:added', 2],
      ['demo:Tags:added', 2],
    ]);
    const { since } = app.running()[0]!;
    asserts.assert(since >= before && since <= Date.now());
    let done: unknown;
    const idle = app.idle().then((left) => done = left);
    a.open();
    await turn();
    asserts.assertEquals(table(app), [
      ['demo:Tags:added', 1],
      ['demo:Tags:added', 1],
    ]);
    asserts.assertStrictEquals(done, undefined);
    b.open();
    await idle;
    asserts.assertEquals(done, []);
    asserts.assertEquals(app.running(), []);
  });

  it('waits for an event a listener emits after an await', async () => {
    const app = eventful();
    const seen: string[] = [];
    app.on('demo:Tags:added', async () => {
      await turn();
      app.getModule('demo:Posts').add('1', 1);
    }).on('demo:Posts:added', async () => {
      await turn();
      await turn();
      seen.push('second');
    });
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(await app.idle(), []);
    asserts.assertEquals(seen, ['second']);
  });

  it('resolves at the limit with what is still running', async () => {
    const app = eventful();
    const stuck = gate();
    app.on('demo:Tags:added', () => stuck.promise);
    app.getModule('demo:Tags').add('x');
    const left = await app.idle(5);
    asserts.assertEquals(
      left.map(({ event, pending }) => [event, pending]),
      [['demo:Tags:added', 1]],
    );
    stuck.open();
    asserts.assertEquals(await app.idle(), []);
  });

  it('clears its timer when it resolves before the limit', async () => {
    const app = eventful();
    const slow = gate();
    app.on('demo:Tags:added', () => slow.promise);
    app.getModule('demo:Tags').add('x');
    const { setTimeout: set, clearTimeout: clear } = globalThis;
    const open = new Set<unknown>();
    let made = 0;
    globalThis.setTimeout = ((run: () => void, ms: number) => {
      const timer = set(run, ms);
      made++;
      open.add(timer);
      return timer;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((timer: ReturnType<typeof setTimeout>) => {
      open.delete(timer);
      clear(timer);
    }) as typeof clearTimeout;
    let idle: Promise<unknown>;
    try {
      idle = app.idle(60_000);
      slow.open();
      asserts.assertEquals(await idle, []);
    } finally {
      globalThis.setTimeout = set;
      globalThis.clearTimeout = clear;
    }
    asserts.assertStrictEquals(made, 1);
    asserts.assertEquals(open.size, 0);
  });

  it('gives copies of the table', async () => {
    const app = eventful();
    const slow = gate();
    app.on('demo:Tags:added', () => slow.promise);
    app.getModule('demo:Tags').add('x');
    const first = app.running() as unknown as {
      event: string;
      pending: number;
    }[];
    first[0]!.pending = 0;
    first[0]!.event = 'changed';
    first.length = 0;
    asserts.assertEquals(table(app), [['demo:Tags:added', 1]]);
    slow.open();
    asserts.assertEquals(await app.idle(), []);
  });

  it('drops a rejected listener after reporting it, and never rejects', async () => {
    const app = eventful();
    const slow = gate();
    const boom = new Error('boom');
    const seen: unknown[] = [];
    app.onListenerError((event, error) =>
      seen.push([event, error, app.running().length])
    ).on('demo:Tags:added', () => slow.promise);
    app.getModule('demo:Tags').add('x');
    const idle = app.idle();
    slow.fail(boom);
    asserts.assertEquals(await idle, []);
    asserts.assertEquals(seen, [['demo:Tags:added', boom, 1]]);
    asserts.assertEquals(app.running(), []);
  });

  it('shows an _emitSync run while it is awaited', async () => {
    const app = ModuleManager.from([Cart]);
    const [a, b] = [gate(), gate()];
    app.on('demo:Cart:cleared', () => a.promise)
      .on('demo:Cart:*', () => b.promise);
    const run = app.getModule('demo:Cart').clear();
    asserts.assertEquals(table(app), [['demo:Cart:cleared', 2]]);
    a.open();
    await turn();
    asserts.assertEquals(table(app), [['demo:Cart:cleared', 1]]);
    b.open();
    await run;
    asserts.assertEquals(app.running(), []);
  });

  it('drops a failed _emitSync run', async () => {
    const app = ModuleManager.from([Cart]);
    app.on('demo:Cart:cleared', thrower(new Error('boom')))
      .on('demo:Cart:cleared', () => {});
    await asserts.assertRejects(() => app.getModule('demo:Cart').clear());
    asserts.assertEquals(app.running(), []);
  });

  it('keeps one table per manager', async () => {
    const [a, b] = [eventful(), eventful()];
    const slow = gate();
    a.on('demo:Tags:added', () => slow.promise);
    a.getModule('demo:Tags').add('x');
    asserts.assertEquals(b.running(), []);
    asserts.assertEquals(await b.idle(), []);
    asserts.assertEquals(a.running().length, 1);
    slow.open();
    await a.idle();
  });

  it('keeps on and once apart, and copies listeners per emit', () => {
    const app = eventful();
    const seen: string[] = [];
    const both = () => seen.push('both');
    const late = () => seen.push('late');
    const gone = () => seen.push('gone');
    app.on('demo:Tags:added', [() => {
      app.off('demo:Tags:added', gone).on('demo:Tags:added', late);
    }, both]).once('demo:Tags:added', [both, both]).on('demo:Tags:added', [
      both,
      gone,
    ]);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen.splice(0), ['both', 'both', 'gone']);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen.splice(0), ['both', 'late']);
    app.once('demo:Tags:added', both).off('demo:Tags:added', both);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen.splice(0), ['both', 'late']);
    app.off('demo:Tags:added', both);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen, ['late']);
  });

  it('runs a once listener once when an earlier listener re-emits', () => {
    const app = eventful();
    let again = true;
    let ran = 0;
    app.on('demo:Tags:added', () => {
      if (!again) return;
      again = false;
      app.getModule('demo:Tags').add('y');
    }).once('demo:Tags:added', () => ran++);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(ran, 1);
  });
});

/** A thenable that is not a `Promise`, rejecting when `error` is given. */
const thenable = (wait: PromiseLike<unknown>, error?: Error) => ({
  then(done: (value: unknown) => void, fail: (error: unknown) => void) {
    wait.then(() => error === undefined ? done(undefined) : fail(error));
  },
});

interface MailEvents {
  sent: { to: string };
}

type PostEvents = { sent: number };

class Mail extends BaseModule<MailEvents> {
  public static readonly module = 'demo:Mail';
  public static readonly events = { sent: '' };

  public send(to: string): void {
    this._emit('sent', { to });
    // @ts-expect-error: wrong payload
    if (to === '') this._emit('sent', { to: 1 });
    // @ts-expect-error: not an event
    if (to === '') this._emit('lost', { to });
  }
}

class Post extends EventedModule<PostEvents> {
  public static readonly module = 'demo:Post';
  public static readonly events = { sent: '' };

  public send(): void {
    this._emit('sent', 1);
  }
}

describe('modulator.ModuleManager review findings', () => {
  it('arms no timer for Infinity and clamps a huge limit', async () => {
    for (const limit of [Infinity, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
      const app = eventful();
      const slow = gate();
      app.on('demo:Tags:added', () => slow.promise);
      app.getModule('demo:Tags').add('x');
      let done = false;
      const idle = app.idle(limit).then(() => done = true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      asserts.assertFalse(done, String(limit));
      slow.open();
      await idle;
    }
  });

  it('tracks a thenable and reports its rejection', async () => {
    const app = eventful();
    const slow = gate();
    const boom = new Error('boom');
    const seen: unknown[] = [];
    app.onListenerError((_event, error) => seen.push(error));
    app.on('demo:Tags:added', () => thenable(slow.promise, boom));
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(table(app), [['demo:Tags:added', 1]]);
    slow.open();
    asserts.assertEquals(await app.idle(), []);
    asserts.assertEquals(seen, [boom]);
  });

  it('waits for the handler, also after a synchronous throw', async () => {
    for (const fails of [false, true]) {
      for (const wrap of [(p: Promise<void>) => p, thenable]) {
        const app = eventful();
        const slow = gate();
        app.onListenerError(() => wrap(slow.promise) as Promise<void>);
        app.on(
          'demo:Tags:added',
          fails
            ? () => Promise.reject(new Error('x'))
            : thrower(new Error('x')),
        );
        app.getModule('demo:Tags').add('x');
        await turn();
        asserts.assertEquals(table(app), [['demo:Tags:added', 1]]);
        slow.open();
        asserts.assertEquals(await app.idle(), []);
      }
    }
  });

  it('reports a thenable handler that rejects', async () => {
    const app = eventful();
    const fault = new Error('handler');
    app.onListenerError(() =>
      thenable(Promise.resolve(), fault) as unknown as void
    ).on('demo:Tags:added', thrower(new Error('boom')));
    const log = await logged(() => app.getModule('demo:Tags').add('x'));
    asserts.assertStrictEquals(log[1]![1], fault);
  });

  it('runs a removed listener in the emit under way, once or not', () => {
    const app = eventful();
    const seen: string[] = [];
    const on = () => seen.push('on');
    const once = () => seen.push('once');
    app.once('demo:Tags:added', () => {
      app.off('demo:Tags:added', on).off('demo:Tags:added', once);
    }).on('demo:Tags:added', on).once('demo:Tags:added', once);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen.splice(0), ['on', 'once']);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(seen, []);
  });

  it('refuses a listener that is not a function and adds none', () => {
    const app = eventful();
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    let ran = 0;
    const real = () => ran++;
    for (const method of ['on', 'once', 'off'] as const) {
      for (const bad of [undefined, null, 'x', {}, [real, 1], [[real]]]) {
        asserts.assertThrows(
          () => loose[method]('demo:Tags:added', bad as unknown as () => void),
          TypeError,
          `${method}('demo:Tags:added') needs a listener function`,
        );
      }
    }
    app.getModule('demo:Tags').add('x');
    asserts.assertStrictEquals(ran, 0);
  });

  it('refuses an emit from a module with no manager', async () => {
    for (const app of [undefined, null, {}]) {
      const module = new Renamed(app as unknown as ModuleManager<never>);
      asserts.assertEquals(
        code(() => module.add()),
        ['MODULE_NOT_BUILT', 'demo:Renamed'],
      );
      const cart = new Cart(app as unknown as ModuleManager<never>);
      const error = await asserts.assertRejects(
        () => cart.clear(),
        ModuleError,
      );
      asserts.assertStrictEquals(error.code, 'MODULE_NOT_BUILT');
    }
  });

  it('takes events typed as an interface or a type', () => {
    const app = ModuleManager.from([Mail, Post]);
    const seen: unknown[] = [];
    app.on('demo:Mail:sent', ({ data }) => seen.push(data.to.toUpperCase()))
      .on('demo:Post:sent', ({ data }) => seen.push(data.toFixed()))
      .on('demo:Mail:*', ({ name, data }) => seen.push(name, data.to));
    app.getModule('demo:Mail').send('a');
    app.getModule('demo:Post').send();
    asserts.assertEquals(seen, ['A', 'demo:Mail:sent', 'a', '1']);
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: wrong payload
      app.on('demo:Mail:sent', (_: { data: number }) => {});
      // @ts-expect-error: not an event
      app.on('demo:Mail:lost', () => {});
      app.on('demo:Mail:*', ({ data }) => {
        // @ts-expect-error: a string
        const count: number = data.to;
        return count;
      });
      harness([
        stub<typeof Mail>('demo:Mail', { send: (to) => to.toUpperCase() }),
      ]).app.on('demo:Mail:sent', ({ data }) => data.to.toUpperCase());
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** 100 module classes, `big:ns:M00` to `big:ns:M99`, with 10 events each. */
type Big = {
  [I in `${Digit}${Digit}`]:
    & (abstract new (
      // deno-lint-ignore no-explicit-any
      app: any,
    ) => BaseModule<{ [K in `e${I}${Digit}`]: { id: string; of: K } }> & {
      run(count: number): I;
    })
    & { readonly module: `big:ns:M${I}` };
}[`${Digit}${Digit}`];

class Archive extends BaseModule<{ added: Date }> {
  public static readonly module = 'demo:Tags:Archive';
  public static readonly events = { added: '' };

  public add(at: Date): void {
    this._emit('added', at);
  }
}

describe('modulator.ModuleManager events at scale', () => {
  it('types the events of an application with 1,000 of them', () => {
    // Never called: only the compiler reads it.
    const typeOnly = (app: ModuleManager<Big>) => {
      app.on('big:ns:M42:e427', ({ name, data }) => {
        const full: 'big:ns:M42:e427' = name;
        const [text, of]: [string, 'e427'] = [data.id, data.of];
        return full + text + of;
      }).once('big:ns:M07:e070', [({ data }) => data.id.toUpperCase()])
        .off('big:ns:M99:e999', () => {})
        .on('big:ns:M42:*', ({ name, data }) => {
          if (name !== 'big:ns:M42:e427') return;
          const of: 'e427' = data.of;
          return of;
        });
      // @ts-expect-error: wrong payload
      app.on('big:ns:M42:e427', ({ data }: { data: number }) => data);
      // @ts-expect-error: an event of another module
      app.on('big:ns:M42:e437', () => {});
      // @ts-expect-error: not a module
      app.on('big:ns:M4:e427', () => {});
      const result: '42' = app.getModule('big:ns:M42').run(1);
      const same: '42' = app.call('big:ns:M42', 'run', 1);
      // @ts-expect-error: wrong argument
      app.call('big:ns:M42', 'run', 'x');
      type Heard = ModuleEvent<string, { of: 'e427' }>;
      const hears: Hears<{ one(event: Heard): void }, Big> = {
        one: 'big:ns:M42:e427',
      };
      const wrong: typeof hears = {
        // @ts-expect-error: the payload of another event
        one: 'big:ns:M42:e428',
      };
      return [result, same, wrong];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('tells a module from one whose name starts with its name', () => {
    const app = ModuleManager.from([Tags, Archive]);
    const seen: unknown[] = [];
    app.on('demo:Tags:added', ({ data }) => seen.push(data.toUpperCase()))
      .on('demo:Tags:Archive:added', ({ data }) => seen.push(data.getTime()))
      .on('demo:Tags:*', ({ data }) => seen.push(data.toUpperCase()));
    app.getModule('demo:Tags').add('x');
    app.getModule('demo:Tags:Archive').add(new Date(5));
    asserts.assertEquals(seen, ['X', 'X', 5]);
  });

  it('lists the event names and listeners of a set of classes', () => {
    // Never called: only the compiler reads it.
    const typeOnly = (name: keyof EventsOf<typeof Tags | typeof Silent>) => {
      const all: 'demo:Tags:added' | 'demo:Tags:*' = name;
      return all;
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('gives a loosely typed manager any name', () => {
    // Never called: only the compiler reads it.
    const typeOnly = <C extends ModuleClass>(
      app: ModuleManager<C>,
      name: string,
    ) => {
      const loose: ModuleManager<ModuleClass> = app;
      loose.getModule(name).namespace?.toUpperCase();
      loose.on(name, (first) => first).once(name, [() => {}])
        .off('demo:Tags:*', ({ name }) => name);
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Gives a test what `_emit` returns. */
class Orders extends BaseModule<{ placed: string }> {
  public static readonly module = 'demo:Orders';
  public static readonly events = { placed: '' };

  public place(id: string): Promise<void> {
    return this._emit('placed', id);
  }
}

describe('modulator.BaseModule._emit awaited', () => {
  it('starts every listener at once and resolves when all settled', async () => {
    const app = ModuleManager.from([Orders]);
    const [a, b] = [gate(), gate()];
    const started: string[] = [];
    app.on('demo:Orders:placed', () => {
      started.push('exact');
      return a.promise;
    }).on('demo:Orders:*', () => {
      started.push('all');
      return b.promise;
    });
    let done = false;
    const emit = app.getModule('demo:Orders').place('1').then(() => {
      done = true;
    });
    asserts.assertEquals(started, ['exact', 'all']);
    a.open();
    await turn();
    asserts.assertFalse(done);
    b.open();
    await emit;
    asserts.assertEquals(app.running(), []);
  });

  it('reports a failing listener, waits for the others and resolves', async () => {
    const app = ModuleManager.from([Orders]);
    const [thrown, rejected] = [new Error('thrown'), new Error('rejected')];
    const slow = gate();
    const seen: unknown[] = [];
    app.onListenerError((event, error) => seen.push([event, error]))
      .on('demo:Orders:placed', thrower(thrown))
      .on('demo:Orders:placed', () => Promise.reject(rejected))
      .on('demo:Orders:placed', () => slow.promise.then(() => seen.push('ok')));
    const emit = app.getModule('demo:Orders').place('1');
    await turn();
    slow.open();
    asserts.assertStrictEquals(await emit, undefined);
    asserts.assertEquals(seen, [
      ['demo:Orders:placed', thrown],
      ['demo:Orders:placed', rejected],
      'ok',
    ]);
  });

  it('waits for the listeners of its own emit only', async () => {
    const app = ModuleManager.from([Orders]);
    const slow = gate();
    app.on(
      'demo:Orders:placed',
      ({ data }) => data === '1' ? slow.promise : undefined,
    );
    const orders = app.getModule('demo:Orders');
    const first = orders.place('1');
    await orders.place('2');
    asserts.assertEquals(table(app), [['demo:Orders:placed', 1]]);
    slow.open();
    await first;
  });

  it('resolves with no listener', async () => {
    const app = ModuleManager.from([Orders]);
    asserts.assertStrictEquals(
      await app.getModule('demo:Orders').place('1'),
      undefined,
    );
  });

  it('leaves no unhandled rejection when not awaited', async () => {
    const app = ModuleManager.from([Orders]);
    const unhandled: unknown[] = [];
    const reported: unknown[] = [];
    const boom = new Error('boom');
    app.onListenerError((_event, error) => {
      reported.push(error);
      return Promise.reject(new Error('handler'));
    }).on('demo:Orders:placed', () => Promise.reject(boom))
      .on('demo:Orders:placed', thrower(boom));
    const detach = onUnhandledRejection((reason) => unhandled.push(reason));
    try {
      await logged(async () => {
        app.getModule('demo:Orders').place('1');
        await turn();
        await turn();
      });
    } finally {
      detach();
    }
    asserts.assertEquals(reported, [boom, boom]);
    asserts.assertEquals(unhandled, []);
  });

  it('resolves when neither the handler nor the console works', async () => {
    const app = ModuleManager.from([Orders]);
    app.onListenerError(() => Promise.reject(new Error('handler')))
      .on('demo:Orders:placed', () => Promise.reject(new Error('boom')))
      .on('demo:Orders:placed', thrower(new Error('boom')));
    const original = console.error;
    let printed = 0;
    console.error = () => {
      printed++;
      throw new Error('console');
    };
    try {
      await app.getModule('demo:Orders').place('1');
    } finally {
      console.error = original;
    }
    asserts.assertStrictEquals(printed, 4);
    asserts.assertEquals(app.running(), []);
  });
});

/** Keeps what it hears. */
class Stats extends BaseModule {
  public static readonly module = 'demo:Stats';
  public static readonly hears: Hears<Stats, typeof Cart | typeof Tags> = {
    onAdded: 'demo:Cart:added',
    audit: ['demo:Cart:*', 'demo:Tags:added'],
  };
  public readonly ids: string[] = [];
  public readonly events: ModuleEvent[] = [];

  public onAdded({ data }: ModuleEvent<'demo:Cart:added', { id: string }>) {
    this.ids.push(data.id);
  }

  public async audit(event: ModuleEvent): Promise<void> {
    this.events.push(event);
    await turn();
  }
}

/** A class that hears `rows`, whose methods `one` and `two` run `hear`. */
const hearing = (
  rows: Readonly<Record<string, string | readonly string[]>>,
  hear: (event: ModuleEvent, method: string) => unknown = () => {},
) =>
  class Ears extends BaseModule<{ rung: void }> {
    public static readonly module = 'demo:Ears';
    public static readonly events = { rung: '' };
    public static readonly hears = rows;
    public readonly field = () => {};

    public one(event: ModuleEvent): unknown {
      return hear(event, 'one');
    }

    public two(event: ModuleEvent): unknown {
      return hear(event, 'two');
    }

    public ring(): void {
      this._emit('rung');
    }

    public get getter(): () => void {
      throw new Error('read');
    }

    public _hidden(): void {}
  };

describe('modulator.ModuleManager hears', () => {
  it('calls each method with the event its listeners get', async () => {
    const app = ModuleManager.from({ Stats, Cart, Tags, Posts });
    const heard: ModuleEvent[] = [];
    const listener = (event: ModuleEvent) => {
      heard.push(event);
    };
    app.on('demo:Cart:added', listener).on('demo:Cart:cleared', listener)
      .on('demo:Tags:added', listener);
    app.getModule('demo:Cart').add('1');
    await app.getModule('demo:Cart').clear();
    app.getModule('demo:Tags').add('x');
    app.getModule('demo:Posts').add('2', 1);
    const { ids, events } = app.getModule('demo:Stats');
    asserts.assertEquals(ids, ['1']);
    asserts.assertEquals(events.map(({ name }) => name), [
      'demo:Cart:added',
      'demo:Cart:cleared',
      'demo:Tags:added',
    ]);
    events.forEach((event, i) => asserts.assertStrictEquals(event, heard[i]));
  });

  it('takes every kind of name in any case, each event once', () => {
    const cart = ['demo:Cart:added', 'demo:Cart:cleared'];
    const others = [...cart, 'demo:Links:Created'];
    for (
      const [events, expected] of [
        ['demo:Cart:added', ['demo:Cart:added']],
        ['DEMO:cart:ADDED', ['demo:Cart:added']],
        ['demo:links:created', ['demo:Links:Created']],
        ['demo:CART:*', cart],
        ['*', others],
        [['*', 'demo:Cart:*', 'demo:Cart:added', 'demo:cart:added'], others],
        ['demo:Ears:rung', ['demo:Ears:rung']],
        [['demo:EARS:*', '*'], [...others, 'demo:Ears:rung']],
        ['demo:Silent:*', []],
        [[], []],
      ] as const
    ) {
      const heard: string[] = [];
      const Ears = hearing({ one: events }, ({ name }) => heard.push(name));
      for (
        const list of [[Ears, Cart, Links, Silent], [Silent, Links, Cart, Ears]]
      ) {
        const app = ModuleManager.from<
          typeof Ears | typeof Cart | typeof Links | typeof Silent
        >(list);
        app.getModule('demo:Cart').add('1');
        app.getModule('demo:Cart').clear();
        app.getModule('demo:Links').raw('Created');
        app.getModule('demo:Ears').ring();
        asserts.assertEquals(heard.splice(0), [...expected], String(events));
      }
    }
  });

  it('runs before the listeners of `on`, and `off` does not reach it', () => {
    const heard: string[] = [];
    const Ears = hearing(
      { two: 'demo:Tags:*', one: 'demo:Tags:added' },
      (_event, method) => heard.push(method),
    );
    const app = ModuleManager.from([Ears, Tags]);
    app.on('demo:Tags:added', () => heard.push('on'));
    app.off('demo:Tags:added', app.getModule('demo:Ears').one);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(heard, ['two', 'one', 'on']);
  });

  it('builds the hearing module at its first event', async () => {
    const boom = new Error('boom');
    let builds = 0;
    let fail = true;
    class Slow extends hearing({ one: 'demo:Posts:added' }) {
      public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
        super(app);
        builds++;
        if (fail) throw boom;
      }
    }
    const app = ModuleManager.from([Slow, Posts, Tags]);
    const reported: unknown[] = [];
    app.onListenerError((event, error) => reported.push(event, error));
    app.getModule('demo:Tags').add('x');
    asserts.assertStrictEquals(builds, 0);

    const posts = app.getModule('demo:Posts');
    posts.add('1', 1);
    asserts.assertEquals(reported.splice(0), ['demo:Posts:added', boom]);
    const error = await asserts.assertRejects(() => posts.addAndWait('2'));
    asserts.assertStrictEquals(error, boom);
    asserts.assertStrictEquals(builds, 2);

    fail = false;
    posts.add('3', 1);
    posts.add('4', 1);
    asserts.assertStrictEquals(builds, 3);
    asserts.assertEquals(reported, []);
  });

  it('sends an error where the error of a listener goes', async () => {
    const boom = new Error('boom');
    for (const wrapped of [false, true]) {
      for (const hear of [thrower(boom), () => Promise.reject(boom)]) {
        const app = ModuleManager.from([
          hearing({ one: 'demo:Posts:added' }, hear),
          Posts,
        ]);
        if (wrapped) app.wrapHearers((run) => run());
        const reported: unknown[] = [];
        app.onListenerError((event, error) => reported.push(event, error));
        const posts = app.getModule('demo:Posts');
        posts.add('1', 1);
        await app.idle();
        asserts.assertEquals(reported.splice(0), ['demo:Posts:added', boom]);
        const error = await asserts.assertRejects(() => posts.addAndWait('2'));
        asserts.assertStrictEquals(error, boom);
        asserts.assertEquals(reported, []);
      }
    }
  });

  it('is waited for by idle and _emitSync, wrapped or not', async () => {
    for (const wrapped of [false, true]) {
      const slow = gate();
      let done = 0;
      const app = ModuleManager.from([
        hearing({ one: 'demo:Posts:added' }, async () => {
          await slow.promise;
          done++;
        }),
        Posts,
      ]);
      if (wrapped) app.wrapHearers((run) => run());
      app.getModule('demo:Posts').add('1', 1);
      const sync = app.getModule('demo:Posts').addAndWait('2');
      asserts.assertEquals(table(app), [
        ['demo:Posts:added', 1],
        ['demo:Posts:added', 1],
      ]);
      const idle = app.idle();
      slow.open();
      await sync;
      asserts.assertEquals(await idle, []);
      asserts.assertStrictEquals(done, 2);
    }
  });

  it('stays in the async context of the emit, or of the wrapper', async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: unknown[] = [];
    class Aware extends hearing({ one: 'demo:Posts:added' }, async () => {
      seen.push(context.getStore());
      await turn();
      seen.push(context.getStore());
    }) {
      public readonly built = seen.push(`built in ${context.getStore()}`);
    }
    const app = ModuleManager.from([Aware, Posts]);
    const posts = app.getModule('demo:Posts');
    context.run('request', () => posts.add('1', 1));
    await app.idle();
    asserts.assertEquals(seen.splice(0), [
      'built in request',
      'request',
      'request',
    ]);
    app.wrapHearers((run) => context.run('system', run));
    await context.run('request', () => posts.addAndWait('2'));
    asserts.assertEquals(seen, ['system', 'system']);
  });

  it('is inherited, calls an override, and is replaced as a whole', () => {
    const heard: string[] = [];
    const hear = ({ name }: ModuleEvent, method: string) =>
      heard.push(`${method} ${name}`);
    class Louder extends hearing(
      { one: 'demo:Tags:added', two: 'demo:Tags:added' },
      hear,
    ) {
      public override two(): void {
        heard.push('override');
      }
    }
    class Other extends Louder {
      public static override readonly hears = { one: 'demo:Cart:added' };
    }
    for (
      const [type, expected] of [
        [Louder, ['one demo:Tags:added', 'override']],
        [Other, ['one demo:Cart:added']],
      ] as const
    ) {
      const app = ModuleManager.from([type, Tags, Cart]);
      app.getModule('demo:Tags').add('x');
      app.getModule('demo:Cart').add('1');
      asserts.assertEquals(heard.splice(0), [...expected]);
    }
  });

  it('refuses a wrong row, saying which module and method it is for', () => {
    const missing = (event: string) =>
      `Module "demo:Cart" has no event "${event}"`;
    for (
      const [method, events, expected, context, reason] of [
        [
          'one',
          'demo:Nope:added',
          'MODULE_NOT_FOUND',
          { module: 'demo:Nope' },
          'No module is registered as "demo:Nope"',
        ],
        [
          'one',
          ['demo:Cart:added', 'DEMO:CART:gone'],
          'EVENT_NOT_FOUND',
          { module: 'demo:Cart', event: 'gone' },
          missing('gone'),
        ],
        [
          'one',
          'added',
          'INVALID_EVENT_NAME',
          { module: '', event: 'added' },
          '"added" is not a valid event name',
        ],
        [
          'one',
          'demo:Cart:',
          'INVALID_EVENT_NAME',
          { module: 'demo:Cart', event: 'demo:Cart:' },
          '"demo:Cart:" is not a valid event name',
        ],
        ...['nope', 'field', 'getter', '_hidden', 'constructor', 'toString']
          .map((method) =>
            [
              method,
              'demo:Cart:added',
              'METHOD_NOT_FOUND',
              { module: 'demo:Ears', method },
              `Module "demo:Ears" has no public method "${method}"`,
            ] as const
          ),
      ] as const
    ) {
      const error = asserts.assertThrows(
        () => ModuleManager.from([hearing({ [method]: events }), Cart]),
        ModuleError,
      );
      const event = typeof events === 'string' ? events : events[1];
      const message =
        `Module "demo:Ears" cannot hear "${event}" in "${method}": ${reason}`;
      asserts.assertStrictEquals(error.code, expected);
      asserts.assertStrictEquals(error.message, message);
      asserts.assertEquals(error.context, { ...context, message });
    }
    asserts.assertEquals(
      code(() => ModuleManager.from([hearing({ nope: [] })])),
      ['METHOD_NOT_FOUND', 'demo:Ears'],
    );
  });

  it('checks methods, events and payloads at compile time', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      type Added = ModuleEvent<'demo:Cart:added', { id: string }>;
      class Typed extends BaseModule<{ ticked: number }> {
        public static readonly module = 'demo:Typed';
        public static readonly events = { ticked: '' };
        public static readonly hears: Hears<
          Typed,
          typeof Cart | typeof Tags | typeof Typed
        > = {
          added: ['demo:Cart:added'],
          cart: 'demo:Cart:*',
          text: ['demo:Tags:added', 'demo:Tags:*'],
          any: ['*', 'demo:Cart:*', 'demo:Tags:added'],
          none: ['*', 'demo:Cart:cleared', 'demo:Typed:ticked'],
        };
        public added(_event: Added): void {}
        public cart(_: Added | ModuleEvent<'demo:Cart:cleared', number>) {}
        public text({ data }: { data: string }): string {
          return data;
        }
        public async any(_event: ModuleEvent): Promise<void> {}
        public none(): void {}
      }
      class Wrong extends BaseModule {
        public static readonly module = 'demo:Wrong';
        public static readonly hears: Hears<Wrong, typeof Cart | typeof Tags> =
          {
            // @ts-expect-error: a misspelt event
            any: 'demo:Cart:addded',
            // @ts-expect-error: the payload of another event
            added: 'demo:Cart:cleared',
            // @ts-expect-error: the payload of another event, in a list
            again: ['demo:Cart:added', 'demo:Tags:added'],
            // @ts-expect-error: `cleared` is an event of Cart too
            cart: 'demo:Cart:*',
            // @ts-expect-error: takes one event only
            every: '*',
            // @ts-expect-error: not a listener
            pair: '*',
          };
        public any(_event: ModuleEvent): void {}
        public added(_event: Added): void {}
        public again(_event: Added): void {}
        public cart(_event: Added): void {}
        public every(_event: Added): void {}
        public pair(_event: ModuleEvent, _more: number): void {}
      }
      class Misspelt extends BaseModule {
        public static readonly module = 'demo:Misspelt';
        public static readonly hears: Hears<Misspelt, typeof Hidden> = {
          // @ts-expect-error: not a method
          anny: '*',
        };
        public any(_event: ModuleEvent): void {}
      }
      class Hidden extends BaseModule {
        public static readonly module = 'demo:Hidden';
        // Two classes can name each other.
        public static readonly hears: Hears<Hidden, typeof Misspelt> = {
          // @ts-expect-error: not public
          _any: '*',
        };
        public _any(_event: ModuleEvent): void {}
      }
      class All extends BaseModule {
        public static readonly module = 'demo:All';
        public static readonly hears: Hears<All, never> = { any: '*' };
        public any(_event: ModuleEvent): void {}
      }
      return ModuleManager.from([Typed, Wrong, Misspelt, Hidden, All]);
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('keeps the types of the other classes beside one with a broken import', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      class Broken extends BaseModule {
        public static readonly module = 'demo:Broken';
        public static readonly hears: Hears<
          Broken,
          // @ts-expect-error: no such name, as after a wrong import path
          typeof Unresolved
        > = { any: 'demo:Gone:added' };
        public any(_event: ModuleEvent): void {}
      }
      const app = ModuleManager.from([Broken, Cart]);
      app.on('demo:Cart:added', ({ data }) => data.id.toUpperCase());
      // @ts-expect-error: names are still checked
      return app.getModule('demo:Carts');
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

describe('modulator.ModuleManager.wrapHearers', () => {
  it('runs hearers, not listeners, through the last wrapper set', () => {
    const seen: string[] = [];
    const Ears = hearing(
      { one: 'demo:Tags:added', two: 'demo:Tags:*' },
      (_event, method) => seen.push(method),
    );
    const app = ModuleManager.from([Ears, Tags]);
    app.on('demo:Tags:added', () => seen.push('on'));
    const add = () => {
      app.getModule('demo:Tags').add('x');
      return seen.splice(0);
    };
    const wrap = (name: string) => (run: () => Promise<void>) => {
      seen.push(name);
      return run();
    };
    asserts.assertEquals(add(), ['one', 'two', 'on']);
    asserts.assertStrictEquals(app.wrapHearers(wrap('first')), app);
    asserts.assertEquals(add(), ['first', 'one', 'first', 'two', 'on']);
    app.wrapHearers(wrap('second'));
    asserts.assertEquals(add(), ['second', 'one', 'second', 'two', 'on']);
    app.wrapHearers(() => Promise.resolve());
    asserts.assertEquals(add(), ['on']);
  });

  it('gives the wrapper the error of a hearer as a rejection', async () => {
    const boom = new Error('boom');
    const app = ModuleManager.from([
      hearing({ one: 'demo:Tags:added' }, thrower(boom)),
      Tags,
    ]);
    const caught: unknown[] = [];
    app.onListenerError(() => caught.push('reported'));
    app.wrapHearers((run) => run().catch((error) => void caught.push(error)));
    app.getModule('demo:Tags').add('x');
    await app.idle();
    asserts.assertEquals(caught, [boom]);
  });

  it('counts an emit as running until the wrapper settles', async () => {
    const after = gate();
    const app = ModuleManager.from([hearing({ one: 'demo:Tags:added' }), Tags]);
    app.getModule('demo:Tags').add('x');
    asserts.assertEquals(table(app), []);
    app.wrapHearers((run) => run().then(() => after.promise));
    app.getModule('demo:Tags').add('x');
    await turn();
    asserts.assertEquals(table(app), [['demo:Tags:added', 1]]);
    after.open();
    asserts.assertEquals(await app.idle(), []);
  });
});
