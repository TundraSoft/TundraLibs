import type { PactPasskeyAlgorithm } from './PactPasskeyAlgorithm.ts';

/**
 * The `options.passkeys` block — configuring it enables the four passkey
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
   * Accepted signature algorithms, by JWS name, in order of preference:
   * registration offers them to the authenticator in this order.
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
