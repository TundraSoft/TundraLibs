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
 *   `common`).
 * - **APPLE** has no userinfo endpoint — identity comes from the
 *   `id_token` returned by the (TLS, server-to-server) token exchange,
 *   so the preset carries `jwks`/`issuer` for its verification. Apple
 *   requires `response_mode=form_post` when scopes are requested, and
 *   its client secret is an ES256 JWT the consumer mints out-of-band.
 * - **OIDC** (generic) discovers endpoints from
 *   `<issuer>/.well-known/openid-configuration` — handled by the
 *   client, including `jwks_uri`; the preset only carries scopes + the
 *   standard-claims normalizer.
 *
 * @module
 */

import type {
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
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name),
      avatar: str(raw.picture),
    }),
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

  OIDC: {
    authorization: '', // resolved via issuer discovery
    token: '',
    scopes: ['openid', 'email', 'profile'],
    oidc: true,
    profile: (raw) => ({
      id: subject(raw.sub),
      email: str(raw.email),
      emailVerified: raw.email_verified === true,
      name: str(raw.name),
      avatar: str(raw.picture),
    }),
  },
};
