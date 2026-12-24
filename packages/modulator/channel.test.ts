import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import type { EventCallback } from '@tundralibs/utils';
import { BaseModule } from './BaseModule.ts';
import { moduleEvents } from './channel.ts';
import { ModuleManager } from './ModuleManager.ts';

class Notes extends BaseModule<{ added: (id: string, size: number) => void }> {
  public readonly name = 'demo:Notes';

  public add(id: string, size: number): void {
    this._emit('added', id, size);
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', id, 0);
  }
}

class Tags extends BaseModule<{ added: (tag: string) => void }> {
  public readonly name = 'demo:Tags';

  public add(tag: string): void {
    this._emit('added', tag);
  }
}

class Invoices extends BaseModule<{ paid: (amount: number) => void }> {
  public readonly name = 'brevily:billing:Invoices';

  public pay(amount: number): void {
    this._emit('paid', amount);
  }
}

class Bare extends BaseModule<{ added: () => void; 'a:b': () => void }> {
  public readonly name = 'Notes';

  public add(): void {
    this._emit('added');
  }

  public typo(): void {
    // @ts-expect-error: an event name with a colon
    this._emit('a:b');
  }
}

/** An app's own base class between `BaseModule` and its modules. */
abstract class AppModule<
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> extends BaseModule<E> {}

class Posts extends AppModule<{ added: (id: string, size: number) => void }> {
  public readonly name = 'app:Posts';

  public add(id: string, size: number): void {
    this._emit('added', id, size);
  }

  public typos(): void {
    // @ts-expect-error: not an event of Posts
    this._emit('addded', '1', 1);
    // @ts-expect-error: wrong argument
    this._emit('added', 1, 1);
  }
}

const app = new ModuleManager({});
const events = moduleEvents<Notes | Tags>();

describe('modulator.moduleEvents', () => {
  it('delivers a full name from every instance, with its arguments', () => {
    const seen: [string, number][] = [];
    const listener = (id: string, size: number) => seen.push([id, size]);
    events.on('demo:Notes:added', listener);
    new Notes(app).add('1', 5);
    new Notes(app).add('2', 6);
    events.off('demo:Notes:added', listener);
    new Notes(app).add('3', 7);
    asserts.assertEquals(seen, [['1', 5], ['2', 6]]);
  });

  it('keeps the same short name of two modules apart', () => {
    const tags: string[] = [];
    const listener = (tag: string) => tags.push(tag);
    events.once('demo:Tags:added', listener);
    new Notes(app).add('note', 1);
    new Tags(app).add('tag');
    new Tags(app).add('again');
    asserts.assertEquals(tags, ['tag']);
  });

  it('publishes a deep namespace under the whole name', () => {
    const seen: number[] = [];
    const listener = (amount: number) => seen.push(amount);
    const billing = moduleEvents<Invoices>();
    billing.on('brevily:billing:Invoices:paid', listener);
    new Invoices(app).pay(3);
    billing.off('brevily:billing:Invoices:paid', listener);
    asserts.assertEquals(seen, [3]);
  });

  it('publishes a module without a namespace as name:event', () => {
    let count = 0;
    const listener = () => count++;
    moduleEvents<Bare>().on('Notes:added', listener);
    new Bare(app).add();
    moduleEvents<Bare>().off('Notes:added', listener);
    asserts.assertStrictEquals(count, 1);
  });

  it('keeps the typing through an application base class', () => {
    const posts = moduleEvents<Posts>();
    const seen: [string, number][] = [];
    const listener = (id: string, size: number) => seen.push([id, size]);
    posts.on('app:Posts:added', listener);
    new Posts(app).add('1', 2);
    posts.off('app:Posts:added', listener);
    asserts.assertEquals(seen, [['1', 2]]);
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: a misspelt full name
      posts.on('app:Posts:addded', () => {});
      // @ts-expect-error: wrong listener argument
      posts.on('app:Posts:added', (_id: number) => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });

  it('accepts any name without a type argument', () => {
    const seen: unknown[] = [];
    const listener = (tag: unknown) => seen.push(tag);
    moduleEvents().on('demo:Tags:added', listener);
    new Tags(app).add('x');
    moduleEvents().off('demo:Tags:added', listener);
    asserts.assertEquals(seen, ['x']);
  });

  it('awaits an async listener under _emitSync', async () => {
    let done = false;
    const listener = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      done = true;
    };
    events.on('demo:Notes:added', listener);
    await new Notes(app).addAndWait('1');
    events.off('demo:Notes:added', listener);
    asserts.assert(done);
  });

  it('removes only the listener given to off', () => {
    const seen: string[] = [];
    const a = (id: string) => seen.push(`a${id}`);
    const b = (id: string) => seen.push(`b${id}`);
    events.on('demo:Notes:added', a).on('demo:Notes:added', b);
    events.off('demo:Notes:added', b);
    asserts.assertThrows(
      // @ts-expect-error: no listener
      () => events.off('demo:Notes:added'),
      TypeError,
    );
    new Notes(app).add('1', 1);
    events.off('demo:Notes:added', a);
    asserts.assertEquals(seen, ['a1']);
  });

  it('hands out no way to publish', () => {
    const listener = () => {};
    const chained = moduleEvents().on('any', listener);
    moduleEvents().off('any', listener);
    for (const key of ['publish', '_emit', '_emitRaw', '_emitSync']) {
      asserts.assertFalse(key in chained);
    }
  });

  it('rejects wrong names and listeners at compile time', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      // @ts-expect-error: a short name
      events.on('added', () => {});
      // @ts-expect-error: a misspelt full name
      events.on('demo:Notes:addded', () => {});
      // @ts-expect-error: a module not in the type argument
      moduleEvents<Notes>().on('demo:Tags:added', () => {});
      // @ts-expect-error: wrong listener argument
      events.on('demo:Notes:added', (_id: number) => {});
      // @ts-expect-error: no listener, on a chained call
      events.on('demo:Notes:added', () => {}).off('demo:Notes:added');
      // @ts-expect-error: a colon event is not on the channel
      moduleEvents<Bare>().on('Notes:a:b', () => {});
      // @ts-expect-error: the instance has no `on`
      new Notes(app).on('added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});
