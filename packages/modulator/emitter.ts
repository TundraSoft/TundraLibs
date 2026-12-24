/**
 * @fileoverview The emitter a {@link ModuleManager} owns, and the key under
 * which {@link BaseModule} reaches it. Neither is exported from the package, so
 * subscribers cannot publish.
 *
 * @module
 */

import { Events } from '@tundralibs/utils';
import { ModuleError } from './errors/mod.ts';

/** Key of a manager's {@link Emitter}. */
export const EMITTER: unique symbol = Symbol('modulator.emitter');

/**
 * `Events`, with the publishing side opened to the package. A module gives
 * itself and a bare event name; the module part of the full name is the one the
 * manager built it under.
 */
export class Emitter extends Events {
  private readonly __names = new WeakMap<object, string>();

  /** Lets `module` emit as `name`. */
  public register(module: object, name: string): void {
    this.__names.set(module, name);
  }

  public publish(module: object, event: unknown, args: unknown[]): void {
    this._emitRaw(this.__fullName(module, event), ...args);
  }

  public async publishSync(
    module: object,
    event: unknown,
    args: unknown[],
  ): Promise<void> {
    await this._emitSync(this.__fullName(module, event), ...args);
  }

  private __fullName(module: object, event: unknown): string {
    const name = this.__names.get(module);
    if (name === undefined) {
      throw new ModuleError('MODULE_NOT_BUILT', {
        module: String((module as { name?: unknown }).name),
      });
    }
    if (typeof event !== 'string' || event === '' || event.includes(':')) {
      throw new ModuleError('INVALID_EVENT_NAME', {
        module: name,
        event: typeof event === 'string' ? event : `<${typeof event}>`,
      });
    }
    return `${name}:${event}`;
  }
}
