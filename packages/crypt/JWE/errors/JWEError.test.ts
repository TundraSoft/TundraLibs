import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { JWEError, type JWEErrorReason, JWEErrorReasons } from './mod.ts';

describe('crypt.JWE.Error', () => {
  it('takes its message from the reason and keeps context and cause', () => {
    const cause = new Error('tag mismatch');
    const error = new JWEError('DECRYPTION_FAILED', { kid: 'k1' }, cause);

    asserts.assertInstanceOf(error, JWEError);
    asserts.assertEquals(error.name, 'JWEError');
    asserts.assertEquals(error.message, JWEErrorReasons.DECRYPTION_FAILED);
    asserts.assertEquals(error.context, {
      kid: 'k1',
      reason: 'DECRYPTION_FAILED',
    });
    asserts.assertStrictEquals(error.cause, cause);
  });

  it('falls back to a generic message for an unknown reason', () => {
    const error = new JWEError('NO_SUCH_REASON' as JWEErrorReason);

    asserts.assertEquals(error.message, 'JWE operation failed');
    asserts.assertEquals(error.context.reason, 'NO_SUCH_REASON');
  });
});
