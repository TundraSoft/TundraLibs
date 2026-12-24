/**
 * @fileoverview The lifetimes and the module call in `examples/notes`. Here
 * because the Deno test run skips `examples/`.
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import {
  CircularDependencyError,
  Doctor,
  inject,
  ScopeRequiredError,
} from '@tundralibs/doctor';
import { ApplicationError } from './examples/notes/ApplicationError.ts';
import { Notes } from './examples/notes/Notes.ts';
import { Quota } from './examples/notes/Quota.ts';
import './examples/notes/services.ts';
import { BaseModule } from './BaseModule.ts';

/** Reads what a module was given. */
class Probe extends Notes {
  public get given() {
    return {
      db: this._db,
      config: this._config,
      quota: inject(Quota, 'probe'),
    };
  }
}

// Two modules that need each other, eagerly on both sides.
class Ping extends BaseModule {
  public readonly name = 'test:Ping';
  public readonly pong: Pong = inject(Pong);
}
class Pong extends BaseModule {
  public readonly name = 'test:Pong';
  public readonly ping: Ping = inject(Ping);
}
Doctor.prescribe(Ping, 'SCOPED');
Doctor.prescribe(Pong, 'SCOPED');

// The same, with one side lazy.
class Caller extends BaseModule {
  public readonly name = 'test:Caller';
  public readonly callee: Callee = inject(Callee);
}
class Callee extends BaseModule {
  public readonly name = 'test:Callee';
  public get caller(): Caller {
    return inject(Caller);
  }
  public callerIn(scope: string): Caller {
    return inject(Caller, scope);
  }
}
Doctor.prescribe(Caller, 'SCOPED');
Doctor.prescribe(Callee, 'SCOPED');

describe('modulator notes example', () => {
  it('cannot be built without a scope, since its db is SCOPED', () => {
    asserts.assertThrows(() => new Notes(), ScopeRequiredError);
    asserts.assertThrows(() => Doctor.resolve(Notes), ScopeRequiredError);
  });

  it('shares a connection within a scope and not across scopes', () => {
    const first = Doctor.resolve(Probe, 'probe').given;
    const same = Doctor.resolve(Probe, 'probe').given;
    const other = Doctor.resolve(Probe, 'other').given;
    asserts.assertStrictEquals(same.db, first.db);
    asserts.assertNotStrictEquals(other.db.id, first.db.id);
    asserts.assertStrictEquals(other.db.notes, first.db.notes);
    asserts.assertStrictEquals(other.config, first.config);
    Doctor.discharge('probe');
    Doctor.discharge('other');
  });

  it('asks Quota, which reads the same connection, before adding', () => {
    const notes = Doctor.resolve(Probe, 'probe');
    const { db, quota } = notes.given;
    asserts.assertStrictEquals(quota['_db'], db);
    notes.add('q1', 'bread');
    const error = asserts.assertThrows(
      () => notes.add('q2', 'milk'),
      ApplicationError,
    );
    asserts.assertStrictEquals(error.code, 'NOTE_LIMIT_REACHED');
    asserts.assertFalse(db.notes.has('q2'));
    notes.remove('q1');
    Doctor.discharge('probe');
  });

  it('cannot build two modules that inject each other eagerly', () => {
    asserts.assertThrows(
      () => Doctor.dispense(Ping, 'cycle'),
      CircularDependencyError,
    );
  });

  it('needs the scope named for a lazy inject made after building', () => {
    const caller = Doctor.dispense(Caller, 'lazy');
    asserts.assertThrows(() => caller.callee.caller, ScopeRequiredError);
    asserts.assertStrictEquals(caller.callee.callerIn('lazy'), caller);
    Doctor.discharge('lazy');
  });
});
