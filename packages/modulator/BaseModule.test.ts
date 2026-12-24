import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';

class Notes extends BaseModule {
  public readonly namespace = 'demo';
  public readonly name = 'Notes';
}

describe('modulator.BaseModule', () => {
  it('joins namespace and name into the id', () => {
    asserts.assertStrictEquals(new Notes().id, 'demo:Notes');
  });
});
