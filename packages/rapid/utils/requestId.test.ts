/**
 * @fileoverview createRequestIdSequence — ids stay distinct without a pid.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { createRequestIdSequence } from './requestId.ts';

describe('rapid.utils.createRequestIdSequence', () => {
  it('two isolates without a process id do not mint the same ids', () => {
    // Both are created within one second, as two cold isolates can be.
    const first = createRequestIdSequence(null);
    const second = createRequestIdSequence(null);
    asserts.assertNotEquals(first(), second());
  });

  it('counts up from one server part', () => {
    const next = createRequestIdSequence(null);
    asserts.assertEquals(BigInt(next()) + 1n, BigInt(next()));
  });
});
