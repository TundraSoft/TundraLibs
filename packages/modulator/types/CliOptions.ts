/**
 * @fileoverview {@link ModuleCliOptions} — what `runCli` takes.
 *
 * @module
 */

import type { ModuleCaller } from './Caller.ts';
import type { ModuleCliIo } from './CliIo.ts';

/** What to run and for whom. */
export type ModuleCliOptions = {
  /**
   * The command and its flags.
   * @default the arguments of the process
   */
  readonly args?: readonly string[];
  /** Who runs it. Left out, only open commands run. */
  readonly caller?: ModuleCaller;
  /**
   * The program's name in the help text.
   * @default 'run'
   */
  readonly name?: string;
  /** @default the process's standard streams */
  readonly io?: Partial<ModuleCliIo>;
};
