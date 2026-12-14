/**
 * Standalone OAuth 2.0 / OpenID Connect client and built-in provider
 * presets (`@tundralibs/pact/oauth`). Use directly when your application
 * loads per-tenant or dynamic provider credentials outside a `Pact`
 * instance, or through `Pact.oauthRedirect` / `Pact.verifyOAuth` /
 * `Pact.oauthLogin`.
 *
 * @module
 */
export { OAuthClient } from './OAuthClient.ts';
export { PROVIDERS } from './providers.ts';
export type {
  PactOAuthCallbackParams,
  PactOAuthClientAuth,
  PactOAuthDiscoveryEndpointKind,
  PactOAuthEndpoints,
  PactOAuthFetch,
  PactOAuthLogoutOptions,
  PactOAuthProfile,
  PactOAuthProfileNormalizer,
  PactOAuthProviderConfig,
  PactOAuthProviderKind,
  PactOAuthProviderPreset,
  PactOAuthRedirect,
  PactOAuthTokens,
} from '../types/mod.ts';
