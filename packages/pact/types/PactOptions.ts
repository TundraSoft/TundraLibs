import type { PBKDF2Hash } from '@tundralibs/crypt/digest';
import type { SigningKey } from '@tundralibs/crypt/JWT';
import type { PactCacheConfig } from './PactCacheConfig.ts';
import type { PactOAuthProviderConfig } from './PactOAuthProviderConfig.ts';
import type { PactPasskeyConfig } from './PactPasskeyConfig.ts';
import type { PactSessionSigningAlgorithm } from './PactSessionSigningAlgorithm.ts';

/**
 * Tunable behavior only — the structural definition (bits,
 * modulePermissions) lives on the class as readonly fields, not in the
 * option store.
 */
export type PactOptions = {
  /**
   * Prefix stamped on every generated token/secret (1-4 alphanumeric
   * characters).
   * @default 'pact'
   */
  secretPrefix?: string;
  /**
   * Hook-result caching — see {@link PactCacheConfig}. OPT-IN: leave
   * unset and every resolution hits the hooks. The cacher instance NAME
   * is deliberately not an option — see `Pact._cacheName`.
   */
  cache?: PactCacheConfig;
  /**
   * OAuth provider instances by name — see
   * {@link PactOAuthProviderConfig}. Clients are built eagerly at
   * construction so config errors surface immediately.
   */
  oauth?: Record<string, PactOAuthProviderConfig>;
  /**
   * Session behavior. `ttl` (minutes, absolute, never sliding) is the
   * session lifetime — under `strategy: 'JWT'` it becomes the
   * ACCESS-token lifetime while `refresh.ttl` bounds the family. The
   * JWT strategy requires an HS256 `secret` of at least 32 characters,
   * unless `signing` is set, and enables `refresh()` rotation with reuse
   * detection (`refresh.grace` seconds absorb concurrent-refresh races).
   * @default { ttl: 480, strategy: 'OPAQUE', refresh: { ttl: 10080, grace: 30 } }
   */
  session?: {
    ttl?: number;
    strategy?: 'OPAQUE' | 'JWT';
    secret?: string;
    refresh?: { ttl?: number; grace?: number };
    /**
     * Sign JWT-strategy tokens with `privateKey` under `algorithm` instead
     * of HS256 with `secret`, so other services can verify access tokens
     * with the public key alone (`Pact.jwks()` publishes it). Tokens carry
     * `kid` in their header — by default the RFC 7638 thumbprint of
     * `publicKey`. `previous` lists retired public keys whose tokens
     * still verify, for rotation. Requires `strategy: 'JWT'`. Keys are
     * loaded on first use: one that fails to load, or does not fit its
     * algorithm, throws `INVALID_OPTION` there.
     */
    signing?: {
      algorithm: PactSessionSigningAlgorithm;
      privateKey: SigningKey;
      publicKey: SigningKey;
      kid?: string;
      previous?: readonly {
        algorithm: PactSessionSigningAlgorithm;
        publicKey: SigningKey;
        kid?: string;
      }[];
    };
  };
  /**
   * Passkey (WebAuthn) relying-party configuration — see
   * {@link PactPasskeyConfig}. Configuring it enables the passkey
   * ceremony methods and makes the passkey hooks required at
   * construction, so misconfiguration fails at boot rather than
   * mid-request.
   *
   * One `Pact` serving several apps takes a map of site name to config.
   * Every ceremony call must then name its `site`, and uses only that
   * site's `rpId`, origins and settings. A map needs `rpId` stored on
   * every passkey, see {@link PactStoredPasskey.rpId}. An object with any
   * `PactPasskeyConfig` field is read as one config, so a site cannot
   * take a field's name.
   */
  passkeys?: PactPasskeyConfig | Readonly<Record<string, PactPasskeyConfig>>;
  /**
   * Never let a key or token do more than the user it belongs to: a check
   * passes only when its own grants and the owner's current grants both
   * pass it. `tokens` covers OAuth access tokens, `keys` API keys and
   * signing keys. A key without a `userId` is a service key and is not
   * limited.
   *
   * The owner is read through `getPrincipal` or `getUser`, and one of them
   * is required at construction where a limit applies. An app that does not
   * keep its users' permissions in pact must set `tokens: false`, or every
   * token is allowed nothing.
   *
   * With `keys` on, `issueApiKey` and `registerSigningKey` refuse grants
   * the owner does not hold, as `Pact.assertWithinOwner` does.
   * @default { keys: false, tokens: true }
   */
  ownerLimit?: { keys?: boolean; tokens?: boolean };
  /**
   * PBKDF2 settings for new password hashes (register, `setPassword`,
   * reset, and the dummy hash that equalizes unknown-user timing).
   * Stored hashes record their own count, so changing this never breaks
   * existing logins. Cloudflare Workers refuses more than 100 000
   * iterations, so a Workers deployment sets `iterations: 100_000`. Not
   * allowed together with the `hashPassword` / `verifyPassword` hooks.
   *
   * `pepper` is a server-side secret of at least 32 characters, kept out
   * of the database: new hashes are PBKDF2 over an HMAC of the password
   * under a key derived from it, stored with a `pepper$` prefix, so a
   * stolen table cannot be brute-forced without it. Hashes made before
   * the pepper still verify, and a login against one rewrites it
   * peppered through the `setPassword` hook when that hook exists.
   * Changing the pepper invalidates every peppered hash.
   * @default crypt's `pbkdf2Hash` defaults: 600 000 iterations of SHA-256
   */
  password?: { iterations?: number; hash?: PBKDF2Hash; pepper?: string };
  /**
   * Password-reset behavior; `ttl` is the reset-token validity window
   * in minutes.
   * @default { ttl: 15 }
   */
  reset?: { ttl?: number };
  /**
   * Email-verification behavior; `ttl` is the verification-token
   * validity window in minutes.
   * @default { ttl: 1440 }
   */
  verification?: { ttl?: number };
  /**
   * Magic-link behavior; `ttl` is the validity window in minutes for
   * `requestMagicLink` (both link tokens and 6-digit codes).
   * @default { ttl: 15 }
   */
  magicLink?: { ttl?: number };
  /**
   * TOTP brute-force limit for `verifyMFA`: at most `maxAttempts` attempts
   * per user per `window` minutes, after which it throws `MFA_LOCKED`
   * until the window ends. A successful verification resets the count.
   * `maxAttempts: 0` turns the limit off.
   * @default { maxAttempts: 5, window: 15 }
   */
  mfa?: { maxAttempts?: number; window?: number };
};
