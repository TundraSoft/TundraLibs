/**
 * @fileoverview {@link ModuleOptions} — what `@Module` takes.
 *
 * @module
 */

import type { ModuleEvent } from './Event.ts';
import type { ModuleClass } from './ModuleClass.ts';
import type { ModulePageSizes } from './PageSizes.ts';

/** The description of one module. `namespace.name` is unique in a host. */
export type ModuleOptions = {
  readonly namespace: string;
  readonly name: string;
  readonly description: string;
  /** The events this module may emit. */
  // deno-lint-ignore no-explicit-any
  readonly events?: readonly ModuleEvent<any>[];
  /**
   * The modules this one asks. A host refuses to start without them. `ask`
   * also reaches a mounted module that is not listed.
   */
  readonly asks?: readonly ModuleClass[];
  /** Page sizes for this module's lists. */
  readonly paging?: ModulePageSizes;
};
