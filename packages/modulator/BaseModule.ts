/**
 * @fileoverview {@link BaseModule} — what every module extends.
 *
 * @module
 */

import { _isSystem, _seal, _systemFor } from './callers.ts';
import { HostError } from './errors/mod.ts';
import type {
  ModuleCaller,
  ModuleClass,
  ModuleEvent,
  ModulePlace,
  ModuleRun,
} from './types/mod.ts';

/** What a host gives a mounted module. @internal */
export type ModuleWiring = {
  get<T extends BaseModule>(target: ModuleClass<T>): T;
  emit(from: BaseModule, event: ModuleEvent, payload: unknown): Promise<void>;
  /** What `unit()` returns when no unit of work is open. */
  readonly outside: unknown;
  /** The host's `app`. */
  readonly app: string | undefined;
};

/** The unit of work a call is in. @internal */
export type Unit = {
  readonly context: unknown;
  /** Until it is kept or undone. */
  open: boolean;
  /** What to do once it is kept; `undefined` after that. */
  after: (() => Promise<void>)[] | undefined;
};

/** What a view is part of. Every call it makes inherits it. @internal */
export type Frame = {
  /** An operation further out was judged, so this one's calls are not. */
  readonly trusted: boolean;
  readonly run?: ModuleRun;
  readonly unit?: Unit;
  readonly raisedFrom?: ModuleCaller;
};

const OUTSIDE: Frame = Object.freeze({ trusted: false });

/** The two fields that make a view, private to everyone but this package. */
type Scope = {
  readonly caller: ModuleCaller | undefined;
  readonly __frame: Frame;
};

/** The caller and frame of `view`. @internal */
export const _scopeOf = (view: BaseModule): Scope => view as unknown as Scope;

/** A view of `target` for `caller`, inside `frame`. @internal */
export const _view = <T extends BaseModule>(
  target: T,
  caller: ModuleCaller | undefined,
  frame: Frame,
): T =>
  // Not writable, so no method can pick its caller or trust itself.
  Object.create(target, {
    caller: { value: caller },
    __frame: { value: frame },
  });

/**
 * Give `instance` to a host.
 *
 * @internal
 * @throws {HostError} When another host already mounted it.
 */
export function _attach(instance: BaseModule, wiring: ModuleWiring): void {
  if (Object.hasOwn(instance, '__wiring')) {
    throw new HostError(
      `${instance.constructor.name} is already mounted in a host`,
    );
  }
  Object.defineProperties(instance, {
    __wiring: { value: wiring },
    caller: { value: undefined },
    __frame: { value: OUTSIDE },
  });
}

/**
 * The base of a module. A mounted module is unscoped; {@link as} returns a
 * view of it that acts for one caller.
 *
 * A view is a thin object in front of the one mounted instance: it reads
 * every field through to it. Each access point runs on a view of its own, so
 * a field ASSIGNED in one (`this.total = 1`) is gone after the call. State
 * shared between calls belongs in an object the field holds (a `Map`, a
 * port).
 *
 * Inside an access point that was judged, calls to this module's own access
 * points and through {@link ask} are trusted: their input is checked, the
 * permission is not. Inside an open one, and in a method that is no access
 * point and was called from outside, each inner permission is judged against
 * the caller. {@link askAsSystem} is the way past that.
 */
export abstract class BaseModule {
  declare private readonly __wiring: ModuleWiring | undefined;

  declare private readonly __frame: Frame | undefined;

  /** Who this module acts for; `undefined` when unscoped. */
  declare protected readonly caller: ModuleCaller | undefined;

  /**
   * Runs on `host.start()`, in mount order, unscoped and on the mounted
   * instance: what it assigns stays.
   */
  protected _start?(): void | Promise<void>;

  /** Runs on `host.stop()`, in reverse mount order. */
  protected _stop?(): void | Promise<void>;

  /**
   * This module acting for `caller`: `this.caller` is set inside its
   * methods and permissions are judged against it. Costs one small object;
   * make one per use.
   *
   * @throws {HostError} When this is already a scoped view (a view never
   *   changes its caller), `caller` has no id or permission list, or a module
   *   passes `SYSTEM` inside an access point instead of using `askAsSystem`.
   */
  public as(caller: ModuleCaller): this {
    if (this.caller !== undefined) {
      throw new HostError(
        `${this.constructor.name} already acts for '${this.caller.id}'`,
      );
    }
    const sealed = _seal(caller);
    const frame = this.__frame ?? OUTSIDE;
    if (frame.run !== undefined && _isSystem(sealed)) {
      throw new HostError(
        `${this.constructor.name}: use askAsSystem() to act as the system`,
      );
    }
    return _view(this, sealed, { ...frame, trusted: false });
  }

  /**
   * Another mounted module, acting for the same caller as this one. Its
   * access points always check their input. They judge the caller's
   * permission only when the operation asking was not judged itself, because
   * it is `open` or no access point at all.
   *
   * @throws {HostError} When `target` is not mounted in the same host.
   */
  protected ask<T extends BaseModule>(target: ModuleClass<T>): T {
    return _view(
      this.__mounted().get(target),
      this.caller,
      this.__frame ?? OUTSIDE,
    );
  }

  /**
   * A mounted module, this one included, acting as `SYSTEM`: every
   * permission is held. `this.caller` there has the id `system` and keeps the
   * caller's app, tenant, locale and time zone; events and `onRun` name the
   * original caller as `raisedFrom`. `place` replaces those four, one by
   * one: a job that works for each tenant in turn passes `{ tenant }`. A
   * caller that names no app is in the host's `app`.
   * Everything an open access point reaches this way is open to anyone, so check first what the caller may have.
   *
   * @throws {HostError} When `target` is not mounted in the same host.
   */
  protected askAsSystem<T extends BaseModule>(
    target: ModuleClass<T>,
    place?: ModulePlace,
  ): T {
    const frame = this.__frame ?? OUTSIDE;
    const { get, app } = this.__mounted();
    const named = app === undefined ? {} : { app };
    const system = _systemFor({ ...named, ...this.caller, ...place });
    return _view(get(target), system, {
      ...frame,
      trusted: true,
      raisedFrom: frame.raisedFrom ?? this.caller,
    });
  }

  /**
   * What the host's unit of work gave this change, such as a transaction
   * handle. When none is open, the port's `outside`, or `undefined` when it
   * has none. `C` is yours to state: nothing checks it.
   */
  protected unit<C>(): C | undefined {
    const unit = this.__frame?.unit;
    return (unit?.open ? unit.context : this.__wiring?.outside) as
      | C
      | undefined;
  }

  /**
   * Publish one of the events this module's `@Module` lists. Settles when
   * every listener has run; a listener that throws goes to the host's
   * `onFailure`, not to the emitter.
   *
   * @throws {HostError} When `@Module` does not list `event`.
   */
  protected emit<T>(event: ModuleEvent<T>, payload: NoInfer<T>): Promise<void> {
    return this.__mounted().emit(this, event, payload);
  }

  /** @throws {HostError} When no host mounted this. */
  private __mounted(): ModuleWiring {
    if (this.__wiring === undefined) {
      throw new HostError(`${this.constructor.name} is not mounted in a host`);
    }
    return this.__wiring;
  }
}
