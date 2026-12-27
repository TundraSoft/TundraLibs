import type { PactPasskeyAlgorithm } from './PactPasskeyAlgorithm.ts';

/**
 * One passkey relying party: the `options.passkeys` block, or one site
 * when that option is a map of sites. Configuring it enables the passkey
 * ceremony methods and makes their hooks required at construction.
 * Values follow pact's convention of uppercase option enums; pact maps
 * them to the lowercase WebAuthn wire values.
 */
export type PactPasskeyConfig = {
  /** The relying-party id credentials are scoped to (a registrable
   * domain, e.g. `example.com`). */
  rpId: string;
  /** Human-readable relying-party name shown by authenticator UIs. */
  rpName: string;
  /** Exact-match allowed values for the client's `origin`
   * (e.g. `https://app.example.com`). */
  origins: readonly string[];
  /**
   * Server-side stance on user verification (PIN/biometric):
   * `'REQUIRED'` rejects registrations and assertions without the UV
   * flag; `'PREFERRED'`/`'DISCOURAGED'` only shape the client hint and
   * accept user presence alone. A passkey login replaces both the
   * password and the second factor, so the default demands verification.
   *
   * @default 'REQUIRED'
   */
  userVerification?: 'REQUIRED' | 'PREFERRED' | 'DISCOURAGED';
  /**
   * Signature algorithms accepted at registration, by JWS name, in order
   * of preference: they are offered to the authenticator in this order.
   * Login verifies with the algorithm stored on the passkey, so removing
   * one here does not disable passkeys already registered with it.
   *
   * @default ['ES256', 'RS256']
   */
  algorithms?: readonly PactPasskeyAlgorithm[];
  /**
   * Client-side ceremony timeout hint, in milliseconds.
   *
   * @default 60000
   */
  timeout?: number;
};
