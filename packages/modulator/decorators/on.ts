import type { ModuleEvent, ModuleEventInfo } from '../types/mod.ts';
import { recordMethod } from './registry.ts';

/**
 * Run a method when another module emits one of `events`. It runs acting
 * for the emitting caller, before the emitter's `emit` settles, and inside
 * its unit of work: the change can still be undone. {@link OnKept} waits.
 *
 * @throws {HostError} On a static, private or symbol-named method.
 */
// deno-lint-ignore no-explicit-any
export function On<const E extends readonly ModuleEvent<any>[]>(
  ...events: E
): <This>(
  method: (
    this: This,
    payload: ReturnType<E[number]['schema']['parse']>,
    info: ModuleEventInfo,
  ) => unknown,
  context: ClassMethodDecoratorContext<This>,
) => void {
  return (_method, context) => recordMethod(context, 'On', { events });
}
