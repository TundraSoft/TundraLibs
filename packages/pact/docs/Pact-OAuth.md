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
- [Provisioning and linking](#provisioning-and-linking)
- [id_token verification](#id_token-verification)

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

| Kind        | Notes                                                                                            |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `GOOGLE`    | OIDC; nonce + id_token verification                                                              |
| `GITHUB`    | Plain OAuth2; profile from the userinfo API                                                      |
| `MICROSOFT` | OIDC; tenant-scoped endpoints (`tenant` option, default `common`), nonce + id_token verification |
| `APPLE`     | Identity from the id_token; `response_mode=form_post` callback                                   |
| `DISCORD`   | Plain OAuth2                                                                                     |
| `FACEBOOK`  | Plain OAuth2                                                                                     |
| `OIDC`      | Generic: endpoint discovery from `issuer`                                                        |

`scopes` overrides a preset's defaults; `authParams` adds authorization-URL
extras but can never override the generated `state`, PKCE, nonce, or
`redirect_uri`.

An `OIDC` issuer's discovery document is data, so pact checks every endpoint
it declares. The authorization, token, userinfo and JWKS endpoints must be
https and sit on the issuer's host or a subdomain of it; anything else fails
the flow with `OAUTH_EXCHANGE_FAILED`. A provider that really serves an
endpoint from another host names it in `discoveryHosts`:

```ts ignore
cognito: {
  kind: 'OIDC',
  issuer: 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_Ab12',
  discoveryHosts: ['acme.auth.eu-west-1.amazoncognito.com'],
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

pact holds no state between the calls; `expected` is the app's stash. A
state mismatch throws `OAUTH_STATE_MISMATCH` before any network exchange.
Exchange and userinfo responses are schema-checked; failures map to
`OAUTH_EXCHANGE_FAILED`. The runnable
[oauth-signin example](../examples/oauth-signin/README.md) is this flow end
to end against real Google/GitHub apps.

## Provisioning and linking

`oauthLogin` resolves the user by the link (`getUser({ by: 'OAUTH',
provider, subject })`). When no link exists, the identifier is the
provider's email if it is verified, else `provider:subject`, and the
`oauthIdentifier` hook can rewrite it first, to give each tenant its own
account ([Tenants](Pact-Tenants.md#one-account-per-tenant)). Then:

- With `linkVerifiedEmail` and a verified email that matches an existing
  identifier: the `linkOAuth` hook stores the link on that account, and the
  login proceeds as that user.
- With `autoProvision`: `createUser` runs with the link and normalized
  profile. An existing user with that identifier makes provisioning throw
  `USER_EXISTS`, so a first OAuth login never claims an established account
  without `linkVerifiedEmail`.
- Otherwise: `OAUTH_UNLINKED`.

Which addresses count as verified is the provider's `emailTrust`.
`'CLAIM'`, the default, takes the provider's own flag: Google's, Apple's,
Discord's and a generic OIDC issuer's `email_verified`, and GitHub's
verified primary address from `/user/emails`. Microsoft's userinfo carries
no such claim, so its addresses are not verified. `'ALWAYS'` trusts every
address a provider returns and `'NEVER'` trusts none. Use `'ALWAYS'` only
for an IdP whose users' domains you control, such as one tenant's own SSO
with tenant-scoped identifiers: with `linkVerifiedEmail`, whoever an
`'ALWAYS'` provider vouches for gets that account.

`verifyOAuth` is the same resolution without the session: it returns the
`profile`, the bound `principal` or `null` for an unlinked identity, and
`mfaRequired`, so a flow can apply its own rules (an invitation, a second
factor, linking to the signed-in account) before `createSession`.

JIT-provisioned users get empty grants in the `createUser` input; seeding
defaults is the hook's decision.

## id_token verification

Where a preset carries an id_token, its signature is verified against the
provider's JWKS with the algorithm taken from the matched key, never from
the token header. `GOOGLE` accepts both documented Google `iss` values
(`https://accounts.google.com` and `accounts.google.com`); `MICROSOFT`
checks `iss` against `https://login.microsoftonline.com/{tenant}/v2.0` for
a concrete tenant and skips `iss` pinning for multi-tenant aliases
(`common`, `organizations`, `consumers`), where tokens carry the user's
actual tenant id. The `idToken` option sets the availability policy:
`'PREFERRED'` (default) degrades to claim-validated decoding when the key
set is unreachable, emitting the `idTokenUnverified` event; `'REQUIRED'`
fails the login instead. Signature and claim failures are fatal under both
policies, and the OIDC nonce is enforced wherever an id_token is present.

---

[← Back to Pact](../README.md)
