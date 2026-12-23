/**
 * @fileoverview {@link ModulePagingSchema} — what `paging()` returns.
 *
 * @module
 */

import type { ModulePaging } from './Paging.ts';
import type { ModuleSchema } from './Schema.ts';

/** A paging input, marked so a host and a transport can tell it from others. */
export type ModulePagingSchema = ModuleSchema<ModulePaging> & {
  readonly paging: true;
};
