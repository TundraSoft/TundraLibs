import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { ModuleError } from './errors/mod.ts';
import { ModuleManager } from './ModuleManager.ts';
import type { ModulesOf } from './types/mod.ts';

let built = 0;

/** An app's own base class: its methods are public methods of each module. */
abstract class AppModule extends BaseModule {
  public shared(): string {
    return `shared by ${this.name}`;
  }
}

class Notes extends AppModule {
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
  public readonly name = 'demo:Quota';

  public allows(): boolean {
    return this._app.getModule('demo:Notes').count() < 1;
  }
}

const modules = { 'demo:Notes': Notes, 'demo:Quota': Quota };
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
    class Ping extends BaseModule {
      public readonly name = 'test:Ping';
      public readonly other = this._app.getModule('test:Pong');
    }
    class Pong extends BaseModule {
      public readonly name = 'test:Pong';
      public readonly other = this._app.getModule('test:Ping');
    }
    class Self extends BaseModule {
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
      const all: ModulesOf<typeof modules>['name'][] = [
        'demo:Notes',
        'demo:Quota',
      ];
      // @ts-expect-error: not a module of the map
      all.push('demo:Nope');
      return [count, text];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});
