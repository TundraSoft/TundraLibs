/**
 * @fileoverview {@link ModuleJobSpec} — one job in a host's spec.
 *
 * @module
 */

import type { ModuleJobOptions } from './JobOptions.ts';

/** One job as plain JSON. */
export type ModuleJobSpec = ModuleJobOptions & {
  /** The owning module, `catalog.Products`. */
  module: string;
};
