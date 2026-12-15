import type { PactOAuthClientAuth } from './PactOAuthClientAuth.ts';
import type { PactOAuthProfileNormalizer } from './PactOAuthProfileNormalizer.ts';

/**
 * One provider preset — endpoints, default scopes, and the profile
 * normalizer. Endpoints may contain `{tenant}` (default `'common'`) or
 * `{baseUrl}` (provider default), substituted from the instance config.
 */
export type PactOAuthProviderPreset = {
  /** Authorization endpoint. Empty for discovery-driven kinds and `CUSTOM`. */
  authorization: string;
  /** Token endpoint. Empty for discovery-driven kinds and `CUSTOM`. */
  token: string;
  /** Userinfo endpoint; absent when identity comes from the id_token. */
  userinfo?: string;
  /** JWKS endpoint for id_token verification; discovered for discovery kinds. */
  jwks?: string;
  /** OIDC RP-Initiated Logout endpoint; discovered for discovery kinds. */
  endSession?: string;
  /** Expected `iss` claim(s) on the id_token; discovery kinds use their derived issuer instead. */
  issuer?: string | readonly string[];
  /** Default scopes (overridable per config). */
  scopes: string[];
  /** Extra authorization-URL params the provider requires. */
  authParams?: Record<string, string>;
  /** Identity source: `userinfo` fetch (default) or `id_token` decode. */
  identity?: 'userinfo' | 'id_token';
  /** Whether endpoints are resolved via `.well-known/openid-configuration`. */
  discovery?: boolean;
  /** Whether the provider understands the OIDC `nonce` param. */
  oidc?: boolean;
  /** Default token-endpoint client authentication method (defaults to `'POST'`). */
  clientAuth?: PactOAuthClientAuth;
  /**
   * Provider returns HTTP 200 with `{ ok: false, error }` on failures
   * (Slack's Web API convention).
   */
  okFlag?: boolean;
  profile: PactOAuthProfileNormalizer;
  /**
   * An address-list endpoint (GitHub's `/user/emails`) read with the
   * access token when the profile carries no verified address; its
   * primary verified entry becomes the profile's email.
   */
  emails?: string;
};
