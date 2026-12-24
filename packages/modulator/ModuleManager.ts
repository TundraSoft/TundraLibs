/**
 * @fileoverview {@link ModuleManager}, which builds an app's modules on first
 * use, reaches them by name and emits their events.
 *
 * @module
 */

import type { EventCallback } from '@tundralibs/utils';
import { BaseModule } from './BaseModule.ts';
import { EMITTER, Emitter } from './emitter.ts';
import { ModuleError } from './errors/mod.ts';

// deno-lint-ignore no-explicit-any
type Fn = (...args: any[]) => any;
/** A class {@link ModuleManager.from} registers. */
type ModuleClass =
  // deno-lint-ignore no-explicit-any
  & (abstract new (app: any) => BaseModule<any>)
  & { readonly module: string };
/** Name to module class. */
type Registry<C extends ModuleClass> = { [K in C as K['module']]: K };
type ModuleName<C extends ModuleClass> = keyof Registry<C> & string;
type Instance<C extends ModuleClass, N extends ModuleName<C>> =
  Registry<C>[N] extends abstract new (app: never) => infer I ? I : never;
type MethodName<T> =
  & {
    [K in keyof T]: K extends `_${string}` ? never
      : T[K] extends Fn ? K
      : never;
  }[keyof T]
  & string;
type Args<F> = F extends Fn ? Parameters<F> : never;
type Result<F> = F extends Fn ? ReturnType<F> : never;
/** One class's events under `name:event`; a name with a colon is left out. */
type EventsOfModule<C> = C extends ModuleClass
  ? InstanceType<C> extends { eventTypes?: infer E } ? {
      [
        K in keyof E & string as K extends `${string}:${string}` ? never
          : `${C['module']}:${K}`
      ]: E[K];
    }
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
 * name it registered the class under; only its own listeners hear it. A
 * listener that throws or rejects under `_emit` is reported to `console.error`
 * and the others still run. Under `_emitSync` the error reaches the module and
 * later listeners do not run.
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
  /** @param barrel - A module namespace object. */
  public static from<B extends object>(
    barrel: B & (B extends readonly unknown[] ? never : unknown),
  ): ModuleManager<Extract<B[keyof B], ModuleClass>>;
  public static from(source: object): ModuleManager<ModuleClass> {
    return new ModuleManager(source);
  }

  /** @ignore */
  public readonly [EMITTER]: Emitter = new Emitter();

  private readonly __modules = new Map<string, ModuleClass>();
  private readonly __built = new Map<string, BaseModule>();
  private readonly __building = new Set<string>();

  private constructor(source: object) {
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
   * need not be built yet.
   */
  public on<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    this[EMITTER].on(event, callback as EventCallback);
    return this;
  }

  /** Like {@link ModuleManager.on}, but each listener fires at most once. */
  public once<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    this[EMITTER].once(event, callback as EventCallback);
    return this;
  }

  /**
   * Removes a listener, or each listener of an array.
   *
   * @throws {TypeError} Without a listener, which would remove every one.
   */
  public off<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: Listener<C, K>,
  ): this {
    if (callback === undefined) {
      throw new TypeError(`off('${event}') needs the listener to remove`);
    }
    this[EMITTER].off(event, callback as EventCallback);
    return this;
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
   * name that does not start with `_` and is not `constructor`.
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
      this[EMITTER].register(module, name);
      return module;
    } finally {
      this.__building.delete(name);
    }
  }
}
