/**
 * @fileoverview The host for one test.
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
  Module,
  ModuleError,
  On,
  one,
} from '../mod.ts';
import { testHost } from './testHost.ts';

const CLOCK = label<() => string>('Clock');
const text = Guardian.string();
const Rang = event('t.Rang', text);

@Module({ namespace: 't', name: 'Bell', description: '', events: [Rang] })
class Bell extends BaseModule {
  private readonly __clock = inject(CLOCK);

  @AccessPoint({
    command: 't.ring',
    permission: 'ring',
    effect: 'change',
    summary: '',
    input: {},
    output: one(text),
  })
  async ring(): Promise<string> {
    await this.emit(Rang, this.__clock());
    return `${this.caller?.id} at ${this.__clock()}`;
  }

  @On(Rang)
  fail(): void {
    throw new Error('deaf');
  }
}

const at = (time: string, caller?: { id: string; permissions: string[] }) =>
  testHost({
    modules: [Bell],
    ports: (container) => container.stock(CLOCK, () => time),
    caller,
  });

describe('testHost', () => {
  it('gives modules their ports and the caller, and records what happened', async () => {
    const ada = { id: 'ada', permissions: ['ring'] };
    const { get, command, events, failures } = at('noon', ada);
    asserts.assertEquals(await get(Bell).ring(), 'ada at noon');
    asserts.assertEquals(await command('t.ring'), 'ada at noon');
    asserts.assertEquals(
      events.map(({ name, payload, caller }) => [name, payload, caller?.id]),
      [['t.Rang', 'noon', 'ada'], ['t.Rang', 'noon', 'ada']],
    );
    asserts.assertEquals(failures.map(({ module }) => module), [
      't.Bell',
      't.Bell',
    ]);
  });

  it('is unscoped without a caller, and shares nothing with another', async () => {
    const [first, second] = [at('noon'), at('dusk')];
    asserts.assertEquals(
      (await asserts.assertRejects(() => first.get(Bell).ring(), ModuleError))
        .category,
      'UNPROVEN',
    );
    const bell = second.get(Bell).as({ id: 'bob', permissions: ['ring'] });
    asserts.assertEquals(await bell.ring(), 'bob at dusk');
    asserts.assertEquals(first.events, []);
  });
});
