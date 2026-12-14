/**
 * Built-in OAuth provider presets. `OIDC` is the generic
 * discovery-driven preset covering any spec-compliant issuer; `OKTA`,
 * `AUTH0`, `COGNITO`, and `KEYCLOAK` wrap OIDC discovery with provider
 * defaults; `CUSTOM` configures a plain OAuth2 provider from explicit
 * `https://` endpoints.
 */
export type PactOAuthProviderKind =
  | 'APPLE'
  | 'AUTH0'
  | 'COGNITO'
  | 'CUSTOM'
  | 'DISCORD'
  | 'FACEBOOK'
  | 'GITHUB'
  | 'GITLAB'
  | 'GOOGLE'
  | 'KEYCLOAK'
  | 'LINKEDIN'
  | 'MICROSOFT'
  | 'OIDC'
  | 'OKTA'
  | 'SLACK'
  | 'X';
