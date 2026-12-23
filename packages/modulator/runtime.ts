/**
 * @fileoverview Refusing a runtime that lacks what a feature needs.
 *
 * @module
 */

import type { Runtime } from '@tundralibs/compat/runtime';

/**
 * @throws {UnsupportedRuntimeError} Always. compat's barrel carries servers
 *   and sockets, so it is loaded only here.
 */
export async function refuseRuntime(
  operation: string,
  runtime: Runtime,
  details: string,
): Promise<never> {
  const { UnsupportedRuntimeError } = await import('@tundralibs/compat');
  throw new UnsupportedRuntimeError(operation, runtime, details);
}
