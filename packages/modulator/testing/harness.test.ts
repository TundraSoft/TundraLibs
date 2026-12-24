import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from '../BaseModule.ts';
import { ModuleError } from '../errors/mod.ts';
import type { ModuleManager } from '../ModuleManager.ts';
import { harness, stub } from './mod.ts';

class Quota extends BaseModule<{ refused: (count: number) => void }> {
  public static readonly module = 'demo:Quota';

  public allows(_count: number): boolean {
    this._emit('refused', _count);
    return false;
  }

  public limit(): number {
    return 1;
  }
}

class Notes extends BaseModule<{ added: (id: string, text: string) => void }> {
  public static readonly module = 'demo:Notes';
  declare protected readonly _app: ModuleManager<typeof Quota>;

  public add(id: string, text: string): boolean {
    if (!this._app.getModule('demo:Quota').allows(1)) return false;
    this._emit('added', id, text);
    return true;
  }

  public addAndWait(id: string): Promise<this> {
    return this._emitSync('added', id, '');
  }
}

const roomy = () => stub<typeof Quota>('demo:Quota', { allows: () => true });

const added = (id: string, text: string) => ({
  name: 'demo:Notes:added',
  args: [id, text],
});

describe('modulator.testing.harness', () => {
  it('runs a real module against a stand-in and records its events', () => {
    const h = harness([Notes, roomy()]);
    asserts.assert(h.app.getModule('demo:Notes').add('1', 'bread'));
    asserts.assertEquals(h.events, [added('1', 'bread')]);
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
    asserts.assertEquals(a.events, [added('1', 'a')]);
    asserts.assertEquals(b.events, []);
  });

  it('records the events of every module in order, before listeners', () => {
    const h = harness([Notes, Quota]);
    const seen: number[] = [];
    h.app.on('demo:Quota:refused', () => seen.push(h.events.length));
    h.app.getModule('demo:Notes').add('1', 'a');
    h.app.call('demo:Quota', 'allows', 2);
    asserts.assertEquals(h.events, [
      { name: 'demo:Quota:refused', args: [1] },
      { name: 'demo:Quota:refused', args: [2] },
    ]);
    asserts.assertEquals(seen, [1, 2]);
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
    asserts.assertEquals(h.events, [added('1', 'a'), added('2', '')]);
  });

  it('records _emitSync with no subscriber', async () => {
    const h = harness([Notes]);
    await h.app.getModule('demo:Notes').addAndWait('1');
    asserts.assertEquals(h.events, [added('1', '')]);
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
      h.app.on('demo:Quota:refused', (count: number) => count);
      // @ts-expect-error: not the name of Quota
      stub<typeof Quota>('demo:Quot', {});
      // @ts-expect-error: a misspelt method
      stub<typeof Quota>('demo:Quota', { alows: () => true });
      // @ts-expect-error: wrong argument
      stub<typeof Quota>('demo:Quota', { allows: (_count: string) => true });
      // @ts-expect-error: wrong return type
      stub<typeof Quota>('demo:Quota', { allows: () => 'yes' });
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
