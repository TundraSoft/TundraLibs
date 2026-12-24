/**
 * @fileoverview The emitter of each {@link ModuleManager}, and how the package
 * reaches it. It is not exported and the manager holds no reference to it, so
 * subscribers cannot publish.
 *
 * @module
 */

import { Events } from '@tundralibs/utils';
import { ModuleError } from './errors/mod.ts';

/**
 * `Events`, with the publishing side opened to the package. A module gives
 * itself and a bare event name; the module part of the full name is the one the
 * manager built it under. A catch-all listener is an ordinary listener of
 * `name:*`, which no event can have.
 */
export class Emitter extends Events {
  /** Sees each event before its listeners do; set by the test harness. */
  public tap?: (name: string, args: unknown[]) => void;

  /** The application's listener-error handler. */
  public onError?: (event: string, error: unknown) => void;

  private readonly __names = new WeakMap<object, string>();
  /** The event a catch-all dispatch is for; set only on its view. */
  private __heard?: string;

  /** Lets `module` emit as `name`. */
  public register(module: object, name: string): void {
    this.__names.set(module, name);
  }

  public publish(module: object, event: unknown, args: unknown[]): void {
    const [owner, name] = this.__resolve(module, event);
    this.tap?.(name, args);
    this._emitRaw(name, ...args);
    // `Events` reports a failure under the key it dispatched, here `owner:*`,
    // and may do so long after. A view per emission keeps the event's name.
    const view = Object.create(this) as Emitter;
    view.__heard = name;
    view._emitRaw(`${owner}:*`, { event, args });
  }

  public async publishSync(
    module: object,
    event: unknown,
    args: unknown[],
  ): Promise<void> {
    const [owner, name] = this.__resolve(module, event);
    this.tap?.(name, args);
    await this._emitSync(name, ...args);
    await this._emitSync(`${owner}:*`, { event, args });
  }

  protected override _onListenerError(key: PropertyKey, error: unknown): void {
    const event = this.__heard ?? String(key);
    if (this.onError === undefined) {
      super._onListenerError(event, error);
      return;
    }
    const failed = (fault: unknown): void => {
      super._onListenerError(event, error);
      console.error('[modulator] onListenerError handler failed:', fault);
    };
    try {
      const out = this.onError(event, error) as unknown;
      if (out instanceof Promise) out.catch(failed);
    } catch (fault) {
      failed(fault);
    }
  }

  /** The module's registered name, and the full name of its `event`. */
  private __resolve(module: object, event: unknown): [string, string] {
    const name = this.__names.get(module);
    if (name === undefined) {
      throw new ModuleError('MODULE_NOT_BUILT', {
        module: String((module as { name?: unknown }).name),
      });
    }
    if (
      typeof event !== 'string' || event === '' || event === '*' ||
      event.includes(':')
    ) {
      throw new ModuleError('INVALID_EVENT_NAME', {
        module: name,
        event: typeof event === 'string' ? event : `<${typeof event}>`,
      });
    }
    return [name, `${name}:${event}`];
  }
}

const EMITTERS = new WeakMap<object, Emitter>();

/** The {@link Emitter} of the manager `app`, made on first use. */
export function emitterOf(app: object): Emitter {
  let emitter = EMITTERS.get(app);
  if (emitter === undefined) {
    emitter = new Emitter();
    EMITTERS.set(app, emitter);
  }
  return emitter;
}
