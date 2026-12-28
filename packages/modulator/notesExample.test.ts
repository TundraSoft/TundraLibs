/**
 * @fileoverview A module of `examples/notes` under the harness. Here because
 * the Deno test run skips `examples/`.
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { ApplicationError } from './examples/notes/ApplicationError.ts';
import { Notes } from './examples/notes/modules/Notes.ts';
import type { Quota } from './examples/notes/modules/Quota.ts';
import { harness, stub } from './testing/mod.ts';

describe('modulator notes example', () => {
  it('stores a note only while the quota allows', () => {
    let room = 1;
    const h = harness([
      Notes,
      stub<typeof Quota>('demo:Quota', { allows: () => room-- > 0 }),
    ]);
    const notes = h.app.getModule('demo:Notes');
    notes.add('1', 'bread');
    const error = asserts.assertThrows(
      () => notes.add('2', 'milk'),
      ApplicationError,
    );
    asserts.assertStrictEquals(error.code, 'NOTE_LIMIT_REACHED');
    asserts.assertEquals(h.events.map(({ name, data }) => [name, data]), [
      ['demo:Notes:added', { id: '1', text: 'bread' }],
    ]);
  });
});
