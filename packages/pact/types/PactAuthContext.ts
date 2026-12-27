import type { PactBoundPrincipal } from './PactBoundPrincipal.ts';
import type { PactStoredAccessToken } from './PactStoredAccessToken.ts';
import type { PactStoredSession } from './PactStoredSession.ts';
import type { PermissionBits } from './PermissionBits.ts';

/**
 * The per-request authentication envelope: the resolved principal plus
 * HOW this request proved itself. Produced fresh on every
 * `authenticate` call (the principal inside may come from cache) —
 * policy like "sessions only, no API keys" branches here, never on the
 * principal, which stays scheme-agnostic and cacheable. The principal
 * is bound: `ctx.principal.assert(module, permission)` checks against
 * the already-resolved grants with no extra store round-trip.
 */
export type PactAuthContext<
  M extends string = string,
  B extends PermissionBits = PermissionBits,
> = {
  readonly principal: PactBoundPrincipal<M, B>;
  readonly via:
    | 'APIKEY'
    | 'BASIC'
    | 'HMAC'
    | 'OAUTH'
    | 'SESSION'
    | 'SIGNATURE';
  /** The session id (token sha-256); present when `via` is 'SESSION'. */
  readonly sessionId?: string;
  /**
   * The stored session record this request authenticated against;
   * present when `via` is 'SESSION' under either strategy (under `JWT`
   * it is the refresh-family record). With the session hooks and a
   * `session` cache TTL it may be a cached copy up to that TTL stale.
   * `metadata` is the app's own data, as passed to `createSession` or
   * stored by the hooks.
   */
  readonly session?: PactStoredSession;
  /** The stored access-token record; present when `via` is 'OAUTH'. */
  readonly token?: PactStoredAccessToken;
};
