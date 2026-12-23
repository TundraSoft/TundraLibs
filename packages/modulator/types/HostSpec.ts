/**
 * @fileoverview {@link ModuleHostSpec} — everything a host offers.
 *
 * @module
 */

import type { ModuleJobSpec } from './JobSpec.ts';
import type { ModulePointSpec } from './PointSpec.ts';

/** Plain JSON, one entry per mounted module in mount order. */
export type ModuleHostSpec = {
  /** The version of this format. It rises when a reader would have to change. */
  version: 1;
  modules: {
    /** `namespace.name`. */
    module: string;
    description: string;
    /** The modules it says it asks. */
    asks: string[];
    points: ModulePointSpec[];
    events: { name: string; schema: Record<string, unknown> }[];
    jobs: ModuleJobSpec[];
  }[];
};
