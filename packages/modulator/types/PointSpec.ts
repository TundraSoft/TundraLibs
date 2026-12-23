/**
 * @fileoverview {@link ModulePointSpec} — one access point in a host's spec.
 *
 * @module
 */

import type { ModuleAccessPointOptions } from './AccessPointOptions.ts';
import type { ModuleOutput } from './Output.ts';

/** One access point as plain JSON. */
export type ModulePointSpec =
  & Pick<
    ModuleAccessPointOptions,
    'command' | 'permission' | 'open' | 'effect' | 'summary' | 'unlisted'
  >
  & {
    /**
     * JSON schema of the named input object `command()` takes. An upload is a
     * string of format `binary`.
     */
    input: Record<string, unknown>;
    /** The `paging()` input and the sizes that apply to it. */
    paging?: { input: string; size: number; maxSize: number };
    /** The limits of each `upload()` input, by its name. */
    uploads?: Record<string, { maxSize: number; types: string[] }>;
    /** `schema` describes one row. */
    output: { kind: ModuleOutput['kind']; schema?: Record<string, unknown> };
  };
