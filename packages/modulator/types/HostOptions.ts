/**
 * @fileoverview {@link ModuleHostOptions} — what `createHost` takes.
 *
 * @module
 */

import type { DoctorContainer } from '@tundralibs/doctor';
import type { ModuleFailure } from './Failure.ts';
import type { ModuleClass } from './ModuleClass.ts';
import type { ModulePageSizes } from './PageSizes.ts';
import type { ModuleRun } from './Run.ts';
import type { ModuleRunEnd } from './RunEnd.ts';
import type { ModuleUnitOfWork } from './UnitOfWork.ts';

/** The modules to mount and where their ports come from. */
export type ModuleHostOptions = {
  /** Started in this order and stopped in reverse. */
  readonly modules: readonly ModuleClass[];
  /** This app's name. The system carries it as `app`, in a job and in `askAsSystem`. */
  readonly app?: string;
  /**
   * Supplies what the modules `inject()`, and receives the mounted
   * instances, so `inject(Products)` in it returns the mounted one.
   * @default a fresh child of the global `Doctor`
   */
  readonly container?: DoctorContainer;
  /**
   * Page sizes for this app, over what each module sets.
   * @default each module's own
   */
  readonly paging?: ModulePageSizes;
  /**
   * Whether every access point must say `permission` or `open`. `false` is
   * for an app without sign-in. A permission that is declared is judged
   * either way.
   * @default true
   */
  readonly requirePermission?: boolean;
  /**
   * Told about a failure no caller waits for, such as a listener that threw.
   * @default writes to `console.error`
   */
  readonly onFailure?: (failure: ModuleFailure) => void;
  /**
   * Called when a command or job begins, inner ones included. Return a
   * function to be called when it ends. It observes: it cannot change the
   * result, and what it throws goes to `onFailure`.
   */
  readonly onRun?: (
    run: ModuleRun,
  ) => void | ((end: ModuleRunEnd) => void);
  /**
   * Wraps the outermost `change` or `remove` command, once its permission
   * and input are accepted. Commands it calls join in.
   * @default none: each write stands alone
   */
  readonly unitOfWork?: ModuleUnitOfWork;
};
