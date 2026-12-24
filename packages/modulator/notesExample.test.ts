/**
 * @fileoverview The module call in `examples/notes`. Here because the Deno test
 * run skips `examples/`.
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { ApplicationError } from './examples/notes/ApplicationError.ts';
import * as modules from './examples/notes/modules/mod.ts';
import { ModuleManager } from './ModuleManager.ts';

describe('modulator notes example', () => {
  it('refuses a second note, each module asking the other', () => {
    const app = ModuleManager.from(modules);
    const notes = app.getModule('demo:Notes');
    const refused: number[] = [];
    app.on('demo:Quota:refused', (count) => refused.push(count));
    notes.add('1', 'bread');
    const error = asserts.assertThrows(
      () => notes.add('2', 'milk'),
      ApplicationError,
    );
    asserts.assertStrictEquals(error.code, 'NOTE_LIMIT_REACHED');
    asserts.assertStrictEquals(notes.count(), 1);
    asserts.assertEquals(refused, [1]);
  });
});
