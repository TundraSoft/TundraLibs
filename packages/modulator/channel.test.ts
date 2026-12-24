import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { moduleEvents } from './channel.ts';

class Notes extends BaseModule<{ added: (id: string, size: number) => void }> {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';

  public add(id: string, size: number): void {
    this._emit('added', id, size);
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', id, 0);
  }
}

class Tags extends BaseModule<{ added: (tag: string) => void }> {
  public readonly namespace = 'demo';
  public readonly name = 'Tags';

  public add(tag: string): void {
    this._emit('added', tag);
  }
}

const events = moduleEvents<Notes | Tags>();

describe('modulator.moduleEvents', () => {
  it('delivers a full name from every instance, with its arguments', () => {
    const seen: [string, number][] = [];
    const listener = (id: string, size: number) => seen.push([id, size]);
    events.on('demo:Notes:added', listener);
    new Notes().add('1', 5);
    new Notes().add('2', 6);
    events.off('demo:Notes:added', listener);
    new Notes().add('3', 7);
    asserts.assertEquals(seen, [['1', 5], ['2', 6]]);
  });

  it('keeps the same short name of two modules apart', () => {
    const tags: string[] = [];
    const listener = (tag: string) => tags.push(tag);
    events.once('demo:Tags:added', listener);
    new Notes().add('note', 1);
    new Tags().add('tag');
    new Tags().add('again');
    asserts.assertEquals(tags, ['tag']);
  });

  it('accepts any name without a type argument', () => {
    const seen: unknown[] = [];
    const listener = (tag: unknown) => seen.push(tag);
    moduleEvents().on('demo:Tags:added', listener);
    new Tags().add('x');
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
    await new Notes().addAndWait('1');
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
    new Notes().add('1', 1);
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
      // @ts-expect-error: the instance has no `on`
      new Notes().on('added', () => {});
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});
