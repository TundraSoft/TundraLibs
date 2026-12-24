/**
 * @fileoverview {@link ModuleManager}, which builds an app's modules on first
 * use and reaches them by name.
 *
 * @module
 */

import { BaseModule } from './BaseModule.ts';
import { ModuleError } from './errors/mod.ts';

// deno-lint-ignore no-explicit-any
type Fn = (...args: any[]) => any;
// deno-lint-ignore no-explicit-any
type ModuleClass<M> = new (app: ModuleManager<any>) => M;
/** Each key must be the `name` its class declares. */
type Registry<R> = {
  [K in keyof R]: ModuleClass<BaseModule & { readonly name: K }>;
};
type MethodName<T> =
  & {
    [K in keyof T]: K extends `_${string}` ? never
      : T[K] extends Fn ? K
      : never;
  }[keyof T]
  & string;
type Args<F> = F extends Fn ? Parameters<F> : never;
type Result<F> = F extends Fn ? ReturnType<F> : never;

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
 * An app's modules by name. Each is built on first use, with the manager as its
 * constructor argument, and that instance is kept as long as the manager.
 *
 * @typeParam R - The map of name to module class. A key must equal the `name`
 *   its class declares.
 *
 * @example
 * ```ts
 * class Notes extends BaseModule {
 *   public readonly name = 'demo:Notes';
 *
 *   public count(): number {
 *     return 0;
 *   }
 * }
 * const app = new ModuleManager({ 'demo:Notes': Notes }); // builds nothing
 * app.getModule('demo:Notes').count(); // builds Notes
 * app.call('demo:Notes', 'count');
 * ```
 */
export class ModuleManager<R extends Registry<R>> {
  private readonly __modules: R;
  private readonly __built = new Map<string, BaseModule>();
  private readonly __building = new Set<string>();

  /**
   * Builds nothing. The map is copied.
   *
   * @param modules - Map of name to module class.
   * @throws {@link ModuleError} `INVALID_MODULE_NAME` for a name with an empty
   *   part between colons.
   */
  public constructor(modules: R) {
    for (const name of Object.keys(modules)) {
      if (name.split(':').includes('')) {
        throw new ModuleError('INVALID_MODULE_NAME', { module: name });
      }
    }
    this.__modules = { ...modules };
  }

  /** Whether a module is registered under `name`. */
  public hasModule(name: string): name is keyof R & string {
    return typeof name === 'string' && Object.hasOwn(this.__modules, name);
  }

  /**
   * The module registered under `name`, built on first use. What its
   * constructor throws is passed on, and the next use builds it again.
   *
   * @throws {@link ModuleError} `MODULE_NOT_FOUND` for an unregistered name,
   *   `MODULE_NAME_MISMATCH` when the module declares another name, and
   *   `MODULE_BUILD_CYCLE` when it is asked for while being built.
   */
  public getModule<N extends keyof R & string>(name: N): InstanceType<R[N]> {
    let module = this.__built.get(name);
    if (module === undefined) {
      module = this.__build(name);
      this.__built.set(name, module);
    }
    return module as InstanceType<R[N]>;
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
    N extends keyof R & string,
    K extends MethodName<InstanceType<R[N]>>,
  >(
    name: N,
    method: K,
    ...args: Args<InstanceType<R[N]>[K]>
  ): Result<InstanceType<R[N]>[K]> {
    const module = this.getModule(name) as BaseModule;
    const found = methodOf(module, method);
    if (found === undefined) {
      throw new ModuleError('METHOD_NOT_FOUND', { module: name, method });
    }
    return found.apply(module, args);
  }

  private __build(name: string): BaseModule {
    if (!this.hasModule(name)) {
      throw new ModuleError('MODULE_NOT_FOUND', { module: name });
    }
    if (this.__building.has(name)) {
      throw new ModuleError('MODULE_BUILD_CYCLE', { module: name });
    }
    this.__building.add(name);
    try {
      const Module = this.__modules[name] as ModuleClass<BaseModule>;
      const module = new Module(this);
      if (module.name !== name) {
        throw new ModuleError('MODULE_NAME_MISMATCH', {
          module: name,
          declared: module.name,
        });
      }
      return module;
    } finally {
      this.__building.delete(name);
    }
  }
}
