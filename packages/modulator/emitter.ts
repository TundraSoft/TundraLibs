/**
 * @fileoverview The emitter of each {@link ModuleManager}, and how the package
 * reaches it. It is not exported and the manager holds no reference to it, so
 * subscribers cannot publish.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { ModuleError } from './errors/mod.ts';
import type { RunningEvent } from './types/mod.ts';

/** An entry of the running table, while the package can still change it. */
type Running = { -readonly [K in keyof RunningEvent]: RunningEvent[K] };

/**
 * A manager's listeners and the emits still running. A module gives itself and
 * a bare event name; the module part of the full name is the one the manager
 * built it under. A catch-all listener is a listener of `name:*`, which no
 * event can have.
 */
export class Emitter {
  /** Sees each event before its listeners do; set by the test harness. */
  public tap?: (name: string, args: unknown[]) => void;

  /** The application's listener-error handler. */
  public onError?: (event: string, error: unknown) => void;

  private readonly __names = new WeakMap<object, string>();
  private readonly __listeners = new Map<string, Set<EventCallback>>();
  /** Per event, each `once` listener and what stands for it in the set. */
  private readonly __once = new Map<
    string,
    Map<EventCallback, EventCallback>
  >();
  private readonly __running = new Set<Running>();
  /** The `idle` calls to resolve when the table empties. */
  private readonly __waiting = new Set<() => void>();

  /** Lets `module` emit as `name`. */
  public register(module: object, name: string): void {
    this.__names.set(module, name);
  }

  public on(event: string, callback: EventCallback | EventCallback[]): void {
    if (Array.isArray(callback)) {
      for (const each of callback) this.on(event, each);
      return;
    }
    let listeners = this.__listeners.get(event);
    if (listeners === undefined) {
      this.__listeners.set(event, listeners = new Set());
    }
    listeners.add(callback);
  }

  public once(event: string, callback: EventCallback | EventCallback[]): void {
    if (Array.isArray(callback)) {
      for (const each of callback) this.once(event, each);
      return;
    }
    let wrappers = this.__once.get(event);
    if (wrappers === undefined) {
      this.__once.set(event, wrappers = new Map());
    }
    if (wrappers.has(callback)) return;
    const wrapper: EventCallback = (...args) => {
      wrappers.delete(callback);
      this.__listeners.get(event)?.delete(wrapper);
      return callback(...args);
    };
    wrappers.set(callback, wrapper);
    this.on(event, wrapper);
  }

  /** Removes the `once` registration of `callback` if it has one. */
  public off(event: string, callback: EventCallback | EventCallback[]): void {
    if (Array.isArray(callback)) {
      for (const each of callback) this.off(event, each);
      return;
    }
    const wrappers = this.__once.get(event);
    this.__listeners.get(event)?.delete(wrappers?.get(callback) ?? callback);
    wrappers?.delete(callback);
  }

  /** Fresh copies of the emits still running. */
  public running(): RunningEvent[] {
    return [...this.__running].map((entry) => ({ ...entry }));
  }

  /** Resolves when nothing is running, or at `limit` ms with what still is. */
  public idle(limit?: number): Promise<RunningEvent[]> {
    if (this.__running.size === 0) return Promise.resolve([]);
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (): void => {
        clearTimeout(timer);
        this.__waiting.delete(done);
        resolve(this.running());
      };
      this.__waiting.add(done);
      if (limit !== undefined) timer = setTimeout(done, limit);
    });
  }

  public publish(module: object, event: unknown, args: unknown[]): void {
    const [owner, name] = this.__resolve(module, event);
    this.tap?.(name, args);
    // Without `awaited` it never yields: every listener is called before this
    // returns.
    this.__dispatch(owner, name, event as string, args, false);
  }

  public async publishSync(
    module: object,
    event: unknown,
    args: unknown[],
  ): Promise<void> {
    const [owner, name] = this.__resolve(module, event);
    this.tap?.(name, args);
    await this.__dispatch(owner, name, event as string, args, true);
  }

  /**
   * Calls the listeners of `name`, then those of `owner:*`, each list copied
   * as it is reached. With `awaited` each is awaited in turn and its error
   * thrown; without, an error is reported and a returned promise tracked.
   */
  private async __dispatch(
    owner: string,
    name: string,
    event: string,
    args: unknown[],
    awaited: boolean,
  ): Promise<void> {
    const entry: Running = { event: name, since: Date.now(), pending: 0 };
    const all = `${owner}:*`;
    const exact = [...this.__listeners.get(name) ?? []];
    if (awaited) {
      entry.pending = exact.length + (this.__listeners.get(all)?.size ?? 0);
      if (entry.pending > 0) this.__running.add(entry);
    }
    const heard = { event, args };
    try {
      for (const key of [name, all]) {
        const listeners = key === name
          ? exact
          : [...this.__listeners.get(all) ?? []];
        if (awaited && key === all) {
          entry.pending = listeners.length;
          if (entry.pending > 0) this.__running.add(entry);
        }
        for (const listener of listeners) {
          const call = () => key === name ? listener(...args) : listener(heard);
          if (awaited) {
            await call();
            entry.pending--;
            continue;
          }
          try {
            const out = call();
            if (out instanceof Promise) {
              out.then(
                () => this.__settle(entry),
                (error) => {
                  this.__report(name, error);
                  this.__settle(entry);
                },
              );
              entry.pending++;
              this.__running.add(entry);
            }
          } catch (error) {
            this.__report(name, error);
          }
        }
      }
    } finally {
      if (awaited) this.__remove(entry);
    }
  }

  private __settle(entry: Running): void {
    if (--entry.pending === 0) this.__remove(entry);
  }

  private __remove(entry: Running): void {
    if (!this.__running.delete(entry) || this.__running.size > 0) return;
    for (const done of [...this.__waiting]) done();
  }

  private __report(event: string, error: unknown): void {
    const log = () =>
      console.error(`[events] '${event}' listener error:`, error);
    if (this.onError === undefined) {
      log();
      return;
    }
    const failed = (fault: unknown): void => {
      log();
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
