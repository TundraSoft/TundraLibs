/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { publish, publishSync } from './channel.ts';
import { ModuleError } from './errors/mod.ts';

/** `never` for an event name with a colon: the event is the last segment. */
type EventName<K> = K extends `${string}:${string}` ? never : K;

/**
 * A module with an id and typed events. It emits under short names, and they are
 * published on the shared channel as `name:event`; subscribe through
 * {@link moduleEvents}. Declare `name` as a literal, e.g.
 * `readonly name = 'demo:Notes'`, or the full names widen to `string`.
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
   * The module's full identity, e.g. `demo:Notes`. The part after the last
   * colon is the module name and the part before it the namespace. No part may
   * be empty; {@link BaseModule.namespace}, {@link BaseModule.moduleName} and
   * emitting check this.
   */
  public abstract readonly name: string;

  /**
   * `name` before its last colon; `undefined` when it has none.
   *
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for an empty part.
   */
  public get namespace(): string | undefined {
    const name = this.__checkedName();
    const colon = name.lastIndexOf(':');
    return colon === -1 ? undefined : name.slice(0, colon);
  }

  /**
   * `name` after its last colon.
   *
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for an empty part.
   */
  public get moduleName(): string {
    const name = this.__checkedName();
    return name.slice(name.lastIndexOf(':') + 1);
  }

  /**
   * Publishes `event` as `name:event` without awaiting listeners. A listener that
   * throws or rejects is reported and does not reach the module.
   *
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for an empty part.
   */
  protected _emit<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): this {
    publish(`${this.__checkedName()}:${event}`, args);
    return this;
  }

  /**
   * Like {@link BaseModule._emit}, but awaits each listener in turn.
   *
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for an empty part.
   * @throws What a listener throws or rejects with; later listeners do not run.
   */
  protected async _emitSync<K extends keyof E & string>(
    event: EventName<K>,
    ...args: Parameters<E[K]>
  ): Promise<this> {
    await publishSync(`${this.__checkedName()}:${event}`, args);
    return this;
  }

  /**
   * `name`, refused when a part is empty. Not checked in the constructor, since
   * a subclass sets `name` after it has run.
   *
   * @throws {@link ModuleError} `INVALID_MODULE_NAME`.
   */
  private __checkedName(): string {
    if (this.name.split(':').includes('')) {
      throw new ModuleError('INVALID_MODULE_NAME', { module: this.name });
    }
    return this.name;
  }
}
