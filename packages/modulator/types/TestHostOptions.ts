/**
 * @fileoverview {@link ModuleTestHostOptions} — what `testHost` takes.
 *
 * @module
 */

import type { DoctorContainer } from '@tundralibs/doctor';
import type { ModuleCaller } from './Caller.ts';
import type { ModuleHostOptions } from './HostOptions.ts';

/** The host's own options, with ports and a caller in place of a container. */
export type ModuleTestHostOptions = Omit<ModuleHostOptions, 'container'> & {
  /** Stock what the modules inject, in a container of this host alone. */
  readonly ports?: (container: DoctorContainer) => void;
  /** Who `get` and `command` act for. Left out, they are unscoped. */
  readonly caller?: ModuleCaller;
};
