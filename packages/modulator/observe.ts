/**
 * @fileoverview Telling the host's `onRun` how a command or a job went.
 *
 * @module
 */

import { ModuleError } from './errors/mod.ts';
import type {
  ModuleFailure,
  ModuleHostOptions,
  ModuleRun,
  ModuleRunEnd,
} from './types/mod.ts';

/** Run `work` as `run`, with `onRun` told before and after. */
export async function observed<T>(
  onRun: ModuleHostOptions['onRun'],
  report: (failure: ModuleFailure) => void,
  run: ModuleRun,
  work: () => Promise<T>,
): Promise<T> {
  if (onRun === undefined) return await work();
  const safely = <R>(call: () => R): R | undefined => {
    try {
      return call();
    } catch (error) {
      const { name, module } = run;
      report({ source: 'observer', name, module, error });
    }
  };
  const end = safely(() => onRun(run));
  const from = performance.now();
  const tell = (outcome: ModuleRunEnd['outcome'], error?: unknown) =>
    safely(() =>
      end?.({ outcome, durationMs: performance.now() - from, error })
    );
  try {
    const result = await work();
    tell('done');
    return result;
  } catch (error) {
    tell(error instanceof ModuleError ? 'refused' : 'failed', error);
    throw error;
  }
}
