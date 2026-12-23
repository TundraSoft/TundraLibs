/**
 * @fileoverview {@link ModuleOperation} — an access point as a transport
 * needs it.
 *
 * @module
 */

import type { ModuleAccessPointOptions } from './AccessPointOptions.ts';

/** What `host.operation()` returns: the declaration and where it is. */
export type ModuleOperation = ModuleAccessPointOptions & {
  /** `namespace.name` of the module. */
  readonly module: string;
  /** The name of the `paging()` input, when there is one. */
  readonly pagingInput?: string;
};
