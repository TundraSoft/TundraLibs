/**
 * @fileoverview The lifetimes in `examples/notes`. Here because the Deno test
 * run skips `examples/`.
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Doctor, ScopeRequiredError } from '@tundralibs/doctor';
import { Notes } from './examples/notes/Notes.ts';

describe('modulator notes example', () => {
  it('cannot be built without a scope, since its db is SCOPED', () => {
    asserts.assertThrows(() => new Notes(), ScopeRequiredError);
    asserts.assertThrows(() => Doctor.resolve(Notes), ScopeRequiredError);
  });

  it('shares a connection within a scope and not across scopes', () => {
    const first = Doctor.resolve(Notes, 'test-a');
    const same = Doctor.resolve(Notes, 'test-a');
    const other = Doctor.resolve(Notes, 'test-b');
    asserts.assertStrictEquals(same.items.db, first.items.db);
    asserts.assertNotStrictEquals(other.items.db.id, first.items.db.id);
    asserts.assertStrictEquals(other.items.db.notes, first.items.db.notes);
    asserts.assertStrictEquals(other.items.config, first.items.config);
    Doctor.discharge('test-a');
    Doctor.discharge('test-b');
  });
});
