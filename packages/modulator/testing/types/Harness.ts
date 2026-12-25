import type { ModuleManager } from '../../ModuleManager.ts';
import type { EventsOf, ModuleClass, ModuleEvent } from '../../types/mod.ts';

/** What `emit` takes after the name of the event that `L` listens to. */
type Payload<L> = L extends (event: infer V extends ModuleEvent) => unknown
  ? undefined extends V['data'] ? [data?: V['data']] : [data: V['data']]
  : never;

/** What `harness` returns. */
export type Harness<C extends ModuleClass> = {
  /** A manager of the harness's own classes. */
  readonly app: ModuleManager<C>;
  /**
   * Every event its modules emitted so far, in order, as the objects their
   * listeners got; it grows as they emit.
   */
  readonly events: readonly ModuleEvent[];
  /**
   * Has the module of `name:event` emit that event with `data`, building the
   * module first if needed. It goes through the module's own `_emit`, so it is
   * recorded in `events` and the promise is the one `_emit` returns. `name` is
   * matched ignoring case.
   *
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for a name without a colon
   *   or whose last part no module can emit, such as `*`, `EVENT_NOT_FOUND`
   *   for an event that module does not list, and what
   *   {@link ModuleManager.getModule} throws.
   */
  emit<K extends Exclude<keyof EventsOf<C> & string, `${string}:*`>>(
    name: K,
    ...data: Payload<EventsOf<C>[K]>
  ): Promise<void>;
};
