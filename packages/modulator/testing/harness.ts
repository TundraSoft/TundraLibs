import { emitterOf, find } from '../emitter.ts';
import { ModuleError } from '../errors/mod.ts';
import { fromSome, type ModuleManager } from '../ModuleManager.ts';
import type { ModuleClass, ModuleEvent } from '../types/mod.ts';
import type { Harness, HarnessOptions } from './types/mod.ts';

/** `fake` under the name of `real`, with the events of both. */
const standIn = (real: ModuleClass, fake: ModuleClass): ModuleClass => {
  const table: Record<string, string> = { ...real.events };
  const known = new Set(Object.keys(table).map((event) => event.toLowerCase()));
  for (const [event, text] of Object.entries(fake.events ?? {})) {
    if (!known.has(event.toLowerCase())) table[event] = text;
  }
  return class StandIn extends fake {
    public static override readonly module = real.module;
    public static override readonly events = table;
  };
};

/** `classes`, with each of `replace` in the place of the one with its name. */
const withReplaced = (
  classes: readonly ModuleClass[],
  replace: readonly ModuleClass[],
): ModuleClass[] => {
  const left = new Map<string, ModuleClass>();
  for (const fake of replace) {
    const { module } = fake;
    if (find(left, module) !== undefined) {
      throw new ModuleError('DUPLICATE_MODULE_NAME', { module });
    }
    left.set(module.toLowerCase(), fake);
  }
  // A set, since one class listed twice is one module.
  const list = [...new Set(classes)].map((real) => {
    const fake = find(left, real.module);
    if (fake === undefined) return real;
    // A second class of the name stays, and the manager refuses the two.
    left.delete(real.module.toLowerCase());
    return standIn(real, fake);
  });
  const [unmatched] = left.values();
  if (unmatched !== undefined) {
    const { module } = unmatched;
    throw new ModuleError('MODULE_NOT_FOUND', { module });
  }
  return list;
};

/**
 * A new manager of `classes`, sharing no module instance or event with any
 * other, a record of what its modules emit, and `emit`, which has one of them
 * emit. An event is recorded before its listeners run, so with none, or with one
 * that throws, it is there too.
 *
 * Nothing is built until it is used, so `classes` can be every module of the
 * app, with those the test must not run in `replace`. It can also be the one
 * class under test: what a `static hears` says of a module that is not there is
 * left out.
 *
 * @param classes - Real module classes and stand-ins from `stub`.
 * @param options - Classes to put in the place of some of `classes`.
 * @throws {@link ModuleError} As {@link ModuleManager.from} does, except for a
 *   `static hears` that names a module that is not there. `MODULE_NOT_FOUND` for
 *   a replacement whose name no class has, and `DUPLICATE_MODULE_NAME` for two
 *   of one name.
 */
export function harness<C extends ModuleClass>(
  classes: readonly C[],
  options: HarnessOptions<NoInfer<C>> = {},
): Harness<C> {
  // A replacement has the name of the class it stands for, and its type.
  const { replace } = options;
  const app = fromSome(
    replace === undefined ? classes : withReplaced(classes, replace) as C[],
  );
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
