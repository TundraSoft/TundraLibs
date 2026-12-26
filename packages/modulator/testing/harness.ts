import { emitterOf } from '../emitter.ts';
import { ModuleError } from '../errors/mod.ts';
import { ModuleManager } from '../ModuleManager.ts';
import type { ModuleClass, ModuleEvent } from '../types/mod.ts';
import type { Harness } from './types/mod.ts';

/**
 * A new manager of `classes`, sharing no module instance or event with any
 * other, a record of what its modules emit, and `emit`, which has one of them
 * emit. An event is recorded before its listeners run, so with none, or with one
 * that throws, it is there too.
 *
 * @param classes - Real module classes and stand-ins from `stub`.
 * @throws {@link ModuleError} As {@link ModuleManager.from} does.
 */
export function harness<C extends ModuleClass>(
  classes: readonly C[],
): Harness<C> {
  const app = ModuleManager.from(classes);
  const events: ModuleEvent[] = [];
  emitterOf(app).tap = (event) => events.push(event);
  const emit = (name: string, data?: unknown): Promise<void> => {
    const colon = name.lastIndexOf(':');
    if (colon === -1) {
      throw new ModuleError('INVALID_EVENT_NAME', { module: '', event: name });
    }
    const loose: ModuleManager<ModuleClass> = app;
    const module = loose.getModule(name.slice(0, colon)) as unknown as {
      _emit(event: string, data: unknown): Promise<void>;
    };
    return module._emit(name.slice(colon + 1), data);
  };
  return { app, events, emit };
}
