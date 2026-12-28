/**
 * @fileoverview The default request-id generator behind
 * `Application.requestIdGenerator`.
 *
 * @module
 */

import { getProcessId } from '@tundralibs/compat/runtime';
import { sequenceID } from '@tundralibs/id';

/**
 * A `sequenceID()` counter whose ids also differ between isolates. Its
 * server part is the process id, zero on Cloudflare Workers, so isolates
 * started in the same second would mint the same ids: without a process id
 * a random value takes that part. Create on first use — Workers refuses
 * random values at global scope.
 */
export const createRequestIdSequence = (
  processId: number | null = getProcessId() ?? null,
): () => string => {
  const next = sequenceID();
  // Above bit 56, where sequenceID puts the process id.
  const isolate = processId === null
    ? BigInt(crypto.getRandomValues(new Uint32Array(1))[0]!) << 56n
    : 0n;
  return () => String(isolate + next());
};
