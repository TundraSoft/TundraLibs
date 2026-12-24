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
      // An emit already under way may still hold this wrapper.
      if (wrappers.get(callback) !== wrapper) return;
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
    const entry: Running = { event: name, since: Date.now(), pending: 0 };
    for (const call of this.__calls(owner, name, event as string, args)) {
      try {
        const out = call();
        if (out instanceof Promise) {
          entry.pending++;
          this.__running.add(entry);
          out.catch((error) => this.__report(name, error))
            .then(() => this.__settle(entry));
        }
      } catch (error) {
        this.__report(name, error);
      }
    }
  }

  public async publishSync(
    module: object,
    event: unknown,
    args: unknown[],
  ): Promise<void> {
    const [owner, name] = this.__resolve(module, event);
    this.tap?.(name, args);
    const calls = this.__calls(owner, name, event as string, args);
    if (calls.length === 0) return;
    const entry: Running = {
      event: name,
      since: Date.now(),
      pending: calls.length,
    };
    this.__running.add(entry);
    try {
      for (const call of calls) {
        await call();
        entry.pending--;
      }
    } finally {
      this.__remove(entry);
    }
  }

  /**
   * One call per listener of `name`, then of `owner:*`, copied now so a
   * listener added or removed during the emit does not change it.
   */
  private __calls(
    owner: string,
    name: string,
    event: string,
    args: unknown[],
  ): (() => unknown)[] {
    const heard = { event, args };
    return [
      ...[...this.__listeners.get(name) ?? []].map((to) => () => to(...args)),
      ...[...this.__listeners.get(`${owner}:*`) ?? []].map((to) => () =>
        to(heard)
      ),
    ];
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
