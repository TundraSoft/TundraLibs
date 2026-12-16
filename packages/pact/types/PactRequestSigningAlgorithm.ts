/**
 * @fileoverview {@link PactRequestSigningAlgorithm} — the JWS algorithm a
 * registered signing key verifies requests with.
 *
 * @module
 */

/**
 * A public-key request-signing algorithm, by JWS name (RFC 7518, RFC 8037):
 *
 * | Algorithm | Key                        | Signature                            |
 * | --------- | -------------------------- | ------------------------------------ |
 * | `EdDSA`   | Ed25519 (`OKP`)            | 64 bytes                             |
 * | `ES256`   | EC P-256, SHA-256          | raw `R‖S`, 64 bytes                  |
 * | `ES384`   | EC P-384, SHA-384          | raw `R‖S`, 96 bytes                  |
 * | `ES512`   | EC P-521, SHA-512          | raw `R‖S`, 132 bytes                 |
 * | `RS256`   | RSA ≥ 2048 bits, SHA-256   | RSASSA-PKCS1-v1_5                    |
 * | `PS256`   | RSA ≥ 2048 bits, SHA-256   | RSASSA-PSS, 32-byte salt             |
 *
 * Fixed per key at registration, never read off the request.
 */
export type PactRequestSigningAlgorithm =
  | 'EdDSA'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'RS256'
  | 'PS256';
