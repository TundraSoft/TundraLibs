/**
 * @fileoverview The lifetimes in `examples/notes`. Here because the Deno test
 * run skips `examples/`.
 */

import * as asserts from '@std/asserts';
import { ambient } from '@tundralibs/ambient';
import { describe, it } from '@tundralibs/compat/test';
import { Doctor, inject, ScopeRequiredError } from '@tundralibs/doctor';
import { ApplicationError } from './examples/notes/ApplicationError.ts';
import { AppModule } from './examples/notes/AppModule.ts';
import { modules } from './examples/notes/modules.ts';
import { Db } from './examples/notes/services.ts';
import { ModuleManager } from './ModuleManager.ts';

/** Takes the scoped db when built, not when used. */
class Injected extends AppModule {
  public readonly name = 'test:Injected';
  public readonly db = inject(Db);
}

/** The same, through the base class's getter. */
class Copied extends AppModule {
  public readonly name = 'test:Copied';
  public readonly db = this._db;

  public current() {
    return this._db;
  }
}

const eager = () =>
  new ModuleManager({ 'test:Injected': Injected, 'test:Copied': Copied });

function request<R>(id: string, work: () => R): R {
  try {
    return ambient.run({ requestId: id }, work);
  } finally {
    Doctor.discharge(id);
  }
}

describe('modulator notes example', () => {
  it('keeps the module and changes the connection per request', () => {
    const app = new ModuleManager(modules);
    const use = () => {
      const notes = app.getModule('demo:Notes');
      const db = notes['_db'];
      asserts.assertStrictEquals(notes['_db'], db);
      asserts.assertStrictEquals(app.getModule('demo:Quota')['_db'], db);
      return { notes, db };
    };
    const first = request('one', use);
    const second = request('two', use);
    asserts.assertStrictEquals(second.notes, first.notes);
    asserts.assertNotStrictEquals(second.db.id, first.db.id);
    asserts.assertStrictEquals(second.db.notes, first.db.notes);
  });

  it('refuses a second note, each module asking the other', () => {
    const app = new ModuleManager(modules);
    request('quota', () => {
      const notes = app.getModule('demo:Notes');
      notes.add('q1', 'bread');
      const error = asserts.assertThrows(
        () => notes.add('q2', 'milk'),
        ApplicationError,
      );
      asserts.assertStrictEquals(error.code, 'NOTE_LIMIT_REACHED');
      asserts.assertStrictEquals(notes.count(), 1);
      notes.remove('q1');
    });
  });

  it('cannot read the scoped db outside a request', () => {
    const notes = new ModuleManager(modules).getModule('demo:Notes');
    asserts.assertThrows(() => notes.count(), ScopeRequiredError);
  });

  it('cannot build a module that injects the scoped db as a field', () => {
    const app = eager();
    asserts.assertThrows(
      () => app.getModule('test:Injected'),
      ScopeRequiredError,
    );
    // An ambient request is not a doctor scope, so it fails there too.
    request('eager', () => {
      asserts.assertThrows(
        () => app.getModule('test:Injected'),
        ScopeRequiredError,
      );
    });
  });

  // The trap that does not fail: the README warns against it.
  it('keeps the first request connection in a field read from _db', () => {
    const app = eager();
    asserts.assertThrows(
      () => app.getModule('test:Copied'),
      ScopeRequiredError,
    );
    const first = request('first', () => app.getModule('test:Copied').db);
    request('second', () => {
      const copied = app.getModule('test:Copied');
      asserts.assertStrictEquals(copied.db, first);
      asserts.assertNotStrictEquals(copied.current(), first);
    });
  });
});
