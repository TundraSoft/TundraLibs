/**
 * @fileoverview {@link PactSessionSigningAlgorithm} — the asymmetric JWS
 * algorithm `session.signing` signs session tokens with.
 *
 * @module
 */

/** JWS algorithms for `session.signing` (RFC 7518, and RFC 8037 for EdDSA). */
export type PactSessionSigningAlgorithm =
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'EdDSA';
