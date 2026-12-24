import type { ModuleManager } from '../../ModuleManager.ts';
import type { EventsOf, ModuleClass } from '../../types/mod.ts';
import type { HarnessEvent } from './HarnessEvent.ts';

/** What `harness` returns. */
export type Harness<C extends ModuleClass> = {
  /** A manager of the harness's own classes. */
  readonly app: ModuleManager<C>;
  /** Every event its modules emitted so far, in order; it grows as they emit. */
  readonly events: readonly HarnessEvent[];
  /**
   * Has the module of `name:event` emit that event with `args`, building the
   * module first if needed. It goes through the module's own `_emit`, so it is
   * recorded in `events` and the promise is the one `_emit` returns.
   *
   * @throws {@link ModuleError} `INVALID_EVENT_NAME` for a name without a colon
   *   or whose last part no module can emit, such as `*`, and what
   *   {@link ModuleManager.getModule} throws.
   */
  emit<K extends Exclude<keyof EventsOf<C> & string, `${string}:*`>>(
    name: K,
    ...args: Parameters<EventsOf<C>[K]>
  ): Promise<void>;
};
