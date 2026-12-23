import type { ModuleEvent, ModuleEventInfo } from '../types/mod.ts';
import { recordMethod } from './registry.ts';

/**
 * {@link On}, once the change that emitted the event is kept: for what
 * cannot be undone, such as sending a mail. It runs outside the unit of work
 * and before the command settles, never when the unit is undone, and at once
 * when no unit is open. A command it calls opens a unit of its own.
 *
 * @throws {HostError} On a static, private or symbol-named method.
 */
// deno-lint-ignore no-explicit-any
export function OnKept<const E extends readonly ModuleEvent<any>[]>(
  ...events: E
): <This>(
  method: (
    this: This,
    payload: ReturnType<E[number]['schema']['parse']>,
    info: ModuleEventInfo,
  ) => unknown,
  context: ClassMethodDecoratorContext<This>,
) => void {
  return (_method, context) =>
    recordMethod(context, 'OnKept', { keptEvents: events });
}
