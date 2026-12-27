/**
 * @fileoverview {@link ModuleManager}, which builds an app's modules on first
 * use, reaches them by name and emits their events.
 *
 * @module
 */

import { BaseModule } from './BaseModule.ts';
import {
  addEmitter,
  emitterOf,
  find,
  isEventName,
  type Listener,
  type Owner,
} from './emitter.ts';
import { ModuleError } from './errors/mod.ts';
import type {
  EventsOf,
  MethodName,
  ModuleClass,
  RunningEvent,
} from './types/mod.ts';

// deno-lint-ignore no-explicit-any
type Fn = (...args: any[]) => any;
/** Name to module class. */
type Registry<C extends ModuleClass> = { [K in C as K['module']]: K };
type ModuleName<C extends ModuleClass> = keyof Registry<C> & string;
/** `unknown` is left when `N` is `any`, as when two managers are compared. */
type Instance<C extends ModuleClass, N extends ModuleName<C>> =
  Registry<C>[N] extends abstract new (app: never) => infer I
    // deno-lint-ignore no-explicit-any
    ? unknown extends I ? BaseModule<any> : I
    : never;
/** Whether `N` is known only as a `string`, and so are its methods. */
type IsLoose<C extends ModuleClass, N extends ModuleName<C>> = string extends
  (Registry<C>[N] & ModuleClass)['module'] ? true : false;
/** What `call` takes as a method of `N`. */
type Callable<C extends ModuleClass, N extends ModuleName<C>> =
  IsLoose<C, N> extends true ? string : MethodName<Instance<C, N>>;
/** The method `K` of `N`. */
type Method<C extends ModuleClass, N extends ModuleName<C>, K> =
  IsLoose<C, N> extends true ? (...args: unknown[]) => unknown
    : K extends keyof Instance<C, N> ? Extract<Instance<C, N>[K], Fn>
    : never;
type ListenerOf<C extends ModuleClass, K extends keyof EventsOf<C>> =
  | EventsOf<C>[K]
  | EventsOf<C>[K][];

/** A registered class, which `from` was given as one that can be built. */
type Concrete =
  & Pick<ModuleClass, 'events' | 'hears'>
  & (new (app: unknown) => BaseModule);
type Registered = Owner & { readonly type: Concrete };

/** The entry of a class named `name`, with its table as it is now. */
const register = (type: Concrete, name: string): Registered => {
  const events = new Map<string, string>();
  for (const event of Object.keys(type.events ?? {})) {
    if (!isEventName(event)) {
      throw new ModuleError('INVALID_EVENT_NAME', { module: name, event });
    }
    const lower = event.toLowerCase();
    if (events.has(lower)) {
      throw new ModuleError('DUPLICATE_EVENT_NAME', { module: name, event });
    }
    const full = `${name}:${event}`;
    events.set(event, full).set(lower, full);
  }
  return { name, events, type };
};

/**
 * The public method `name` of a module, or of a class given its prototype: the
 * first property of that name on it or its classes below {@link BaseModule},
 * when it holds a function. Getters are not read.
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

/** `error`, saying which entry of a `static hears` it is about. */
const cannotHear = (
  module: string,
  method: string,
  event: string,
  error: ModuleError,
): ModuleError =>
  new ModuleError(error.code, {
    ...error.context,
    message:
      `Module "${module}" cannot hear "${event}" in "${method}": ${error.message}`,
  });

/**
 * A manager of some of an app's classes, for `testing/`: a `static hears` may
 * name a module that is not among them, and what it says of that one is left
 * out. Not in `mod.ts`.
 */
export let fromSome: <C extends ModuleClass>(
  classes: readonly C[],
) => ModuleManager<C>;

/**
 * An app's modules by name, created with {@link ModuleManager.from}. Each is
 * built on first use, with the manager as its constructor argument, and that
 * instance is kept as long as the manager.
 *
 * Names of modules and events are matched ignoring case and always reported as
 * declared. The compiler compares them as written, so this helps only a name
 * known as a `string`, on a loosely typed manager. Method names are matched
 * exactly.
 *
 * The manager also emits what its modules `_emit`, under `name:event`, with the
 * name it registered the class under; only its own listeners hear it, first
 * those of that name, then those of `name:*`. A listener that throws or rejects
 * under `_emit` is reported to the {@link ModuleManager.onListenerError}
 * handler and the others still run. Under `_emitSync` the error reaches the
 * module and later listeners do not run.
 *
 * A method in a class's `static hears` is a listener as well. It runs before
 * those added with {@link ModuleManager.on}, and its module is built at the
 * first event it hears.
 *
 * @typeParam C - The union of the module classes it reaches.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule<{ added: { id: string } }> {
 *   public static readonly module = 'demo:Notes';
 *   public static readonly events = { added: 'A note was added' };
 *
 *   public add(id: string): void {
 *     this._emit('added', { id });
 *   }
 * }
 * const app = ModuleManager.from([Notes]); // builds nothing
 * app.on('demo:Notes:added', ({ data }) => console.log(data.id));
 * app.on('demo:Notes:*', ({ name, data }) => console.log(name, data));
 * app.getModule('demo:Notes').add('1'); // builds Notes
 * app.call('demo:Notes', 'add', '2');
 * ```
 */
export class ModuleManager<C extends ModuleClass> {
  /**
   * A manager of the given classes. Builds nothing. From a barrel, such as
   * `import * as modules from './modules/mod.ts'`, it takes every export that
   * extends {@link BaseModule} and has a string `static module`, and ignores
   * the rest. It then subscribes the methods in each `static hears`, so the
   * order of the classes does not matter.
   *
   * @param classes - The module classes.
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for a name with an empty
   *   part between colons, `DUPLICATE_MODULE_NAME` for two classes whose
   *   names are equal ignoring case, `INVALID_EVENT_NAME` for a key of a
   *   `static events` that is empty, has a colon or is `*`, and
   *   `DUPLICATE_EVENT_NAME` for two keys that differ only in case. For a
   *   `static hears`, `METHOD_NOT_FOUND` for a key that is not a public method
   *   of the class, and what {@link ModuleManager.on} throws for its events; the
   *   message names the module that hears, the method and the event.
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

  static {
    fromSome = (classes) => new ModuleManager(classes, true);
  }

  /** Read with `find`. */
  private readonly __modules = new Map<string, Registered>();
  private readonly __built = new Map<string, BaseModule>();
  private readonly __building = new Set<string>();

  private constructor(source: object, partial = false) {
    addEmitter(this);
    for (const found of Object.values(source)) {
      if (!(found?.prototype instanceof BaseModule)) continue;
      const name: unknown = found.module;
      if (typeof name !== 'string') continue;
      if (name.split(':').includes('')) {
        throw new ModuleError('INVALID_MODULE_NAME', { module: name });
      }
      // One class exported twice is one module.
      const lower = name.toLowerCase();
      const known = this.__modules.get(lower);
      if (known?.type === found) continue;
      if (known !== undefined) {
        throw new ModuleError('DUPLICATE_MODULE_NAME', { module: name });
      }
      const entry = register(found, name);
      this.__modules.set(name, entry).set(lower, entry);
    }
    for (const entry of new Set(this.__modules.values())) {
      this.__hear(entry, partial);
    }
  }

  /**
   * Adds a listener, or each listener of an array, for `name:event`. The module
   * need not be built yet, and subscribing does not build it. The listener is
   * kept under the declared name, so any casing reaches the same listeners.
   *
   * A listener gets one {@link ModuleEvent}, the same frozen object as every
   * other listener of that emit. For `name:*` it hears every event of that
   * module; checking `name` narrows `data`.
   *
   * @throws {TypeError} For a listener, or one of an array, that is not a
   *   function. Nothing of that call is then added.
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for a name without a colon
   *   or ending in one, `MODULE_NOT_FOUND` when the part before the last colon
   *   is not a registered name, and `EVENT_NOT_FOUND` when the part after it is
   *   neither in that module's `static events` nor `*`.
   */
  public on<K extends keyof EventsOf<C> & string>(
    event: K,
    callback: ListenerOf<C, K>,
  ): this {
    this.__checkListener('on', event, callback);
    emitterOf(this).on(this.__declared(event), callback as Listener);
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
    callback: ListenerOf<C, K>,
  ): this {
    this.__checkListener('once', event, callback);
    emitterOf(this).once(this.__declared(event), callback as Listener);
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
    callback: ListenerOf<C, K>,
  ): this {
    this.__checkListener('off', event, callback);
    emitterOf(this).off(this.__declared(event), callback as Listener);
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
   * Sets the one function through which every method in a `static hears` runs,
   * replacing any earlier one. It gets `run`, which calls the method, and the
   * emit waits for the promise it returns. A method whose `run` it does not call
   * is skipped. Listeners added with {@link ModuleManager.on} do not go through
   * it.
   *
   * @example
   * ```ts
   * declare const app: ModuleManager<never>;
   * declare function inJobContext<R>(work: () => R): R; // the application's own
   * app.wrapHearers((run) => inJobContext(run));
   * ```
   */
  public wrapHearers(
    wrap: (run: () => Promise<void>) => Promise<void>,
  ): this {
    emitterOf(this).wrap = wrap;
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

  /** Whether a module is registered under `name`, ignoring case. */
  public hasModule(name: string): boolean {
    return find(this.__modules, name) !== undefined;
  }

  /**
   * The module registered under `name`, built on first use. What its
   * constructor throws is passed on, and the next use builds it again.
   *
   * @throws {@link ModuleError} `MODULE_NOT_FOUND` for an unregistered name,
   *   and `MODULE_BUILD_CYCLE` when it is asked for while being built.
   */
  public getModule<N extends ModuleName<C>>(name: N): Instance<C, N> {
    return (this.__built.get(name) ?? this.__build(name)) as Instance<C, N>;
  }

  /**
   * Calls a method of a module and returns what it returns. A public method is
   * a function on the module or its classes below {@link BaseModule}, under a
   * name that does not start with `_` and is not `constructor`. A getter that
   * returns a function type-checks but is refused.
   *
   * For a name known only as a `string`, any method name type-checks, and the
   * arguments and the result are `unknown`.
   *
   * @throws {@link ModuleError} `METHOD_NOT_FOUND` for anything else, and what
   *   {@link ModuleManager.getModule} and the method throw.
   */
  public call<
    N extends ModuleName<C>,
    K extends Callable<C, N>,
  >(
    name: N,
    method: K,
    ...args: Parameters<Method<C, N, K>>
  ): ReturnType<Method<C, N, K>> {
    const module = this.getModule(name) as BaseModule;
    const found = methodOf(module, method);
    if (found === undefined) {
      const declared = find(this.__modules, name)!.name;
      throw new ModuleError('METHOD_NOT_FOUND', { module: declared, method });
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

  /** `event` as declared; refuses a name no registered module emits under. */
  private __declared(event: string): string {
    const colon = typeof event === 'string' ? event.lastIndexOf(':') : -1;
    const module = colon === -1 ? '' : event.slice(0, colon);
    const owner = find(this.__modules, module);
    if (colon === -1 || colon === event.length - 1) {
      throw new ModuleError('INVALID_EVENT_NAME', {
        module: owner?.name ?? module,
        event: String(event),
      });
    }
    if (owner === undefined) {
      throw new ModuleError('MODULE_NOT_FOUND', { module });
    }
    const bare = event.slice(colon + 1);
    if (bare === '*') return `${owner.name}:*`;
    const declared = find(owner.events, bare);
    if (declared === undefined) {
      throw new ModuleError('EVENT_NOT_FOUND', {
        module: owner.name,
        event: bare,
      });
    }
    return declared;
  }

  /**
   * Subscribes the methods that the class of `hearer` lists in `hears`; when
   * `partial`, not to a module that is not registered.
   */
  private __hear(hearer: Registered, partial: boolean): void {
    const { name, type } = hearer;
    const emitter = emitterOf(this);
    for (const [method, listed] of Object.entries(type.hears ?? {})) {
      const listener: Listener = (event) => {
        const run = (): unknown =>
          (this as ModuleManager<ModuleClass>).call(name, method, event);
        const { wrap } = emitter;
        if (wrap === undefined) return run();
        return wrap(async () => {
          await run();
        });
      };
      const events = [listed].flat();
      if (methodOf(type.prototype, method) === undefined) {
        const error = new ModuleError('METHOD_NOT_FOUND', {
          module: name,
          method,
        });
        throw cannotHear(name, method, events.join(', '), error);
      }
      for (const event of events) {
        try {
          // One listener is kept once per event, however many names cover it.
          for (const full of this.__expand(event, hearer)) {
            emitter.on(full, listener);
          }
        } catch (thrown) {
          const error = thrown as ModuleError;
          if (partial && error.code === 'MODULE_NOT_FOUND') continue;
          throw cannotHear(name, method, String(event), error);
        }
      }
    }
  }

  /** The full name of each event that `hearer` hears under `event`. */
  private __expand(event: string, hearer: Registered): Iterable<string> {
    if (event === '*') {
      return [...this.__modules.values()].flatMap((owner) =>
        owner === hearer ? [] : [...owner.events.values()]
      );
    }
    const declared = this.__declared(event);
    if (!declared.endsWith(':*')) return [declared];
    return find(this.__modules, declared.slice(0, -2))!.events.values();
  }

  /** The module under `name` in any casing, built if it is not yet. */
  private __build(name: string): BaseModule {
    const owner = find(this.__modules, name);
    if (owner === undefined) {
      throw new ModuleError('MODULE_NOT_FOUND', { module: name });
    }
    const built = this.__built.get(owner.name);
    if (built !== undefined) return built;
    if (this.__building.has(owner.name)) {
      throw new ModuleError('MODULE_BUILD_CYCLE', { module: owner.name });
    }
    this.__building.add(owner.name);
    try {
      const module = new owner.type(this);
      emitterOf(this).register(module, owner);
      this.__built.set(owner.name, module);
      return module;
    } finally {
      this.__building.delete(owner.name);
    }
  }
}
