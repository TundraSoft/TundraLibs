import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from '../BaseModule.ts';
import { ModuleError } from '../errors/mod.ts';
import type { ModuleManager } from '../ModuleManager.ts';
import type { ModuleClass, ModuleEvent } from '../types/mod.ts';
import { type Harness, harness, stub } from './mod.ts';

class Quota extends BaseModule<{ refused: number }> {
  public static readonly module = 'demo:Quota';
  public static readonly events = { refused: '' };

  public allows(_count: number): boolean {
    this._emit('refused', _count);
    return false;
  }

  public limit(): number {
    return 1;
  }
}

class Notes extends BaseModule<{ added: { id: string; text: string } }> {
  public static readonly module = 'demo:Notes';
  public static readonly events = { added: '' };
  declare protected readonly _app: ModuleManager<typeof Quota>;

  public add(id: string, text: string): boolean {
    if (!this._app.getModule('demo:Quota').allows(1)) return false;
    this._emit('added', { id, text });
    return true;
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', { id, text: '' });
  }
}

const roomy = () => stub<typeof Quota>('demo:Quota', { allows: () => true });

const added = (id: string, text: string) => ['demo:Notes:added', { id, text }];

/** What `h` recorded, without the times. */
const recorded = (h: { readonly events: readonly ModuleEvent[] }) =>
  h.events.map(({ name, data }) => [name, data]);

describe('modulator.testing.harness', () => {
  it('runs a real module against a stand-in and records its events', () => {
    const h = harness([Notes, roomy()]);
    asserts.assert(h.app.getModule('demo:Notes').add('1', 'bread'));
    asserts.assertEquals(recorded(h), [added('1', 'bread')]);
  });

  it('shares no module and no event between two harnesses', () => {
    const list = [Notes, roomy()];
    const [a, b] = [harness(list), harness(list)];
    asserts.assertNotStrictEquals(
      a.app.getModule('demo:Notes'),
      b.app.getModule('demo:Notes'),
    );
    asserts.assertNotStrictEquals(
      a.app.getModule('demo:Quota'),
      b.app.getModule('demo:Quota'),
    );
    a.app.getModule('demo:Notes').add('1', 'a');
    asserts.assertEquals(recorded(a), [added('1', 'a')]);
    asserts.assertEquals(recorded(b), []);
  });

  it('records the events of every module in order, before listeners', () => {
    const h = harness([Notes, Quota]);
    const seen: number[] = [];
    h.app.on('demo:Quota:refused', () => seen.push(h.events.length));
    h.app.getModule('demo:Notes').add('1', 'a');
    h.app.call('demo:Quota', 'allows', 2);
    asserts.assertEquals(recorded(h), [
      ['demo:Quota:refused', 1],
      ['demo:Quota:refused', 2],
    ]);
    asserts.assertEquals(seen, [1, 2]);
  });

  it('records the object listeners get', () => {
    const h = harness([Quota]);
    const heard: unknown[] = [];
    h.app.on('demo:Quota:refused', (event) => heard.push(event));
    h.app.call('demo:Quota', 'allows', 2);
    asserts.assertStrictEquals(heard.length, 1);
    asserts.assertStrictEquals(h.events[0], heard[0]);
  });

  it('records an event whose listener throws', async () => {
    const h = harness([Notes, roomy()]);
    h.app.on('demo:Notes:added', () => {
      throw new Error('boom');
    });
    const original = console.error;
    console.error = () => {};
    try {
      h.app.getModule('demo:Notes').add('1', 'a');
    } finally {
      console.error = original;
    }
    await asserts.assertRejects(
      () => h.app.getModule('demo:Notes').addAndWait('2'),
      Error,
      'boom',
    );
    asserts.assertEquals(recorded(h), [added('1', 'a'), added('2', '')]);
  });

  it('records _emitSync with no subscriber', async () => {
    const h = harness([Notes]);
    await h.app.getModule('demo:Notes').addAndWait('1');
    asserts.assertEquals(recorded(h), [added('1', '')]);
  });
});

describe('modulator.testing.harness emit', () => {
  it('has the module emit, building it, and waits for listeners', async () => {
    const h = harness([Notes, roomy()]);
    const heard: unknown[] = [];
    h.app.on('demo:Notes:added', async ({ data }) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      heard.push(data.id, data.text);
    }).on('demo:Notes:*', ({ name }) => heard.push(name));
    const emit = h.emit('demo:Notes:added', { id: '1', text: 'bread' });
    asserts.assertEquals(recorded(h), [added('1', 'bread')]);
    await emit;
    asserts.assertEquals(heard, ['demo:Notes:added', '1', 'bread']);
  });

  it('has a stand-in emit an event it was given, under its name', async () => {
    const h = harness([stub<typeof Quota>('demo:Quota', {}, ['refused'])]);
    const heard: number[] = [];
    h.app.on('demo:Quota:refused', ({ data }) => heard.push(data));
    await h.emit('demo:Quota:refused', 3);
    asserts.assertEquals(heard, [3]);
    asserts.assertEquals(recorded(h), [['demo:Quota:refused', 3]]);
  });

  it('goes through an _emit the module overrides', async () => {
    class Loud extends Notes {
      protected override _emit(
        _event: unknown,
        data: { id: string; text: string },
      ): Promise<void> {
        return super._emit('added', { ...data, text: 'loud' });
      }
    }
    const h = harness([Loud]);
    await h.emit('demo:Notes:added', { id: '1', text: 'quiet' });
    asserts.assertEquals(recorded(h), [added('1', 'loud')]);
  });

  it('reports a failing listener and resolves', async () => {
    const h = harness([Notes]);
    const boom = new Error('boom');
    const seen: unknown[] = [];
    h.app.onListenerError((_event, error) => seen.push(error))
      .on('demo:Notes:added', () => Promise.reject(boom));
    await h.emit('demo:Notes:added', { id: '1', text: '' });
    asserts.assertEquals(seen, [boom]);
  });

  it('takes a name in any case and records the declared one', async () => {
    const h: Harness<ModuleClass> = harness([Notes]);
    await h.emit('DEMO:NOTES:ADDED', { id: '1', text: '' });
    asserts.assertEquals(recorded(h), [added('1', '')]);
  });

  it('refuses a name no module can emit', () => {
    const h: Harness<ModuleClass> = harness([Notes]);
    for (
      const [name, expected] of [
        ['added', 'INVALID_EVENT_NAME'],
        ['demo:Notes:*', 'INVALID_EVENT_NAME'],
        ['demo:Notes:', 'INVALID_EVENT_NAME'],
        ['demo:Nope:added', 'MODULE_NOT_FOUND'],
        ['demo:Notes:gone', 'EVENT_NOT_FOUND'],
      ] as const
    ) {
      const error = asserts.assertThrows(() => h.emit(name), ModuleError);
      asserts.assertStrictEquals(error.code, expected, name);
    }
    asserts.assertEquals(recorded(h), []);
  });

  it('is typed as the events of its modules, or takes any when loose', () => {
    // Never called: only the compiler reads it.
    const typeOnly = (loose: Harness<ModuleClass>, name: string) => {
      const h = harness([Notes, Quota]);
      // @ts-expect-error: misspelt
      h.emit('demo:Notes:addded', { id: '1', text: 'a' });
      // @ts-expect-error: wrong payload
      h.emit('demo:Notes:added', { id: 1, text: 'a' });
      // @ts-expect-error: missing payload
      h.emit('demo:Notes:added');
      // @ts-expect-error: nothing emits the catch-all
      h.emit('demo:Notes:*', { id: '1', text: 'a' });
      return [loose.emit(name), loose.emit(name, 1)];
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});

describe('modulator.testing.stub', () => {
  it('gives its methods the stand-in as `this`', () => {
    const h = harness([
      stub<typeof Quota>('demo:Quota', {
        limit: () => 3,
        allows(count) {
          return this.name === 'demo:Quota' && count < this.limit();
        },
      }),
    ]);
    asserts.assert(h.app.getModule('demo:Quota').allows(2));
    asserts.assertFalse(h.app.call('demo:Quota', 'allows', 3));
  });

  it('does not have a method it was not given', () => {
    const h = harness([roomy()]);
    const error = asserts.assertThrows(
      () => h.app.call('demo:Quota', 'limit'),
      ModuleError,
    );
    asserts.assertStrictEquals(error.code, 'METHOD_NOT_FOUND');
    asserts.assertThrows(
      () => h.app.getModule('demo:Quota').limit(),
      TypeError,
    );
  });

  it('has no event it was not given', () => {
    const h = harness([roomy()]);
    for (
      const action of [
        () => h.app.on('demo:Quota:refused', () => {}),
        () => h.emit('demo:Quota:refused', 1),
      ]
    ) {
      const error = asserts.assertThrows(action, ModuleError);
      asserts.assertStrictEquals(error.code, 'EVENT_NOT_FOUND');
    }
  });

  it('is a duplicate beside the class it stands in for', () => {
    const error = asserts.assertThrows(
      () => harness([Quota, roomy()]),
      ModuleError,
    );
    asserts.assertStrictEquals(error.code, 'DUPLICATE_MODULE_NAME');
  });

  it('is typed against the class it stands in for', () => {
    // Never called: only the compiler reads it.
    const typeOnly = () => {
      const h = harness([Notes, roomy()]);
      const allowed: boolean = h.app.call('demo:Quota', 'allows', 1);
      h.app.on('demo:Quota:refused', ({ data }: { data: number }) => data);
      // @ts-expect-error: not the name of Quota
      stub<typeof Quota>('demo:Quot', {});
      // @ts-expect-error: a misspelt method
      stub<typeof Quota>('demo:Quota', { alows: () => true });
      // @ts-expect-error: wrong argument
      stub<typeof Quota>('demo:Quota', { allows: (_count: string) => true });
      // @ts-expect-error: wrong return type
      stub<typeof Quota>('demo:Quota', { allows: () => 'yes' });
      // @ts-expect-error: not an event of Quota
      stub<typeof Quota>('demo:Quota', {}, ['refusd']);
      // @ts-expect-error: `*` is not an event
      stub<typeof Quota>('demo:Quota', {}, ['*']);
      // @ts-expect-error: no class given
      stub('demo:Quota', {});
      // @ts-expect-error: not in this harness
      h.app.getModule('demo:Nope');
      // @ts-expect-error: not a method of Quota
      h.app.call('demo:Quota', 'alows');
      return allowed;
    };
    asserts.assertStrictEquals(typeof typeOnly, 'function');
  });
});
