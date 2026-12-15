/**
 * @fileoverview Built-in OAuth provider presets.
 *
 * Each preset supplies the three things a provider varies on: endpoints,
 * default scopes, and a `profile()` normalizer from the raw userinfo (or
 * id_token) payload to pact's neutral shape.
 *
 * Provider quirks handled here:
 * - **GITHUB** speaks form-encoded by default — the client sends
 *   `Accept: application/json` on token exchange for everyone. `/user`
 *   carries no verified flag, so the verified primary address comes from
 *   `/user/emails` (the `user:email` scope).
 * - **MICROSOFT** userinfo carries no verification claim: its addresses
 *   are never verified under the default `emailTrust`.
 * - **MICROSOFT** endpoints are tenant-scoped (`{tenant}`, default
 *   `common`), including its v2.0 RP-Initiated Logout endpoint.
 * - **APPLE** has no userinfo endpoint — identity comes from the
 *   `id_token` returned by the (TLS, server-to-server) token exchange,
 *   so the preset carries `jwks`/`issuer` for its verification. Apple
 *   requires `response_mode=form_post` when scopes are requested, and
 *   its client secret is an ES256 JWT the consumer mints out-of-band
 *   (or supplies via a `clientSecret` callback).
 * - **OIDC** (generic) and the enterprise wrappers (**OKTA**, **AUTH0**,
 *   **COGNITO**, **KEYCLOAK**) discover endpoints from
 *   `<issuer>/.well-known/openid-configuration`, including `jwks_uri`
 *   and `end_session_endpoint`. **COGNITO** auto-trusts its Hosted UI
 *   domain and accepts string `'true'` for `email_verified`.
 * - **GITLAB** substitutes `{baseUrl}` (default `'https://gitlab.com'`)
 *   so self-hosted instances need no discovery round-trip.
 * - **SLACK** uses OIDC v2 and reports token/userinfo failures as HTTP
 *   200 `{ ok: false, error }` (`okFlag: true`).
 * - **LINKEDIN** uses OIDC with `iss: 'https://www.linkedin.com/oauth'`.
 * - **X** authenticates confidential clients with `Authorization: Basic`
 *   (`clientAuth: 'BASIC'`), requests `tweet.read users.read users.email`,
 *   and nests `/2/users/me` claims under `data`.
 * - **CUSTOM** takes explicit `https://` `endpoints` for plain OAuth2.
 *
 * @module
 */

import type {
  PactOAuthProfileNormalizer,
  PactOAuthProviderKind,
  PactOAuthProviderPreset,
} from '../types/mod.ts';

const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.length > 0 ? v : undefined;

/**
 * Required subject identifier: a present scalar → its string form, else
 * `undefined`. Unlike a bare `String(...)`, a missing/null claim never
 * becomes the literal `'undefined'`/`'null'` — a fabricated id would
 * let two subject-less profiles collapse into one
 * `'<provider>:undefined'` principal. The client fails the login when
 * this returns `undefined`.
 */
const subject = (v: unknown): string | undefined => {
  if (typeof v === 'string') return v.length > 0 ? v : undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
};

/** Standard OpenID Connect userinfo / id_token profile normalizer. */
const oidcProfile: PactOAuthProfileNormalizer = (raw) => ({
  id: subject(raw.sub),
  email: str(raw.email),
  emailVerified: raw.email_verified === true,
  name: str(raw.name),
  avatar: str(raw.picture),
});

/**
 * Built-in provider presets keyed by kind — endpoints, default scopes,
 * and a profile normalizer per provider.
 */
export const PROVIDERS: Record<
  PactOAuthProviderKind,
  PactOAuthProviderPreset
> = {
  GOOGLE: {
    authorization: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    userinfo: 'https://openidconnect.googleapis.com/v1/userinfo',
    jwks: 'https://www.googleapis.com/oauth2/v3/certs',
    // Google documents both spellings for `iss` on its ID tokens.
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    scopes: ['openid', 'email', 'profile'],
    oidc: true,
    profile: oidcProfile,
  },

  GITHUB: {
    authorization: 'https://github.com/login/oauth/authorize',
    token: 'https://github.com/login/oauth/access_token',
    userinfo: 'https://api.github.com/user',
    emails: 'https://api.github.com/user/emails',
    scopes: ['read:user', 'user:email'],
    profile: (raw) => ({
      id: subject(raw.id),
      email: str(raw.email),
      name: str(raw.name) ?? str(raw.login),
      avatar: str(raw.avatar_url),
    }),
  },

  MICROSOFT: {
    authorization:
      'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    userinfo: 'https://graph.microsoft.com/oidc/userinfo',
    jwks: 'https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys',
    endSession: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/logout',
    issuer: 'https://login.microsoftonline.com/{tenant}/v2.0',
    scopes: ['openid', 'email', 'profile'],
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      name: str(raw.name),
      avatar: str(raw.picture),
    }),
  },

  APPLE: {
    authorization: 'https://appleid.apple.com/auth/authorize',
    token: 'https://appleid.apple.com/auth/token',
    jwks: 'https://appleid.apple.com/auth/keys',
    issuer: 'https://appleid.apple.com',
    scopes: ['name', 'email'],
    // Apple requires form_post when name/email scopes are requested.
    authParams: { response_mode: 'form_post' },
    identity: 'id_token',
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      // Apple reports it as boolean or the string 'true'.
      emailVerified: raw.email_verified === true ||
        raw.email_verified === 'true',
    }),
  },

  DISCORD: {
    authorization: 'https://discord.com/oauth2/authorize',
    token: 'https://discord.com/api/oauth2/token',
    userinfo: 'https://discord.com/api/users/@me',
    scopes: ['identify', 'email'],
    profile: (raw) => ({
      id: subject(raw.id),
      email: str(raw.email),
      emailVerified: raw.verified === true,
      name: str(raw.global_name) ?? str(raw.username),
      avatar: str(raw.avatar)
        ? `https://cdn.discordapp.com/avatars/${String(raw.id)}/${
          String(raw.avatar)
        }.png`
        : undefined,
    }),
  },

  FACEBOOK: {
    authorization: 'https://www.facebook.com/v18.0/dialog/oauth',
    token: 'https://graph.facebook.com/v18.0/oauth/access_token',
    userinfo: 'https://graph.facebook.com/me?fields=id,name,email,picture',
    scopes: ['email', 'public_profile'],
    profile: (raw) => ({
      id: subject(raw.id),
      email: str(raw.email),
      name: str(raw.name),
      avatar: str(
        (raw.picture as { data?: { url?: unknown } } | undefined)?.data?.url,
      ),
    }),
  },

  GITLAB: {
    authorization: '{baseUrl}/oauth/authorize',
    token: '{baseUrl}/oauth/token',
    userinfo: '{baseUrl}/oauth/userinfo',
    jwks: '{baseUrl}/oauth/discovery/keys',
    issuer: '{baseUrl}',
    scopes: ['openid', 'email', 'profile'],
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name) ?? str(raw.nickname),
      avatar: str(raw.picture),
    }),
  },

  SLACK: {
    authorization: 'https://slack.com/openid/connect/authorize',
    token: 'https://slack.com/api/openid.connect.token',
    userinfo: 'https://slack.com/api/openid.connect.userInfo',
    jwks: 'https://slack.com/openid/connect/keys',
    issuer: 'https://slack.com',
    scopes: ['openid', 'email', 'profile'],
    oidc: true,
    okFlag: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name),
      avatar: str(raw.picture) ?? str(raw['https://slack.com/user_image_192']),
    }),
  },

  LINKEDIN: {
    authorization: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken',
    userinfo: 'https://api.linkedin.com/v2/userinfo',
    jwks: 'https://www.linkedin.com/oauth/openid/jwks',
    issuer: 'https://www.linkedin.com/oauth',
    scopes: ['openid', 'profile', 'email'],
    oidc: true,
    profile: oidcProfile,
  },

  X: {
    authorization: 'https://x.com/i/oauth2/authorize',
    token: 'https://api.x.com/2/oauth2/token',
    userinfo:
      'https://api.x.com/2/users/me?user.fields=profile_image_url,confirmed_email',
    scopes: ['tweet.read', 'users.read', 'users.email'],
    clientAuth: 'BASIC',
    profile: (raw) => {
      const data = raw.data !== null && typeof raw.data === 'object'
        ? raw.data as Record<string, unknown>
        : raw;
      return {
        id: subject(data.id),
        email: str(data.confirmed_email),
        name: str(data.name) ?? str(data.username),
        avatar: str(data.profile_image_url),
      };
    },
  },

  OIDC: {
    authorization: '', // resolved via issuer discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    discovery: true,
    oidc: true,
    profile: oidcProfile,
  },

  OKTA: {
    authorization: '', // resolved via Okta OIDC discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    discovery: true,
    oidc: true,
    profile: oidcProfile,
  },

  AUTH0: {
    authorization: '', // resolved via Auth0 OIDC discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    discovery: true,
    oidc: true,
    profile: oidcProfile,
  },

  COGNITO: {
    authorization: '', // resolved via Cognito OIDC discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    discovery: true,
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      // Cognito's /oauth2/userInfo returns email_verified as the string 'true'.
      emailVerified: raw.email_verified === true ||
        raw.email_verified === 'true',
      name: str(raw.name) ?? str(raw['cognito:username']) ?? str(raw.username),
      avatar: str(raw.picture),
    }),
  },

  KEYCLOAK: {
    authorization: '', // resolved via Keycloak realm OIDC discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    discovery: true,
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name) ?? str(raw.preferred_username),
      avatar: str(raw.picture),
    }),
  },

  CUSTOM: {
    authorization: '', // supplied via config.endpoints
    token: '',
    scopes: [],
    profile: (raw) => ({
      id: subject(raw.sub ?? raw.id),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name) ?? str(raw.login) ?? str(raw.username),
      avatar: str(raw.picture) ?? str(raw.avatar_url),
    }),
  },
};
