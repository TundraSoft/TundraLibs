import type { ModuleJobOptions } from '../types/mod.ts';
import { recordMethod } from './registry.ts';

/**
 * Make a method a job. It runs as `SYSTEM`, only when a process calls the
 * host's `startJobs()` or `runJob()`.
 *
 * @throws {HostError} On a static, private or symbol-named method.
 */
export function Job(options: ModuleJobOptions): <This>(
  method: (this: This) => unknown,
  context: ClassMethodDecoratorContext<This>,
) => void {
  return (_method, context) => recordMethod(context, 'Job', { job: options });
}
