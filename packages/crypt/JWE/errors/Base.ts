/**
 * @fileoverview Base error class for `@tundralibs/crypt/JWE`.
 *
 * `JWEError` is the only error the JWE module raises. Extends `BaseError`
 * from `@tundralibs/utils` for typed `context`, cause chains, and JSON
 * serialisation.
 *
 * @module
 */

import { BaseError } from '@tundralibs/utils';
import { type JWEErrorReason, JWEErrorReasons } from './JWEErrorReasons.ts';

/** Metadata attached to every {@link JWEError}. */
export type JWEErrorMeta = {
  /** Why the operation refused, one of {@link JWEErrorReasons}. */
  reason: JWEErrorReason;
} & Record<string, unknown>;

/**
 * Thrown by every JWE function on any failure. Branch on
 * `error.context.reason`.
 *
 * @template M - Error metadata type extending {@link JWEErrorMeta}.
 *
 * @example
 * ```ts
 * import { decryptJWE } from '@tundralibs/crypt/JWE';
 *
 * declare const jwe: string;
 * declare const key: Uint8Array;
 *
 * try {
 *   await decryptJWE(jwe, key, { encryptions: ['A256GCM'] });
 * } catch (e) {
 *   if (e instanceof JWEError && e.context.reason === 'DECRYPTION_FAILED') {
 *     // wrong key, or the token was altered
 *   }
 * }
 * ```
 */
export class JWEError<M extends JWEErrorMeta = JWEErrorMeta>
  extends BaseError<M> {
  /** @ignore */
  static override readonly errorName: string = 'JWEError';

  /**
   * Build the error from a reason, which selects the message.
   *
   * @param reason - A {@link JWEErrorReasons} key, exposed as `context.reason`
   * @param meta - Extra context
   * @param cause - Underlying error that triggered this one, if any
   */
  constructor(reason: JWEErrorReason, meta?: Omit<M, 'reason'>, cause?: Error) {
    super(
      JWEErrorReasons[reason] ?? 'JWE operation failed',
      { ...meta, reason } as M,
      cause,
    );
  }
}
