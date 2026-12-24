/**
 * @fileoverview {@link ModuleManager}, which builds an app's modules on first
 * use, reaches them by name and emits their events.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { BaseModule } from './BaseModule.ts';
import { addEmitter, emitterOf } from './emitter.ts';
import { ModuleError } from './errors/mod.ts';
import type { MethodName, ModuleClass, RunningEvent } from './types/mod.ts';

// deno-lint-ignore no-explicit-any
type Fn = (...args: any[]) => any;
/** Name to module class. */
type Registry<C extends ModuleClass> = { [K in C as K['module']]: K };
type ModuleName<C extends ModuleClass> = keyof Registry<C> & string;
type Instance<C extends ModuleClass, N extends ModuleName<C>> =
  Registry<C>[N] extends abstract new (app: never) => infer I ? I : never;
type Args<F> = F extends Fn ? Parameters<F> : never;
type Result<F> = F extends Fn ? ReturnType<F> : never;
/** The names in `E` a module can emit. */
type Emitted<E> = Exclude<keyof E & string, `${string}:${string}` | '*'>;
/** One event of `E`: its bare name and what it was emitted with. */
type Heard<E> = {
  [K in Emitted<E>]: { readonly event: K; readonly args: Args<E[K]> };
}[Emitted<E>];
/** Hears every event of `E`. */
type CatchAll<E> = (heard: Heard<E>) => unknown;
/** One class's events under `name:event`, and `name:*` when it has any. */
type EventsOfModule<C> = C extends ModuleClass
  ? InstanceType<C> extends { eventTypes?: infer E } ?
      & { [K in Emitted<E> as `${C['module']}:${K}`]: E[K] }
      & ([Emitted<E>] extends [never] ? unknown
        : { [K in `${C['module']}:*`]: CatchAll<E> })
  : never
  : never;
/** Turns a union of types into their intersection. */
type UnionToIntersection<U> = (
  U extends unknown ? (member: U) => void : never
) extends (all: infer I) => void ? I : never;
/** Full event name to listener; any name for a loosely typed manager. */
type EventsOf<C extends ModuleClass> = string extends C['module']
  ? Record<string, EventCallback>
  : UnionToIntersection<EventsOfModule<C>>;
type Listener<C extends ModuleClass, K extends keyof EventsOf<C>> =
  | EventsOf<C>[K]
  | EventsOf<C>[K][];

/**
 * The public method `name` of a module: the first property of that name on the
 * instance or its classes below {@link BaseModule}, when it holds a function.
 * Getters are not read.
 */
const methodOf = (module: BaseModule, name: unknown): Fn | undefined => {
  if (typeof name !== 'string') return undefined;
  if (name === 'constructor' || name.startsWith('_')) return undefined;
  for (
    let at: object | null = module;
    at !== null && at !== BaseModule.prototype && at !== Object.prototype;
    at = Object.getPrototypeOf(at)
  ) {
    const found = Object.getOwnPropertyDescriptor(at, name);
    if (found !== undefined) {
      return typeof found.value === 'function' ? found.value : undefined;
    }
  }
  return undefined;
};

/**
 * An app's modules by name, created with {@link ModuleManager.from}. Each is
 * built on first use, with the manager as its constructor argument, and that
 * instance is kept as long as the manager.
 *
 * The manager also emits what its modules `_emit`, under `name:event`, with the
 * name it registered the class under; only its own listeners hear it, first
 * those of that name, then those of `name:*`. A listener that throws or rejects
 * under `_emit` is reported to the {@link ModuleManager.onListenerError}
 * handler and the others still run. Under `_emitSync` the error reaches the
 * module and later listeners do not run.
 *
 * @typeParam C - The union of the module classes it reaches.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: (id: string) => void }> {
 *   public static readonly module = 'demo:Notes';
 *
 *   public add(id: string): void {
 *     this._emit('added', id);
 *   }
 * }
 * const app = ModuleManager.from([Notes]); // builds nothing
 * app.on('demo:Notes:added', (id) => console.log(id));
 * app.on('demo:Notes:*', ({ event, args }) => console.log(event, ...args));
 * app.getModule('demo:Notes').add('1'); // builds Notes
 * app.call('demo:Notes', 'add', '2');
 * ```
 */
export class ModuleManager<C extends ModuleClass> {
  /**
   * A manager of the given classes. Builds nothing. From a barrel, such as
   * `import * as modules from './modules/mod.ts'`, it takes every export that
   * extends {@link BaseModule} and has a string `static module`, and ignores
   * the rest.
   *
   * @param classes - The module classes.
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for a name with an empty
   *   part between colons, and `DUPLICATE_MODULE_NAME` for two classes with
   *   one name.
   */
  public static from<C extends ModuleClass>(
    classes: readonly C[],
  ): ModuleManager<C>;
  /**
   * The same, from a barrel.
   *
   * @param barrel - A module namespace object.
   */
  public static from<B extends object>(
    barrel: B & (B extends readonly unknown[] ? never : unknown),
  ): ModuleManager<Extract<B[keyof B], ModuleClass>>;
  public static from(source: object): ModuleManager<ModuleClass> {
    return new ModuleManager(source);
  }

  private readonly __modules = new Map<string, ModuleClass>();
  private readonly __built = new Map<string, BaseModule>();
  private readonly __building = new Set<string>();

  private constructor(source: object) {
    addEmitter(this);
    for (const found of Object.values(source)) {
      if (!(found?.prototype instanceof BaseModule)) continue;
      const name: unknown = found.module;
      if (typeof name !== 'string') continue;
      if (name.split(':').includes('')) {
        throw new ModuleError('INVALID_MODULE_NAME', { module: name });
      }
      // One class exported twice is one module.
      if ((this.__modules.get(name) ?? found) !== found) {
        throw new ModuleError('DUPLICATE_MODULE_NAME', { module: name });
      }
      this.__modules.set(name, found as ModuleClass);
    }
  }

  /**
   * Adds a listener, or each listener of an array, for `name:event`. The module
   * need not be built yet, and subscribing does not build it.
   *
   * For `name:*` the listener hears every event of that module: it gets one
   * object, `{ event, args }`, with the bare event name and the event's
   * arguments.
   *
   * @throws {TypeError} For a listener, or one of an array, that is not a
   *   function. Nothing of that call is then added.
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for a name without a colon
   *   or ending in one, and `MODULE_NOT_FOUND` when the part before the last
   *   colon is not a registered name.
   */
  public on<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    this.__checkListener('on', event, callback);
    this.__checkEvent(event);
    emitterOf(this).on(event, callback as EventCallback);
    return this;
  }

  /**
   * Like {@link ModuleManager.on}, but each listener fires at most once.
   *
   * @throws {TypeError} As {@link ModuleManager.on} does.
   * @throws {@link ModuleError} As {@link ModuleManager.on} does.
   */
  public once<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    this.__checkListener('once', event, callback);
    this.__checkEvent(event);
    emitterOf(this).once(event, callback as EventCallback);
    return this;
  }

  /**
   * Removes a listener, or each listener of an array.
   *
   * @throws {TypeError} Without a listener, which would remove every one, or
   *   for one that is not a function. Nothing of that call is then removed.
   * @throws {@link ModuleError} As {@link ModuleManager.on} does.
   */
  public off<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    this.__checkListener('off', event, callback);
    this.__checkEvent(event);
    emitterOf(this).off(event, callback as EventCallback);
    return this;
  }

  /**
   * Sets the one handler of errors from listeners run by `_emit`, replacing any
   * earlier one. It gets the full name of the event. Without it, and when it
   * throws or rejects, the error goes to `console.error`.
   */
  public onListenerError(
    handler: (event: string, error: unknown) => void,
  ): this {
    emitterOf(this).onError = handler;
    return this;
  }

  /**
   * The emits with listeners still running, as fresh copies. Under `_emit`
   * only a listener that returned a promise counts.
   */
  public running(): readonly RunningEvent[] {
    return emitterOf(this).running();
  }

  /**
   * Resolves with an empty list once no listener is running, those of events
   * emitted while waiting included. Never rejects. Never await it in a
   * listener, which would wait for itself.
   *
   * @param limit - Milliseconds after which it resolves with what is still
   *   running. Without it a listener that never settles is waited for forever.
   */
  public idle(limit?: number): Promise<readonly RunningEvent[]> {
    return emitterOf(this).idle(limit);
  }

  /** Whether a module is registered under `name`. */
  public hasModule(name: string): boolean {
    return this.__modules.has(name);
  }

  /**
   * The module registered under `name`, built on first use. What its
   * constructor throws is passed on, and the next use builds it again.
   *
   * @throws {@link ModuleError} `MODULE_NOT_FOUND` for an unregistered name,
   *   and `MODULE_BUILD_CYCLE` when it is asked for while being built.
   */
  public getModule<N extends ModuleName<C>>(name: N): Instance<C, N> {
    let module = this.__built.get(name);
    if (module === undefined) {
      module = this.__build(name);
      this.__built.set(name, module);
    }
    return module as Instance<C, N>;
  }

  /**
   * Calls a method of a module and returns what it returns. A public method is
   * a function on the module or its classes below {@link BaseModule}, under a
   * name that does not start with `_` and is not `constructor`. A getter that
   * returns a function type-checks but is refused.
   *
   * @throws {@link ModuleError} `METHOD_NOT_FOUND` for anything else, and what
   *   {@link ModuleManager.getModule} and the method throw.
   */
  public call<
    N extends ModuleName<C>,
    K extends MethodName<Instance<C, N>>,
  >(
    name: N,
    method: K,
    ...args: Args<Instance<C, N>[K]>
  ): Result<Instance<C, N>[K]> {
    const module = this.getModule(name) as BaseModule;
    const found = methodOf(module, method);
    if (found === undefined) {
      throw new ModuleError('METHOD_NOT_FOUND', { module: name, method });
    }
    return found.apply(module, args);
  }

  /** Refuses a listener, or one of an array, that is not a function. */
  private __checkListener(
    method: string,
    event: string,
    callback: unknown,
  ): void {
    for (const each of Array.isArray(callback) ? callback : [callback]) {
      if (typeof each !== 'function') {
        throw new TypeError(`${method}('${event}') needs a listener function`);
      }
    }
  }

  /** Refuses a name no registered module could emit under. */
  private __checkEvent(event: string): void {
    const colon = typeof event === 'string' ? event.lastIndexOf(':') : -1;
    const module = colon === -1 ? '' : event.slice(0, colon);
    if (colon === -1 || colon === event.length - 1) {
      throw new ModuleError('INVALID_EVENT_NAME', {
        module,
        event: String(event),
      });
    }
    if (!this.__modules.has(module)) {
      throw new ModuleError('MODULE_NOT_FOUND', { module });
    }
  }

  /** A new instance of the module under `name`, able to emit. */
  private __build(name: string): BaseModule {
    const Module = this.__modules.get(name) as
      | (new (app: ModuleManager<C>) => BaseModule)
      | undefined;
    if (Module === undefined) {
      throw new ModuleError('MODULE_NOT_FOUND', { module: name });
    }
    if (this.__building.has(name)) {
      throw new ModuleError('MODULE_BUILD_CYCLE', { module: name });
    }
    this.__building.add(name);
    try {
      const module = new Module(this);
      emitterOf(this).register(module, name);
      return module;
    } finally {
      this.__building.delete(name);
    }
  }
}
