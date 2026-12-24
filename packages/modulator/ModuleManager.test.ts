import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { EventCallback } from '@tundralibs/utils';
import { BaseModule } from './BaseModule.ts';
import { ModuleError } from './errors/mod.ts';
import { ModuleManager } from './ModuleManager.ts';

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
  declare protected readonly _app: App;
  public readonly name = 'demo:Notes';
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
  declare protected readonly _app: App;
  public readonly name = 'demo:Quota';

  public allows(): boolean {
    return this._app.getModule('demo:Notes').count() < 1;
  }
}

const modules = { 'demo:Notes': Notes, 'demo:Quota': Quota };
type App = ModuleManager<typeof modules>;
const manager = () => new ModuleManager(modules);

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

  it('refuses a name with an empty part at construction', () => {
    for (const name of ['', ':Notes', 'Notes:', 'a::b']) {
      // A computed key is only a `string` to the compiler.
      asserts.assertEquals(
        code(() => new ModuleManager({ [name]: Quota })),
        ['INVALID_MODULE_NAME', name],
      );
    }
  });

  it('refuses a key that is not the name of its class', () => {
    // @ts-expect-error: the key is not the class's name
    const app = new ModuleManager({ 'demo:Other': Quota });
    for (let i = 0; i < 2; i++) {
      const error = asserts.assertThrows(
        () => app.getModule('demo:Other'),
        ModuleError,
        'declares the name "demo:Quota"',
      );
      asserts.assertStrictEquals(error.code, 'MODULE_NAME_MISMATCH');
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
  });

  it('narrows a string to a registered name', () => {
    const app = manager();
    const name: string = 'demo:Notes';
    asserts.assert(app.hasModule(name));
    asserts.assertStrictEquals(app.getModule(name).name, name);
  });

  it('keeps the map it was given', () => {
    const map = { 'demo:Quota': Quota };
    const app = new ModuleManager(map);
    Reflect.deleteProperty(map, 'demo:Quota');
    asserts.assert(app.hasModule('demo:Quota'));
  });

  it('passes on a constructor error and builds again next time', () => {
    const boom = new Error('boom');
    let fail = true;
    class Flaky extends BaseModule {
      public readonly name = 'demo:Flaky';
      private readonly __check = (() => {
        if (fail) throw boom;
      })();
    }
    const app = new ModuleManager({ 'demo:Flaky': Flaky });
    asserts.assertStrictEquals(
      asserts.assertThrows(() => app.getModule('demo:Flaky')),
      boom,
    );
    fail = false;
    asserts.assertInstanceOf(app.getModule('demo:Flaky'), Flaky);
  });

  it('refuses modules that ask for each other while being built', () => {
    class Ping extends Loose {
      public readonly name = 'test:Ping';
      public readonly other = this._app.getModule('test:Pong');
    }
    class Pong extends Loose {
      public readonly name = 'test:Pong';
      public readonly other = this._app.getModule('test:Ping');
    }
    class Self extends Loose {
      public readonly name = 'test:Self';
      public readonly other = this._app.getModule('test:Self');
    }
    const app = new ModuleManager({
      'test:Ping': Ping,
      'test:Pong': Pong,
      'test:Self': Self,
    });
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

class Posts extends BaseModule<
  { added: (id: string, size: number) => void; 'a:b': () => void }
> {
  public readonly name = 'demo:Posts';

  public add(id: string, size: number): void {
    this._emit('added', id, size);
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', id, 0);
  }

  public typos(): void {
    // @ts-expect-error: not an event of Posts
    this._emit('addded', '1', 1);
    // @ts-expect-error: wrong argument
    this._emit('added', 1, 1);
    // @ts-expect-error: an event name with a colon
    this._emit('a:b');
  }
}

class Tags extends BaseModule<{ added: (tag: string) => void }> {
  public readonly name = 'demo:Tags';

  public add(tag: string): void {
    this._emit('added', tag);
  }
}

/** An app's own base class between `BaseModule` and its modules. */
abstract class EventedModule<
  E extends Record<string, EventCallback> = Record<never, never>,
> extends BaseModule<E> {}

class Invoices extends EventedModule<{ paid: (amount: number) => void }> {
  public readonly name = 'brevily:billing:Invoices';

  public pay(amount: number): void {
    this._emit('paid', amount);
  }
}

class Bare extends BaseModule<{ added: () => void }> {
  public readonly name = 'Bare';

  public add(): void {
    this._emit('added');
  }
}

const eventful = () =>
  new ModuleManager({
    'demo:Posts': Posts,
    'demo:Tags': Tags,
    'brevily:billing:Invoices': Invoices,
    Bare,
  });

describe('modulator.ModuleManager events', () => {
  it('delivers the first event to a listener added before the build', () => {
    const app = eventful();
    const seen: [string, number][] = [];
    app.on('demo:Posts:added', (id, size) => seen.push([id, size]));
    app.getModule('demo:Posts').add('1', 5);
    asserts.assertEquals(seen, [['1', 5]]);
  });

  it('keeps the events of two managers apart', () => {
    const [a, b] = [eventful(), eventful()];
    const heard: string[] = [];
    a.on('demo:Tags:added', (tag) => heard.push(`a ${tag}`));
    b.on('demo:Tags:added', (tag) => heard.push(`b ${tag}`));
    a.getModule('demo:Tags').add('x');
    asserts.assertEquals(heard, ['a x']);
  });

  it('keeps the same short name of two modules apart', () => {
    const app = eventful();
    const tags: string[] = [];
    app.once('demo:Tags:added', (tag) => tags.push(tag));
    app.getModule('demo:Posts').add('post', 1);
    app.getModule('demo:Tags').add('tag');
    app.getModule('demo:Tags').add('again');
    asserts.assertEquals(tags, ['tag']);
  });

  it('emits a deep namespace and no namespace under the whole name', () => {
    const app = eventful();
    const seen: unknown[] = [];
    app.on('brevily:billing:Invoices:paid', (amount) => seen.push(amount))
      .on('Bare:added', () => seen.push('bare'));
    app.getModule('brevily:billing:Invoices').pay(3);
    app.getModule('Bare').add();
    asserts.assertEquals(seen, [3, 'bare']);
  });

  it('removes only the listener given to off', () => {
    const app = eventful();
    const seen: string[] = [];
    const a = (id: string) => seen.push(`a${id}`);
    const b = (id: string) => seen.push(`b${id}`);
    const c = (id: string) => seen.push(`c${id}`);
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
    loose.on('demo:Tags:added', (tag: unknown) => seen.push(tag));
    loose.on('anything:at:all', () => {});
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
      // @ts-expect-error: wrong listener argument
      app.on('demo:Posts:added', (_id: number) => {});
      // @ts-expect-error: wrong listener argument
      app.once('demo:Tags:added', (_tag: number) => {});
      // @ts-expect-error: wrong listener argument
      app.off('brevily:billing:Invoices:paid', (_amount: string) => {});
      // @ts-expect-error: no listener, on a chained call
      app.on('Bare:added', () => {}).off('Bare:added');
      // @ts-expect-error: a module of another map
      manager().on('demo:Tags:added', () => {});
      // @ts-expect-error: the module has no `on`
      app.getModule('demo:Tags').on('added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

/** Emits what it is given, past the types. */
class Forger extends BaseModule<{ added: () => void }> {
  public readonly name = 'demo:Forger';

  public raw(event: unknown): void {
    this._emit(event as 'added');
  }

  public rawAndWait(event: unknown): Promise<this> {
    return this._emitSync(event as 'added');
  }
}

/** Its `name` can change after it is built. */
class Renamed extends BaseModule<{ added: () => void }> {
  public called = 'demo:Renamed';

  public get name(): 'demo:Renamed' {
    return this.called as 'demo:Renamed';
  }

  public add(): void {
    this._emit('added');
  }
}

class Early extends BaseModule<{ added: () => void }> {
  public readonly name = 'demo:Early';

  public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
    super(app);
    this._emit('added');
  }
}

class Silent extends BaseModule {
  public readonly name = 'demo:Silent';

  public attempts(): void {
    // @ts-expect-error: no declared events
    this._emit('added');
    // @ts-expect-error: no declared events
    this._emitSync('added');
    // @ts-expect-error: this base has not narrowed `_app`
    this._app.getModule('demo:Tags');
    // @ts-expect-error: this base has not narrowed `_app`
    this._app.call('demo:Tags', 'add', 'x');
  }
}

/** The narrowed form of what `Silent` cannot do. */
abstract class Narrowed extends BaseModule {
  declare protected readonly _app: NarrowApp;
}
class Reader extends Narrowed {
  public readonly name = 'demo:Reader';

  public read(): void {
    this._app.getModule('demo:Tags').add('x');
    this._app.call('demo:Tags', 'add', 'y');
  }
}
const narrow = { 'demo:Reader': Reader, 'demo:Tags': Tags };
type NarrowApp = ModuleManager<typeof narrow>;

describe('modulator.ModuleManager strictness', () => {
  it('lets a module without events be subscribed to under no name', () => {
    const app = new ModuleManager({
      'demo:Silent': Silent,
      'demo:Tags': Tags,
    });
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

  it('reaches other modules once `_app` is narrowed', () => {
    const app: NarrowApp = new ModuleManager(narrow);
    const seen: string[] = [];
    app.on('demo:Tags:added', (tag) => seen.push(tag));
    app.getModule('demo:Reader').read();
    asserts.assertEquals(seen, ['x', 'y']);
  });

  it('refuses all but a bare event name and publishes nothing', async () => {
    const app = new ModuleManager({
      'demo:Forger': Forger,
      'demo:Posts': Posts,
    });
    const heard: unknown[] = [];
    const forger = app.getModule('demo:Forger');
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    for (
      const full of [
        'demo:Posts:added',
        'demo:Forger:Other:added',
        'demo:Forger:',
        'demo:Forger:123',
      ]
    ) loose.on(full, () => heard.push(full));
    for (const event of ['Other:added', ':added', '', 123, undefined, null]) {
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

  it('emits under the name it built the module under', () => {
    const app = new ModuleManager({
      'demo:Renamed': Renamed,
      'demo:Posts': Posts,
    });
    const module = app.getModule('demo:Renamed');
    const heard: string[] = [];
    app.on('demo:Renamed:added', () => heard.push('own'));
    // deno-lint-ignore no-explicit-any
    const loose: ModuleManager<any> = app;
    loose.on('demo:Posts:added', () => heard.push('posts'));
    module.called = 'demo:Posts';
    module.add();
    asserts.assertEquals(heard, ['own']);
  });

  it('refuses an emit from a constructor or an unbuilt module', () => {
    const app = new ModuleManager({ 'demo:Early': Early });
    const heard: unknown[] = [];
    app.on('demo:Early:added', () => heard.push('early'));
    asserts.assertEquals(
      code(() => app.getModule('demo:Early')),
      ['MODULE_NOT_BUILT', 'demo:Early'],
    );
    const own = new ModuleManager({ 'demo:Renamed': Renamed });
    own.on('demo:Renamed:added', () => heard.push('by hand'));
    asserts.assertEquals(
      code(() => new Renamed(own).add()),
      ['MODULE_NOT_BUILT', 'demo:Renamed'],
    );
    asserts.assertEquals(heard, []);
  });
});
