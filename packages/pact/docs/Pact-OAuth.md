# OAuth

Two calls, no framework: `oauthRedirect(name)` builds the authorization
URL (with `state`, PKCE, and a nonce where OIDC applies) and
`oauthLogin(name, params, expected)` verifies the callback, normalizes the
profile, resolves or provisions the user, and mints a session through the
standard pipeline. The app owns routes, redirects, and stashing the
`expected` material between the two calls.

## Table of Contents

- [Configuration](#configuration)
- [Presets](#presets)
- [The flow](#the-flow)
- [Standalone client (`@tundralibs/pact/oauth`)](#standalone-client-tundralibspactoauth)
- [Client authentication, custom fetch, and custom providers](#client-authentication-custom-fetch-and-custom-providers)
- [Provisioning, linking, and domain restrictions](#provisioning-linking-and-domain-restrictions)
- [id_token verification](#id_token-verification)
- [RP-Initiated Logout](#rp-initiated-logout)

## Configuration

`options.oauth` is a record of instance name → provider config; the name is
the login-method label, and several instances of one kind can coexist.
Configs are schema-validated at construction (`INVALID_OPTION` on the
first bad field), and each instance builds its client eagerly — a typo
fails at boot, not at first login.

```typescript
import { Pact } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  hooks: {},
  options: {
    oauth: {
      google: {
        kind: 'GOOGLE',
        clientId: 'xxx.apps.googleusercontent.com',
        clientSecret: 'secret', // omit for a public client (PKCE-only)
        redirectUri: 'https://app.example.com/auth/google/callback',
        autoProvision: true,
      },
      sso: {
        kind: 'OIDC',
        issuer: 'https://login.example.org', // discovery + id_token anchor
        clientId: 'app',
        redirectUri: 'https://app.example.com/auth/sso/callback',
      },
    },
  },
});
```

Every provider instance above is fixed at construction — the right shape
for a set of global providers known ahead of time. For provider instances
that need to be registered, edited, or removed while the app is already
running (one per tenant, say), see
[Multi-tenant OAuth](Pact-MultiTenantOAuth.md).

## Presets

| Kind        | Required / key options            | Notes                                                                                                      |
| ----------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GOOGLE`    | —                                 | OIDC; nonce + id_token verification; `allowedDomains` also enforces the Workspace `hd` claim               |
| `GITHUB`    | —                                 | Plain OAuth2; profile from `/user`, verified primary address from `/user/emails`                           |
| `MICROSOFT` | `tenant?` (default `'common'`)    | OIDC; `{tid}` `iss` binding, v2.0 logout; pin an org tenant for `emailTrust: 'ALWAYS'` or `allowedDomains` |
| `APPLE`     | —                                 | Identity from `id_token`; `response_mode=form_post`; supports a dynamic `clientSecret` callback            |
| `DISCORD`   | —                                 | Plain OAuth2                                                                                               |
| `FACEBOOK`  | —                                 | Plain OAuth2                                                                                               |
| `GITLAB`    | `baseUrl?` (`https://gitlab.com`) | OIDC + JWKS; set `baseUrl` for self-hosted GitLab instances                                                |
| `SLACK`     | —                                 | Sign in with Slack OIDC + JWKS; handles Slack's HTTP 200 `{ ok: false }` errors                            |
| `LINKEDIN`  | —                                 | Sign in with LinkedIn OIDC + JWKS (`iss: 'https://www.linkedin.com/oauth'`)                                |
| `X`         | —                                 | OAuth 2.0 + PKCE (`tweet.read users.read users.email`); defaults to `clientAuth: 'BASIC'`                  |
| `OKTA`      | `domain`, `authServer?`           | OIDC discovery; omit `authServer` for the org server (`https://{domain}`), or set e.g. `'default'`         |
| `AUTH0`     | `domain`                          | OIDC discovery; pins Auth0's trailing-slash issuer (`https://{domain}/`)                                   |
| `COGNITO`   | `region`, `userPoolId`, `domain`  | OIDC discovery; auto-trusts Hosted UI `domain`, uses `logout_uri`, accepts `'true'` `email_verified`       |
| `KEYCLOAK`  | `baseUrl`, `realm`                | OIDC discovery against `{baseUrl}/realms/{realm}`                                                          |
| `OIDC`      | `issuer`, `discoveryHosts?`       | Generic OIDC discovery from `<issuer>/.well-known/openid-configuration`                                    |
| `CUSTOM`    | `endpoints`, `profile?`           | Plain OAuth2 with explicit `https://` `authorization`, `token`, and `userinfo` URLs                        |

`scopes` overrides a preset's defaults; `authParams` adds authorization-URL
extras and never overrides the generated `state`, PKCE, nonce, or
`redirect_uri`.

Discovery-driven kinds (`OIDC`, `OKTA`, `AUTH0`, `COGNITO`, `KEYCLOAK`) verify
every endpoint declared in the discovery document. The authorization, token,
userinfo, JWKS, and end_session endpoints must use `https://` and sit on the
issuer's host or a subdomain of it; anything else fails the flow with
`OAUTH_EXCHANGE_FAILED`. List additional legitimate hosts in `discoveryHosts`,
or supply `trustDiscoveryEndpoint(url, kind)` for dynamic policy checks (`https://`
is always enforced before the callback runs):

```ts ignore
cognito: {
  kind: 'COGNITO',
  region: 'eu-west-1',
  userPoolId: 'eu-west-1_Ab12',
  domain: 'acme.auth.eu-west-1.amazoncognito.com', // auto-added to discoveryHosts
  clientId: '…',
  redirectUri: 'https://app.example.com/auth/cognito/callback',
},
```

## The flow

```ts ignore
// 1. Start: build the URL, stash the secrets, redirect.
router.get('/auth/:name', async (ctx) => {
  const r = await pact.oauthRedirect(ctx.params.name);
  await stash(r.state, r); // cookie or server-side store: state, codeVerifier, nonce
  ctx.response.redirect(r.url);
});

// 2. Callback: verify state, exchange, resolve, mint.
router.get('/auth/:name/callback', async (ctx) => {
  const q = ctx.request.url.searchParams;
  const expected = await unstash(q.get('state') ?? '');
  const result = await pact.oauthLogin(ctx.params.name, {
    code: q.get('code') ?? '',
    state: q.get('state') ?? '',
  }, expected);
  // result: { principal, session: { token, ... }, profile }
});
```

pact holds no state between the calls; `expected` is the app's stash. Pass
per-request parameters (such as `login_hint`, `hd`, or `prompt`) as the second
argument to `oauthRedirect(name, extraParams)` or
`client.authorizationUrl(extraParams)`; they can never override pact's
generated `state`, PKCE, `nonce`, or `redirect_uri`. A state mismatch throws
`OAUTH_STATE_MISMATCH` before any network exchange. Exchange and userinfo
responses are schema-checked; failures map to `OAUTH_EXCHANGE_FAILED`. The
runnable [oauth-signin example](../examples/oauth-signin/README.md) is this
flow end to end against real Google/GitHub apps.

## Standalone client (`@tundralibs/pact/oauth`)

Applications that load provider credentials dynamically per request or manage
their own account linking can import `OAuthClient` directly from
`@tundralibs/pact/oauth`. Cache instances per `(tenantId, configVersion)` to
reuse each client's one-hour discovery and JWKS caches without cross-tenant
sharing:

```typescript
import { OAuthClient } from '@tundralibs/pact/oauth';

declare const safeFetch: (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

const client = new OAuthClient('acme:entra', {
  kind: 'MICROSOFT',
  tenant: '11111111-2222-3333-4444-555555555555',
  clientId: 'app-id',
  clientSecret: 'secret',
  redirectUri: 'https://app.example.com/auth/callback',
  idToken: 'REQUIRED',
  fetch: safeFetch,
});

const redirect = await client.authorizationUrl({
  login_hint: 'ada@acme.example',
  prompt: 'select_account',
});
console.log(redirect.url);
```

## Client authentication, custom fetch, and custom providers

- **`clientAuth`:** `'POST'`, `'BASIC'`, or `'AUTO'`. Defaults to `'BASIC'`
  for `X` and `'POST'` for every other kind (preserving backward compatibility
  for existing `OIDC` setups). Pass `'AUTO'` on discovery-driven kinds (`OIDC`,
  `OKTA`, `AUTH0`, `COGNITO`, `KEYCLOAK`) to negotiate
  `token_endpoint_auth_methods_supported` per RFC 8414 §2 (`'BASIC'` when
  omitted or listed, else `'POST'`). Public clients without `clientSecret`
  always send `client_id` in the body.
- **`X` email scope:** the `X` preset requests `users.email` and
  `user.fields=profile_image_url,confirmed_email` by default (requiring
  "Request email from users" in the X Developer Portal). Override `scopes` to
  `['tweet.read', 'users.read']` to omit `confirmed_email`.
- **Dynamic `clientSecret`:** pass `() => string | Promise<string>` when the
  secret rotates per exchange (such as Apple's ES256 client-secret JWT or a
  vault-backed secret). Failures or empty return values throw
  `OAUTH_EXCHANGE_FAILED`.
- **Custom `fetch`:** pass `fetch` on a provider config to route OIDC
  discovery, token exchange, userinfo, GitHub `/user/emails`, and JWKS fetches
  through an SSRF-hardened wrapper (such as DNS-pinned `safeFetch`) or an
  offline test stub. All outbound requests carry a `User-Agent` header.
- **`CUSTOM` and `profile`:** configure any plain OAuth2 provider via
  `kind: 'CUSTOM'` with explicit `https://` `endpoints` (`authorization`,
  `token`, `userinfo`). Supply `profile` on `CUSTOM` or any preset to override
  claim normalization; when a custom `profile` is set, automatic `id_token`
  claim fallback is skipped so stricter verdicts (`emailVerified: false`) are
  preserved (`profile.idTokenClaims` remains available).

## Provisioning, linking, and domain restrictions

`oauthLogin` resolves the user by the link (`getUser({ by: 'OAUTH',
provider, subject })`). When no link exists, the identifier is the
provider's email if it is verified, else `provider:subject`, and the
`oauthIdentifier` hook can rewrite it first, to give each tenant its own
account ([Tenants](Pact-Tenants.md#one-account-per-tenant)). Then:

- With `linkVerifiedEmail` and a verified email that matches an existing
  identifier: the `linkOAuth` hook stores the link on that account, and the
  login proceeds as that user. An inactive account is not linked; the login
  fails with `NOT_ACTIVE`.
- With `autoProvision`: `createUser` runs with the link and normalized
  profile. An existing user with that identifier makes provisioning throw
  `USER_EXISTS`, so a first OAuth login never claims an established account
  without `linkVerifiedEmail`.
- Otherwise: `OAUTH_UNLINKED`.

Which addresses count as verified is the provider's `emailTrust`.
`'CLAIM'`, the default, takes the provider's own flag: Google's, Apple's,
Discord's, GitLab's, Slack's, LinkedIn's, and OIDC issuers' `email_verified`,
and GitHub's verified primary address from `/user/emails`. Microsoft's userinfo
carries no such claim, so its addresses are not verified under `'CLAIM'`;
inspect `profile.idTokenClaims` (for example `xms_edov` and `tid`) for
multi-tenant Microsoft verification rules. `'ALWAYS'` trusts every address a
provider returns and `'NEVER'` trusts none. Use `'ALWAYS'` only for an IdP
whose users' domains you control, such as one tenant's own SSO with
tenant-scoped identifiers: with `linkVerifiedEmail`, whoever an `'ALWAYS'`
provider vouches for gets that account.

Set `allowedDomains` (e.g. `['acme.com']`) to restrict a provider instance to
verified addresses under those domains. Non-matching or unverified identities
fail with `OAUTH_DOMAIN_NOT_ALLOWED`. On `GOOGLE`, `allowedDomains` also
requires the Google Workspace `hd` hosted-domain claim to match, blocking
consumer and unmanaged Google accounts even if they hold an org email. On
`MICROSOFT`, configuring `emailTrust: 'ALWAYS'` or `allowedDomains` on
multi-tenant aliases (`common` — the default, `organizations`, `consumers`) or
the personal MSA tenant GUID (`9188040d-6c67-4c5b-b112-36a304b66dad`) throws
`INVALID_OPTION` at construction and in `updateOAuth`, because an external
tenant could assert arbitrary email addresses. Pin a concrete organization
tenant GUID or domain instead.

`verifyOAuth` is the same resolution without the session: it returns the
`profile`, the bound `principal` or `null` for an unlinked identity, and
`mfaRequired`, so a flow can apply its own rules (an invitation, a second
factor, linking to the signed-in account) before `createSession`.

JIT-provisioned users get empty grants in the `createUser` input; seeding
defaults is the hook's decision.

## id_token verification

Whenever an OIDC provider returns an `id_token`, its signature is verified
against the provider's JWKS with the algorithm taken from the matched key,
never from the token header, and the verified payload is exposed on
`profile.idTokenClaims` (for example Microsoft `tid`, `xms_edov`, and
`preferred_username`, or Google Workspace `hd`). When both an `id_token` and a
userinfo response are present, pact enforces `userinfo.sub === id_token.sub`
(OIDC Core §5.3.4) and falls back to `idTokenClaims` for omitted `email`,
`name`, or `avatar` claims.

`GOOGLE` accepts both documented Google `iss` values
(`https://accounts.google.com` and `accounts.google.com`). `MICROSOFT` requires
a valid `tid` claim matching `iss === https://login.microsoftonline.com/{tid}/v2.0`;
concrete tenant GUIDs pin both `iss` and `tid`, domain-style tenants (such as
`contoso.onmicrosoft.com`) verify `iss` against the token's tenant GUID,
`organizations` rejects personal MSA accounts
(`9188040d-6c67-4c5b-b112-36a304b66dad`), and `consumers` accepts personal MSA
accounts only. The `idToken` option sets the
availability policy: `'PREFERRED'` (default) degrades to claim-validated
decoding when the key set is unreachable, emitting the `idTokenUnverified`
event, and reads identity from userinfo when the provider returns no
`id_token`; `'REQUIRED'` fails the login in both cases. Signature and claim
failures are fatal under both policies, and the OIDC nonce is checked on every
returned `id_token` whenever `expected.nonce` is supplied.

## RP-Initiated Logout

`oauthLogoutUrl(name, options?)` builds an OIDC RP-Initiated Logout redirect
URL from the provider's `end_session_endpoint` (discovered for OIDC kinds and
built-in for `MICROSOFT`), or returns `null` when the provider publishes none.
For `COGNITO`, it targets `https://{domain}/logout` with `client_id` and
`logout_uri` (omitting `id_token_hint`) per AWS Cognito's logout contract, and
throws `INVALID_OPTION` when `postLogoutRedirectUri` is omitted.

```typescript
import { Pact } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  options: {
    oauth: {
      entra: {
        kind: 'MICROSOFT',
        tenant: '11111111-2222-3333-4444-555555555555',
        clientId: 'cid',
        redirectUri: 'https://app.example.com/auth/entra/callback',
      },
    },
  },
});

const logoutUrl = await pact.oauthLogoutUrl('entra', {
  postLogoutRedirectUri: 'https://app.example.com/signed-out',
  state: 'logout-1',
});
console.log(logoutUrl);
```

---

[← Back to Pact](../README.md)
