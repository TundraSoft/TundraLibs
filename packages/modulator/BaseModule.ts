/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { publish, publishSync } from './channel.ts';

/**
 * A module with an id and typed events. It emits under short names, and they are
 * published on the shared channel as `namespace:name:event`; subscribe through
 * {@link moduleEvents}. Declare `namespace` and `name` as literals, e.g.
 * `readonly namespace = 'demo'`, or the full names widen to `string`.
 *
 * @typeParam E - Map of event names to callback signatures.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: (id: string) => void }> {
 *   public readonly namespace = 'demo';
 *   public readonly name = 'Notes';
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

  /** Groups the modules of one product, e.g. `demo`. */
  public abstract readonly namespace: string;

  /** The module's name within its namespace, e.g. `Notes`. */
  public abstract readonly name: string;

  /** `namespace:name`, e.g. `demo:Notes`. */
  public get id(): string {
    return `${this.namespace}:${this.name}`;
  }

  /**
   * Publishes `event` as `id:event` without awaiting listeners. A listener that
   * throws or rejects is reported and does not reach the module.
   */
  protected _emit<K extends keyof E & string>(
    event: K,
    ...args: Parameters<E[K]>
  ): this {
    publish(`${this.id}:${event}`, args);
    return this;
  }

  /**
   * Like {@link BaseModule._emit}, but awaits each listener in turn.
   *
   * @throws What a listener throws or rejects with; later listeners do not run.
   */
  protected async _emitSync<K extends keyof E & string>(
    event: K,
    ...args: Parameters<E[K]>
  ): Promise<this> {
    await publishSync(`${this.id}:${event}`, args);
    return this;
  }
}
