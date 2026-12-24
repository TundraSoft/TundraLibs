/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { EMITTER } from './emitter.ts';
import type { ModuleManager } from './ModuleManager.ts';

/**
 * A manager that knows no module names, so an app's own manager is assignable
 * to it. `hasModule` is a plain `boolean`, and `on`, `once` and `off` are left
 * out: they return `this`, whose `hasModule` type predicate would not be.
 */
type UnnamedManager =
  & Pick<
    ModuleManager<Record<never, never>>,
    'getModule' | 'call' | typeof EMITTER
  >
  & { hasModule(name: string): boolean };

/** `never` for an event name with a colon: the event is the last segment. */
type EventName<K> = K extends `${string}:${string}` ? never : K;

/**
 * A module with an id and typed events. It emits under short names, and the
 * {@link ModuleManager} that built it emits them as `name:event`; subscribe
 * with its `on`. Declare `name` as a literal, e.g.
 * `readonly name = 'demo:Notes'`, or the full names widen to `string`.
 *
 * @typeParam E - Map of event names to callback signatures. Without it the
 *   module can emit nothing. A name with a colon cannot be emitted.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: (id: string) => void }> {
 *   public readonly name = 'demo:Notes';
 *
 *   public add(id: string): void {
 *     this._emit('added', id);
 *   }
 * }
 * ```
 */
export abstract class BaseModule<
  E extends Record<string, EventCallback> = Record<never, never>,
> {
  /**
   * Type only: carries `E`, from which {@link ModuleManager} types its events.
   * It never holds a value.
   */
  declare public readonly eventTypes?: E;

  /**
   * The manager that built this module, to reach other modules. Its type knows
   * no module names until the app narrows it in its own base class:
   * `declare protected readonly _app: App;`.
   */
  protected readonly _app: UnnamedManager;

  /**
   * The module's full identity, e.g. `demo:Notes`, and its key in the
   * {@link ModuleManager}. The part after the last colon is the module name and
   * the part before it the namespace. The manager refuses an empty part.
   */
  public abstract readonly name: string;

  /**
   * @param app - The manager that builds the module.
   */
  // deno-lint-ignore no-explicit-any
  public constructor(app: ModuleManager<any>) {
    this._app = app;
  }

  /** `name` before its last colon; `undefined` when it has none. */
  public get namespace(): string | undefined {
    const colon = this.name.lastIndexOf(':');
    return colon === -1 ? undefined : this.name.slice(0, colon);
  }

  /** `name` after its last colon. */
  public get moduleName(): string {
    return this.name.slice(this.name.lastIndexOf(':') + 1);
  }

  /**
   * Has the manager emit `event` as `name:event` without awaiting listeners. A
   * listener that throws or rejects is reported and does not reach the module.
   *
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for an event that is not a
   *   non-empty string without a colon, and `MODULE_NOT_BUILT` from a module in
   *   its constructor or one no manager built.
   */
  protected _emit<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): this {
    this._app[EMITTER].publish(this, event, args);
    return this;
  }

  /**
   * Like {@link BaseModule._emit}, but awaits each listener in turn.
   *
   * @throws {@link ModuleError} As {@link BaseModule._emit} does.
   * @throws What a listener throws or rejects with; later listeners do not run.
   */
  protected async _emitSync<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): Promise<this> {
    await this._app[EMITTER].publishSync(this, event, args);
    return this;
  }
}
