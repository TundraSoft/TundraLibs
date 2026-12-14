/**
 * Discovered OIDC endpoint roles passed to `trustDiscoveryEndpoint`
 * when validating URLs returned by `.well-known/openid-configuration`.
 */
export type PactOAuthDiscoveryEndpointKind =
  | 'authorization'
  | 'token'
  | 'userinfo'
  | 'jwks'
  | 'end_session';
