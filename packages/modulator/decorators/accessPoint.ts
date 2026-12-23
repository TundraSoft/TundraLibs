import type {
  ModuleAccessPointOptions,
  ModuleArgsMatch,
  ModuleSchema,
} from '../types/mod.ts';
import { recordMethod } from './registry.ts';

/**
 * Publish a method: it appears in the host's spec, runs by its `command`
 * name, and on every call, direct ones included, its permission is judged
 * and then each argument is validated before the method runs. The method
 * receives what the schemas return. It must return a promise, because the
 * checks may.
 *
 * @throws {HostError} On a static, private or symbol-named method.
 */
export function AccessPoint<
  const I extends Record<string, ModuleSchema>,
  O,
>(options: ModuleAccessPointOptions<I, O>): <This, A extends unknown[]>(
  method:
    & ((this: This, ...args: A) => Promise<NoInfer<O>>)
    & ModuleArgsMatch<A, I>,
  context: ClassMethodDecoratorContext<This>,
) => void {
  return (_method, context) =>
    recordMethod(context, 'AccessPoint', { point: options });
}
