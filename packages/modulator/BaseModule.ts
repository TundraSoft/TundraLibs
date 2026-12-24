/**
 * @fileoverview {@link BaseModule}, the base class a module extends.
 *
 * @module
 */

import { type EventCallback, Events } from '@tundralibs/utils';

/**
 * A module with an id and typed events. The events, `on` / `off` / `once` and
 * the protected `_emit`, are those of `Events` in `@tundralibs/utils`.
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
> extends Events<E> {
  /** Groups the modules of one product, e.g. `demo`. */
  public abstract readonly namespace: string;

  /** The module's name within its namespace, e.g. `Notes`. */
  public abstract readonly name: string;

  /** `namespace:name`, e.g. `demo:Notes`. */
  public get id(): string {
    return `${this.namespace}:${this.name}`;
  }
}
