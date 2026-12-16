/**
 * A passkey signature algorithm, by JWS name: ECDSA on P-256, P-384 or
 * P-521 (`ES256`, `ES384`, `ES512`), or RSASSA-PKCS1-v1_5 with SHA-256,
 * SHA-384 or SHA-512 (`RS256`, `RS384`, `RS512`).
 */
export type PactPasskeyAlgorithm =
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'RS256'
  | 'RS384'
  | 'RS512';
