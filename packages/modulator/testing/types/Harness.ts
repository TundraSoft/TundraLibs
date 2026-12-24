import type { ModuleManager } from '../../ModuleManager.ts';
import type { ModuleClass } from '../../types/mod.ts';
import type { HarnessEvent } from './HarnessEvent.ts';

/** What `harness` returns. */
export type Harness<C extends ModuleClass> = {
  /** A manager of the harness's own classes. */
  readonly app: ModuleManager<C>;
  /** Every event its modules emitted so far, in order; it grows as they emit. */
  readonly events: readonly HarnessEvent[];
};
