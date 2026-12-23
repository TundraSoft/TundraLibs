/**
 * @fileoverview {@link ModuleRun} — one command or job being run.
 *
 * @module
 */

import type { ModuleAccessPointOptions } from './AccessPointOptions.ts';
import type { ModuleCaller } from './Caller.ts';

/** What the host's `onRun` is told when a command or a job begins. */
export type ModuleRun = {
  readonly kind: 'command' | 'job';
  /** The command's or the job's name. */
  readonly name: string;
  /** `namespace.name` of its module. */
  readonly module: string;
  /** What the command does; `undefined` for a job. */
  readonly effect?: ModuleAccessPointOptions['effect'];
  /** Who it acts for; `undefined` when unscoped. */
  readonly caller?: ModuleCaller;
  /** Who was acting when `askAsSystem` raised the call to `SYSTEM`. */
  readonly raisedFrom?: ModuleCaller;
  /** The run this one is part of: the same object `onRun` got for it. */
  readonly parent?: ModuleRun;
};
