import { emitterOf } from '../emitter.ts';
import { ModuleManager } from '../ModuleManager.ts';
import type { ModuleClass } from '../types/mod.ts';
import type { Harness, HarnessEvent } from './types/mod.ts';

/**
 * A new manager of `classes`, sharing no module instance or event with any
 * other, and a record of what its modules emit. An event is recorded before its
 * listeners run, so with none, or with one that throws, it is there too.
 *
 * @param classes - Real module classes and stand-ins from `stub`.
 * @throws {@link ModuleError} As {@link ModuleManager.from} does.
 */
export function harness<C extends ModuleClass>(
  classes: readonly C[],
): Harness<C> {
  const app = ModuleManager.from(classes);
  const events: HarnessEvent[] = [];
  emitterOf(app).tap = (name, args) => events.push({ name, args });
  return { app, events };
}
