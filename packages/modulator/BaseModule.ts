/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { publish, publishSync } from './channel.ts';
import type { ModuleManager } from './ModuleManager.ts';

/** `never` for an event name with a colon: the event is the last segment. */
type EventName<K> = K extends `${string}:${string}` ? never : K;

/**
 * A module with an id and typed events. It emits under short names, and they are
 * published on the shared channel as `name:event`; subscribe through
 * {@link moduleEvents}. A {@link ModuleManager} builds it, once. Declare `name`
 * as a literal, e.g. `readonly name = 'demo:Notes'`, or the full names widen to
 * `string`.
 *
 * @typeParam E - Map of event names to callback signatures. A name with a colon
 *   cannot be emitted.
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
  E extends Record<string, EventCallback> = Record<string, EventCallback>,
> {
  /**
   * Type only: carries `E` so that {@link ModuleEventsOf} can read it. It never
   * holds a value.
   */
  declare public readonly eventTypes?: E;

  /**
   * The manager that built this module, to reach other modules. An app narrows
   * its type in its own base class:
   * `declare protected readonly _app: App;`.
   */
  // deno-lint-ignore no-explicit-any
  protected readonly _app: ModuleManager<any>;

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
   * Publishes `event` as `name:event` without awaiting listeners. A listener that
   * throws or rejects is reported and does not reach the module.
   */
  protected _emit<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): this {
    publish(`${this.name}:${event}`, args);
    return this;
  }

  /**
   * Like {@link BaseModule._emit}, but awaits each listener in turn.
   *
   * @throws What a listener throws or rejects with; later listeners do not run.
   */
  protected async _emitSync<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): Promise<this> {
    await publishSync(`${this.name}:${event}`, args);
    return this;
  }
}
