/**
 * @fileoverview {@link ModuleClass} — a module's class, as a host takes it.
 *
 * @module
 */

import type { BaseModule } from '../BaseModule.ts';

/** A concrete module class; its dependencies come through `inject()`. */
export type ModuleClass<T extends BaseModule = BaseModule> = new () => T;
