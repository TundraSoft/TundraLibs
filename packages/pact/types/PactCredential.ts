import type { PactHmacAlgorithm } from './PactHmacAlgorithm.ts';

/**
 * One per-request credential, EXTRACTED by the framework adapter — pact
 * never touches headers, cookies, or transport. `scheme` routes
 * validation inside `authenticate`.
 */
export type PactCredential =
  | { readonly scheme: 'BEARER'; readonly token: string }
  | {
    readonly scheme: 'BASIC';
    readonly identifier: string;
    readonly password: string;
  }
  | {
    readonly scheme: 'APIKEY';
    readonly keyId: string;
    readonly secret: string;
  }
  | {
    readonly scheme: 'HMAC';
    readonly keyId: string;
    /** Hex signature over `payload`, as produced by crypt's signHMAC. */
    readonly signature: string;
    /**
     * The canonicalized content the signature covers. Canonicalization
     * (which bytes of the request are signed, replay windows) is the
     * framework/application contract — pact never guesses transport
     * bytes.
     */
    readonly payload: string;
    /**
     * The digest the caller used. Fixed per deployment (the middleware
     * options), never read off the request. @default 'SHA-256'
     */
    readonly algorithm?: PactHmacAlgorithm;
  }
  | {
    readonly scheme: 'SIGNATURE';
    /** The id of a key registered with `registerSigningKey`. */
    readonly keyId: string;
    /**
     * Standard base64 (not base64url) of the signature bytes over
     * `payload`: raw `R‖S` for `ES*` (not DER), the 64-byte signature for
     * `EdDSA`, the RSA signature for `RS256`/`PS256`. The algorithm is the
     * stored key's, never the caller's.
     */
    readonly signature: string;
    /** The canonicalized content the signature covers, as for `HMAC`. */
    readonly payload: string;
  }
  | {
    readonly scheme: 'OAUTH';
    /** The OAuth access token as presented. */
    readonly token: string;
    /**
     * The address of the resource being called, from your configuration,
     * never from the request: a token issued for another one is refused.
     */
    readonly resource: string;
  };
