/**
 * @fileoverview Where the decorators record what they saw. Method records
 * are kept per instance, by method name: an initializer writes them while
 * the instance is constructed. So an override in a subclass keeps the
 * permission and input checks of the method it replaces.
 *
 * @module
 */

import { HostError } from '../errors/mod.ts';
import type {
  ModuleAccessPointOptions,
  ModuleEvent,
  ModuleJobOptions,
  ModuleOptions,
} from '../types/mod.ts';

/** What the method decorators said about one method. */
export type MethodRecord = {
  point?: ModuleAccessPointOptions;
  job?: ModuleJobOptions;
  events?: readonly ModuleEvent[];
  keptEvents?: readonly ModuleEvent[];
};

const modules = new WeakMap<object, ModuleOptions>();
const methods = new WeakMap<object, Map<string, MethodRecord>>();

/** Record a class's `@Module`. */
export const recordModule = (target: object, options: ModuleOptions): void => {
  modules.set(target, options);
};

/** A class's own `@Module`; a subclass needs its own. */
export const moduleOf = (target: object): ModuleOptions | undefined =>
  modules.get(target);

/** Every decorated method of `instance`. */
export const methodsOf = (
  instance: object,
): ReadonlyMap<string, MethodRecord> => methods.get(instance) ?? new Map();

/**
 * Add `record` to the decorated method of every new instance.
 *
 * @throws {HostError} On a static, private or symbol-named method, which no
 *   host could call.
 */
export function recordMethod<This>(
  context: ClassMethodDecoratorContext<This>,
  decorator: string,
  record: MethodRecord,
): void {
  const { name } = context;
  if (context.static || context.private || typeof name !== 'string') {
    throw new HostError(
      `@${decorator} on ${String(name)}: only a public instance method`,
    );
  }
  context.addInitializer(function (this: This) {
    const own = methods.get(this as object) ?? new Map<string, MethodRecord>();
    methods.set(this as object, own.set(name, { ...own.get(name), ...record }));
  });
}
