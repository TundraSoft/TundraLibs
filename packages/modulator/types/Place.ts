/**
 * @fileoverview {@link ModulePlace} — where a caller acts, without who it is.
 *
 * @module
 */

import type { ModuleCaller } from './Caller.ts';

/** The app, tenant, language and time zone a system caller acts in. */
export type ModulePlace = Pick<
  ModuleCaller,
  'app' | 'tenant' | 'locale' | 'timeZone'
>;
