import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';

class Notes extends BaseModule<{ added: (id: string, size: number) => void }> {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';

  public add(id: string, size: number): void {
    this._emit('added', id, size);
  }
}

describe('modulator.BaseModule', () => {
  it('joins namespace and name into the id', () => {
    asserts.assertStrictEquals(new Notes().id, 'demo:Notes');
  });

  it('delivers a subclass event to a listener with its arguments', () => {
    const notes = new Notes();
    const seen: [string, number][] = [];
    notes.on('added', (id, size) => seen.push([id, size]));
    notes.add('1', 5);
    asserts.assertEquals(seen, [['1', 5]]);
  });

  it('keeps listeners per instance', () => {
    const first = new Notes();
    const second = new Notes();
    const seen: string[] = [];
    first.on('added', (id) => seen.push(id));
    second.add('other', 1);
    asserts.assertEquals(seen, []);
  });
});
