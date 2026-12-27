/**
 * @fileoverview {@link PactMiddlewareCore} — what `createPactMiddleware`
 * returns: the two framework-neutral halves every adapter wraps.
 *
 * @module
 */
import type { PactAuthContext, PermissionBits } from '../../types/mod.ts';
import type { PactMiddlewareDenial } from './PactMiddlewareDenial.ts';
import type { PactMiddlewareRequest } from './PactMiddlewareRequest.ts';
import type { PactMiddlewareVerdict } from './PactMiddlewareVerdict.ts';

/** The neutral core an adapter turns into framework handlers. */
export type PactMiddlewareCore<
  B extends PermissionBits = PermissionBits,
  M extends string = string,
> = {
  /**
   * The `WWW-Authenticate` value away from any `oauth` resource — one
   * challenge per accepted scheme. `challengeFor` knows the request.
   */
  readonly challenge: string;
  /**
   * The `url` of the `oauth` resource a request belongs to: `undefined` when
   * none has its path, `null` when one does but the request cannot be placed,
   * by its host or for a dot segment. A bearer token is refused on `null`, so
   * an adapter that reads a session cookie must not read it there either.
   */
  resourceOf(
    req: Pick<PactMiddlewareRequest, 'authority' | 'path'>,
  ): string | null | undefined;
  /**
   * The `WWW-Authenticate` value for one request, whether or not
   * `options.challenge` sends it: `challenge`, except at an `oauth`
   * resource. There a `Bearer` challenge naming the metadata document and
   * the scopes comes first, with `error` when it is `'invalid_token'` (a
   * token was presented and refused). `'insufficient_scope'` gives the
   * `Bearer` challenge of a 403 instead, alone.
   *
   * @param details.scopes - The scopes to name; the resource's by default.
   */
  challengeFor(
    req: Pick<PactMiddlewareRequest, 'authority' | 'path'>,
    details?: {
      error?: 'insufficient_scope' | 'invalid_token';
      scopes?: readonly string[];
    },
  ): string;
  /**
   * Extract the credential from `req` and authenticate it. Absent →
   * `{ ok: true, auth: undefined }` when `optional`, else a 401 denial;
   * present but invalid → a 401 denial, never `auth: undefined`. When
   * the response must be signed (HMAC caller) or encrypted (a caller who
   * sent a JWE, accepts one, or `encryption.required`), the ok verdict
   * carries a `respond()` to run on the finished response, and the
   * decrypted `body` when one arrived.
   */
  authenticate(
    req: PactMiddlewareRequest,
  ): Promise<PactMiddlewareVerdict<M, B>>;
  /**
   * A guard over an attached auth context: `undefined` to proceed, a 401
   * denial when `auth` is absent, a 403 denial when the grant is missing.
   * Typed by the instance; the catalog is checked when the guard is
   * built, so a typo fails at boot. Pass the request too when `oauth` is
   * on, so that 401 carries the resource's own challenge.
   */
  authorize(
    module: M,
    permission: keyof B & string,
  ): (
    auth: PactAuthContext<M, B> | undefined,
    req?: Pick<PactMiddlewareRequest, 'authority' | 'path'>,
  ) => Promise<PactMiddlewareDenial | undefined>;
};
