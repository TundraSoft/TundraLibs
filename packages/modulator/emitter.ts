/**
 * @fileoverview The emitter of each {@link ModuleManager}, and how the package
 * reaches it. It is not exported and the manager holds no reference to it, so
 * subscribers cannot publish.
 *
 * @module
 */

import { ModuleError } from './errors/mod.ts';
import type { ModuleEvent, RunningEvent } from './types/mod.ts';

/** A listener as it is stored. */
export type Listener = (event: ModuleEvent) => unknown;

/** Whether `value` is to be awaited, a `Promise` or not. */
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null | undefined)?.then === 'function';

/**
 * The value under `key`, or under its lowercase form when there is none. `map`
 * holds each of its names twice: as declared and in lowercase.
 */
export const find = <V>(
  map: ReadonlyMap<string, V>,
  key: unknown,
): V | undefined =>
  map.get(key as string) ??
    (typeof key === 'string' ? map.get(key.toLowerCase()) : undefined);

/** What a manager knows of a module it registered. */
export type Owner = {
  /** As declared. */
  readonly name: string;
  /** Each event of the class's table to its full name; read with `find`. */
  readonly events: ReadonlyMap<string, string>;
};

/** Whether an event can be named `value`. */
export const isEventName = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value !== '*' &&
  !value.includes(':');

const notBuilt = (module: object): ModuleError =>
  new ModuleError('MODULE_NOT_BUILT', {
    module: String((module as { name?: unknown }).name),
  });

/** `console.error`, which throws for an error that cannot be printed. */
const print = (...args: unknown[]): void => {
  try {
    console.error(...args);
  } catch {
    // Nothing is left to tell, and an emit never fails.
  }
};

/** The largest delay `setTimeout` takes; a larger one fires at once. */
const MAX_DELAY = 2_147_483_647;

/** What an emit with nothing to wait for returns. */
const RESOLVED: Promise<void> = Promise.resolve();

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
  public tap?: (event: ModuleEvent) => void;

  /** The application's listener-error handler. */
  public onError?: (event: string, error: unknown) => void;

  /** What the application runs each method of a `static hears` through. */
  public wrap?: (run: () => Promise<void>) => Promise<void>;

  private readonly __owners = new WeakMap<object, Owner>();
  private readonly __listeners = new Map<string, Set<Listener>>();
  /** Per event, each `once` listener and what stands for it in the set. */
  private readonly __once = new Map<string, Map<Listener, Listener>>();
  private readonly __running = new Set<Running>();
  /** The `idle` calls to resolve when the table empties. */
  private readonly __waiting = new Set<() => void>();

  /** Lets `module` emit the events of `owner`. */
  public register(module: object, owner: Owner): void {
    this.__owners.set(module, owner);
  }

  public on(event: string, callback: Listener | Listener[]): void {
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

  public once(event: string, callback: Listener | Listener[]): void {
    if (Array.isArray(callback)) {
      for (const each of callback) this.once(event, each);
      return;
    }
    let wrappers = this.__once.get(event);
    if (wrappers === undefined) {
      this.__once.set(event, wrappers = new Map());
    }
    if (wrappers.has(callback)) return;
    let fired = false;
    const wrapper: Listener = (heard) => {
      // An emit already under way may hold this wrapper after it has run, or
      // after it was removed: only the first of those skips it.
      if (fired) return;
      fired = true;
      // A later `once` of the same callback keeps its own registration.
      if (wrappers.get(callback) === wrapper) wrappers.delete(callback);
      this.__listeners.get(event)?.delete(wrapper);
      return callback(heard);
    };
    wrappers.set(callback, wrapper);
    this.on(event, wrapper);
  }

  /** Removes the `once` registration of `callback` if it has one. */
  public off(event: string, callback: Listener | Listener[]): void {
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
      if (limit !== undefined && limit !== Infinity) {
        timer = setTimeout(done, Math.min(limit, MAX_DELAY));
      }
    });
  }

  /** Resolves when every listener has settled. Never rejects. */
  public publish(
    module: object,
    event: unknown,
    data: unknown,
  ): Promise<void> {
    const [owner, name] = this.__resolve(module, event);
    const start = this.__start(owner, name, data);
    if (start === undefined) return RESOLVED;
    const [heard, listeners] = start;
    const entry: Running = { event: name, since: heard.timestamp, pending: 0 };
    const settled: PromiseLike<void>[] = [];
    for (const listener of listeners) {
      // A listener's promise, or the one of the handler told of its error.
      let work: PromiseLike<unknown> | undefined;
      try {
        const out = listener(heard);
        if (isThenable(out)) {
          work = Promise.resolve(out).then(
            undefined,
            (error) => this.__report(name, error),
          );
        }
      } catch (error) {
        work = this.__report(name, error);
      }
      if (work === undefined) continue;
      entry.pending++;
      this.__running.add(entry);
      settled.push(work.then(() => this.__settle(entry)));
    }
    if (settled.length === 0) return RESOLVED;
    return Promise.all(settled).then(() => {});
  }

  public async publishSync(
    module: object,
    event: unknown,
    data: unknown,
  ): Promise<void> {
    const [owner, name] = this.__resolve(module, event);
    const start = this.__start(owner, name, data);
    if (start === undefined) return;
    const [heard, listeners] = start;
    const entry: Running = {
      event: name,
      since: heard.timestamp,
      pending: listeners.length,
    };
    this.__running.add(entry);
    try {
      for (const listener of listeners) {
        await listener(heard);
        entry.pending--;
      }
    } finally {
      this.__remove(entry);
    }
  }

  /**
   * The event object of one emit and its listeners: those of `name`, then those
   * of `owner:*`, copied now so a listener added or removed during the emit does
   * not change it. `undefined` when nobody would see the event.
   */
  private __start(
    owner: string,
    name: string,
    data: unknown,
  ): [ModuleEvent, Listener[]] | undefined {
    const listeners = [
      ...this.__listeners.get(name) ?? [],
      ...this.__listeners.get(`${owner}:*`) ?? [],
    ];
    if (listeners.length === 0 && this.tap === undefined) return undefined;
    const heard = Object.freeze({ name, data, timestamp: Date.now() });
    this.tap?.(heard);
    return [heard, listeners];
  }

  private __settle(entry: Running): void {
    if (--entry.pending === 0) this.__remove(entry);
  }

  private __remove(entry: Running): void {
    if (!this.__running.delete(entry) || this.__running.size > 0) return;
    for (const done of [...this.__waiting]) done();
  }

  /**
   * Tells the handler, or `console.error`. Returns what settles when an async
   * handler has, and never rejects.
   */
  private __report(event: string, error: unknown): Promise<void> | undefined {
    const log = () => print(`[events] '${event}' listener error:`, error);
    // Called without `this`, which would hand the application this emitter.
    const { onError } = this;
    if (onError === undefined) {
      log();
      return;
    }
    const failed = (fault: unknown): void => {
      log();
      print('[modulator] onListenerError handler failed:', fault);
    };
    try {
      const out = onError(event, error) as unknown;
      if (isThenable(out)) return Promise.resolve(out).then(() => {}, failed);
    } catch (fault) {
      failed(fault);
    }
    return;
  }

  /** The module's registered name, and the full name of its `event`. */
  private __resolve(module: object, event: unknown): [string, string] {
    const owner = this.__owners.get(module);
    if (owner === undefined) throw notBuilt(module);
    const name = find(owner.events, event);
    if (name === undefined) {
      throw new ModuleError(
        isEventName(event) ? 'EVENT_NOT_FOUND' : 'INVALID_EVENT_NAME',
        {
          module: owner.name,
          event: typeof event === 'string' ? event : `<${typeof event}>`,
        },
      );
    }
    return [owner.name, name];
  }
}

const EMITTERS = new WeakMap<object, Emitter>();

/** Gives the manager `app` its {@link Emitter}. */
export function addEmitter(app: object): void {
  EMITTERS.set(app, new Emitter());
}

/**
 * The {@link Emitter} of the manager `app`.
 *
 * @param module - The module asking, when `app` may not be a manager.
 * @throws {@link ModuleError} `MODULE_NOT_BUILT` when it is not.
 */
export function emitterOf(app: object, module: object = app): Emitter {
  const emitter = EMITTERS.get(app);
  if (emitter === undefined) throw notBuilt(module);
  return emitter;
}
