# Pact

**Permissions, Authentication, Control & Tokens** — a transport-agnostic
**authentication and authorization toolkit** for Deno, Bun, Node, Cloudflare
Workers, and the browser. It covers **RBAC** authorization over unbounded
**BigInt bitmask** permissions; six credential schemes — password (**Basic**,
PBKDF2), **Bearer** sessions, **API keys**, **HMAC** request signatures,
public-key request **signatures** (Ed25519, ECDSA, RSA), and **OAuth access
tokens** for a protected resource such as an **MCP server** (RFC 9728);
**JWT** and opaque **sessions** with **refresh-token rotation** and reuse
detection; **passkeys** (**WebAuthn / FIDO2**) for passwordless sign-in;
**TOTP** as a second factor (**MFA / 2FA**); an **OAuth 2.0 /
OpenID Connect** client with **PKCE**, `state`, and JWKS `id_token`
verification; an **OAuth 2.1 authorization server** that lets MCP clients
connect to your app; and drop-in **middleware** for express, fastify, oak, and
hono.
Identity, credentials, and sessions live behind a flat set of **optional
storage hooks** — plain functions, no adapter, no base class, no schema
ownership — a lighter, bring-your-own-storage alternative to Passport, Lucia,
or better-auth. All cryptography is delegated to
[`@tundralibs/crypt`](https://github.com/TundraSoft/TundraLibs/wiki/crypt); OAuth HTTP runs on
[`@tundralibs/restler`](https://github.com/TundraSoft/TundraLibs/wiki/RESTler).

[![JSR](https://jsr.io/badges/@tundralibs/pact)](https://jsr.io/@tundralibs/pact)
[![JSR Score](https://jsr.io/badges/@tundralibs/pact/score)](https://jsr.io/@tundralibs/pact)
![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Browsers](https://img.shields.io/badge/Browsers-4285F4?logo=googlechrome&logoColor=white)

## The three boundaries

- **Transport belongs to your framework.** pact never parses headers or
  cookies, performs redirects, or owns routes. The framework extracts values
  and passes them in; pact checks and validates. The shipped
  [middleware adapters](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Middleware) do the extraction for
  the common frameworks.
- **Storage belongs to your app.** Users, sessions, and API keys live in your
  database under your schema. pact reaches them through
  [flat optional hooks](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Hooks) — implement only what the features
  you enable need. A [suggested table structure](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Storage) covers
  every capability if you'd rather not design the schema yourself.
- **Crypto belongs to crypt.** Password hashing (salted PBKDF2), JWTs, HMAC,
  TOTP, sha-256 — pact orchestrates, crypt computes.

## Documentation

| Topic                                                                                     | Description                                                                                          |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [Hooks](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Hooks)                         | The storage seam — stored shapes, every hook, what each feature needs                                |
| [Storage](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Storage)                     | A suggested table structure covering every pact capability                                           |
| [Sessions](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Sessions)                   | Opaque vs JWT, refresh rotation, reuse detection, cache-only mode                                    |
| [OAuth](https://github.com/TundraSoft/TundraLibs/wiki/Pact-OAuth)                         | Provider presets, PKCE/state/nonce, JIT provisioning, id_token policy                                |
| [Multi-tenant OAuth](https://github.com/TundraSoft/TundraLibs/wiki/Pact-MultiTenantOAuth) | Per-tenant IdPs registered at runtime: `updateOAuth`/`removeOAuth`, propagation across instances     |
| [OAuth server](https://github.com/TundraSoft/TundraLibs/wiki/Pact-OAuthServer)            | Accepting OAuth access tokens at your own API or MCP server, and the sign-in server that issues them |
| [Tenants](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Tenants)                     | Tenant-scoped grants (`acme::Post`): building, checking and refreshing them; account models          |
| [Caching](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Caching)                     | Opt-in caches, the instance name, TTLs, invalidation                                                 |
| [Security](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Security)                   | The error contract, enumeration resistance, bound principals, threat notes                           |
| [Middleware](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Middleware)               | express / fastify / oak / hono adapters and the neutral core                                         |
| [Passkeys](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Passkeys)                   | WebAuthn registration and login, usernameless sign-in, clone detection                               |
| [Roadmap](https://github.com/TundraSoft/TundraLibs/blob/main/packages/pact/ROADMAP.md)    | Known limitations and planned work                                                                   |

## Installation

**Deno:**

```bash
deno add @tundralibs/pact
```

**Bun:**

```bash
bunx jsr add @tundralibs/pact
```

**Node.js:**

```bash
npx jsr add @tundralibs/pact
```

## Quick Start

```typescript
import { Pact } from '@tundralibs/pact';
import type { PactStoredSession, PactStoredUser } from '@tundralibs/pact/types';

// ── your app's own data layer (any database, any schema) ────────────
declare const db: {
  users: {
    byEmail(email: string): Promise<PactStoredUser | null>;
    byId(id: string): Promise<PactStoredUser | null>;
    insert(draft: unknown): Promise<PactStoredUser>;
  };
  sessions: {
    insert(s: PactStoredSession): Promise<void>;
    get(id: string): Promise<PactStoredSession | null>;
    del(id: string): Promise<void>;
  };
};

const pact = Pact.create({
  // Authorization: atomic permission bits and per-module ceilings.
  // Modules are derived from the modulePermissions keys.
  bits: { READ: 1n, EDIT: 2n, DELETE: 4n, PUBLISH: 8n },
  modulePermissions: {
    Post: ['READ', 'EDIT', 'DELETE', 'PUBLISH'],
    Billing: ['READ'],
  },
  // The storage seam: flat, optional, promise-friendly functions.
  hooks: {
    getUser: (q) =>
      q.by === 'ID'
        ? db.users.byId(q.id)
        : q.by === 'IDENTIFIER'
        ? db.users.byEmail(q.identifier)
        : Promise.resolve(null),
    createUser: (draft) => db.users.insert(draft),
    saveSession: (s) => db.sessions.insert(s),
    getSession: (id) => db.sessions.get(id),
    deleteSession: (id) => db.sessions.del(id),
  },
});

// ── register → login → authenticate → authorize ─────────────────────
await pact.register({
  identifier: 'a@x.io',
  password: 'hunter2!hunter2!',
  grants: { Post: 1n | 2n }, // READ | EDIT
});
const login = await pact.login({
  identifier: 'a@x.io',
  password: 'hunter2!hunter2!',
}); // throws typed errors on failure — never returns null

const ctx = await pact.authenticate({
  scheme: 'BEARER',
  token: login.session.token,
});
// The bound principal checks against already-resolved grants: no
// store round-trip per check.
await ctx.principal.assert('Post', 'EDIT');
const canPublish = await ctx.principal.hasPermission('Post', 'PUBLISH');

// Or by id, from anywhere:
await pact.hasPermission('user-42', 'Billing', 'READ'); // boolean
await pact.logout(login.session.token);
console.log(canPublish);
```

Failure semantics are part of the contract: authentication failures throw
typed `PactError`s with stable codes (map `PACT_AUTH_FAILURE_CODES` to 401),
authorization answers are booleans, and `assert` throws `PERMISSION_DENIED`.
See [Security](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Security).

## Middleware

The `./middleware` subpaths ship the transport half for the common
frameworks: an authentication handler that extracts the credential, calls
`authenticate`, and attaches the context, plus a per-route permission guard.

```typescript
import { Pact } from '@tundralibs/pact';
import { oakPact } from '@tundralibs/pact/middleware/oak';

declare const pact: Pact<{ READ: 1n }, 'Projects'>;
declare const router: {
  get: (path: string, ...handlers: unknown[]) => void;
};

const { authenticate, authorize } = oakPact(pact);
router.get('/projects', authenticate, authorize('Projects', 'READ'), () => {
  // ctx.state.pact.principal is the authenticated, bound principal
});
```

One factory per framework — `expressPact`, `fastifyPact`, `oakPact`,
`honoPact` — each returning `{ authenticate, authorize }` over one instance
and one options bag; `authorize` is typed by the instance's catalog and
checked at the call site. Every carrier (header, scheme prefix) defaults to
the standard and is configurable; the HMAC scheme verifies a templated,
timestamped request signature and signs the response back; the SIGNATURE
scheme verifies the same request signature with a registered public key;
API-key callers can exchange JWE-encrypted payloads. The neutral core
(`createPactMiddleware`) makes an adapter for any other stack a few lines.
See [Middleware](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Middleware).

## Highlights

- **Six credential schemes** through one `authenticate()` — `BASIC`
  (identifier + password), `BEARER` (session token, opaque or JWT), `APIKEY`
  (key id + presented secret), `HMAC` (request signature; the secret never
  travels), `SIGNATURE` (Ed25519, ECDSA, or RSA request signature; pact
  stores only the public key, registered with `registerSigningKey`), `OAUTH`
  (an access token issued for one address). Junk input collapses to a 401,
  never a crash. `signFor` / `encryptFor` / `decryptFor` use a key's secret
  server-side without exposing it.
- **OAuth access tokens at your API** — the middleware's `oauth` option
  accepts a token only at the address it was issued for, and tells a client
  where to sign in and which scopes to ask for (RFC 6750, RFC 9728). The
  `getAccessToken` hook decides what each token may do. See
  [Accepting access tokens](https://github.com/TundraSoft/TundraLibs/wiki/Pact-OAuthServer#accepting-access-tokens).
- **A sign-in server of your own** — `oauthServer` checks a client's request,
  issues codes, access tokens and rotating refresh tokens, and revokes them
  (OAuth 2.1 with PKCE, RFC 7009, RFC 8414). `clientDocuments` reads the clients
  that name themselves by an `https://` address, as MCP clients do. The routes,
  the consent page and the storage are yours. See
  [Issuing access tokens](https://github.com/TundraSoft/TundraLibs/wiki/Pact-OAuthServer#issuing-access-tokens).
- **Never more than the owner** — an access token can do only what its
  person can do now, and `ownerLimit.keys` applies the same limit to API keys
  and signing keys. An app that does not keep its users' permissions in pact
  must set `ownerLimit.tokens` to `false`, or every token is allowed nothing.
  See [Owner limit](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Security#owner-limit).
- **Bound principals** — `authenticate` and `principalOf(id)` return a
  principal whose `hasPermission`/`assert` evaluate in memory, re-resolving
  only when stale or after a revocation call. Hand-built objects have no
  working methods, and the capability does not survive serialization.
  `principalsOf(ids)` resolves a list page's actors at once, through the
  `getPrincipals` hook in one store call when it is set. See
  [Security](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Security).
- **A login seam you can compose** — `verifyCredentials` proves identity
  (and reports MFA enrollment), `createSession` mints by id; `login` is the
  two glued together. MFA-gated logins, magic-link flows, and impersonation
  stay in app code, not framework magic.
- **Magic links & email OTP** — `requestMagicLink()` mints a single-use
  `<prefix>_ml_` token or 6-digit code (`kind: 'CODE'`, 5-attempt cap;
  rate-limit resends at your endpoint) stored through optional
  `saveMagicLink` / `consumeMagicLink` hooks (Redis `GETDEL` or SQL);
  `verifyMagicLink()` / `verifyMagicLinkCode()` confirm the identifier and
  optional `metadata` without touching `users`, leaving login, signup, and
  `createSession()` to the app.
- **Two session strategies, one surface** — store-backed `OPAQUE` (instantly
  revocable) or `JWT` with a rotating refresh family: every refresh bumps a
  generation, a `grace` window absorbs concurrent refreshes, and replaying a
  stale token revokes the whole family and fires `refreshReused`. JWTs are
  HS256, or signed with an RS/PS/ES/EdDSA key (`session.signing`) whose
  public half `jwks()` publishes so other services can verify them. See
  [Sessions](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Sessions).
- **Bitmask authorization** — module × permission over unbounded BigInt
  masks. Definition typos throw at construction; per-request junk fails
  closed. Grants serialize through a prototype-pollution-safe codec.
- **Tenant-scoped grants** — a check on `acme::Post` passes on the
  principal's `acme::Post` grant or its global `Post` grant, so one grant
  map covers tenant users and platform admins. See
  [Tenants](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Tenants).
- **OAuth as helpers, not a framework** — `oauthRedirect()`, `oauthLogin()`,
  and `oauthLogoutUrl()` feeding the standard session pipeline, plus a
  standalone `OAuthClient` at `@tundralibs/pact/oauth`. Ten built-in
  presets (`GOOGLE`, `GITHUB`, `MICROSOFT`, `APPLE`, `DISCORD`, `FACEBOOK`,
  `GITLAB`, `SLACK`, `LINKEDIN`, `X`), enterprise OIDC wrappers (`OKTA`,
  `AUTH0`, `COGNITO`, `KEYCLOAK`), generic `OIDC` discovery, and `CUSTOM`
  plain OAuth2; supports RFC 8414 `clientAuth` negotiation (`AUTO`/`BASIC`/`POST`),
  custom `fetch` transport, dynamic `clientSecret` callbacks, per-request
  `extraParams`, `allowedDomains` (with Google Workspace `hd` checks),
  Microsoft `{tid}` issuer binding, and verified `idTokenClaims`. See
  [OAuth](https://github.com/TundraSoft/TundraLibs/wiki/Pact-OAuth).
- **Opt-in caching with a named namespace** — no config means every check
  hits your hooks; per-type TTLs opt in, and the instance `name` keys the
  cache namespace so two apps on one Redis can never read each other's
  grants. See [Caching](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Caching).
- **Passkeys** — WebAuthn registration and login (identifier-first or
  usernameless), verified server-side with attestation policy 'none' and
  counter-based clone detection; the minted session is an ordinary
  bearer. One `Pact` can serve several sites, each with its own `rpId` and
  origins. See [Passkeys](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Passkeys).
- **TOTP as plain secondary verification** — `generateMFASecret()` /
  `generateMFAAuthURL()` for enrollment, `verifyMFA()` or `attemptMFA()`
  to check; the app
  decides when to demand the second step. Codes are single-use and
  attempts are limited (5 per 15 minutes by default). See
  [Security](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Security#totp).
- **Content signing** — `sign()` / `verifySignature()` for webhook payloads
  and signed URLs, keyed by an HKDF-derived, JWT-domain-separated secret or
  your own explicit key.
- **Events everywhere** — `login`, `loginFailed`, `logout`,
  `authenticateFailed`, `refreshReused`, `passkeyCloneSuspected`,
  `idTokenUnverified` via `.on()` or
  `_on<event>` options. Listener faults never alter an outcome.

## Sub-paths

| Import                                | Contents                                                                                                                           |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `@tundralibs/pact`                    | `Pact`, the grants codec, errors, all types                                                                                        |
| `@tundralibs/pact/middleware`         | The neutral core + every framework adapter                                                                                         |
| `@tundralibs/pact/middleware/express` | express adapter only (same for `fastify`, `oak`, `hono`)                                                                           |
| `@tundralibs/pact/oauth`              | Standalone `OAuthClient`, `PROVIDERS`, and OAuth types                                                                             |
| `@tundralibs/pact/oauth/server`       | `oauthServer`, `clientDocuments`, `serverMetadataUrl`; `resourceMetadata` and `resourceMetadataUrl` for an API that accepts tokens |
| `@tundralibs/pact/types`              | The type surface                                                                                                                   |
| `@tundralibs/pact/errors`             | `PactError`, codes, `PACT_AUTH_FAILURE_CODES`                                                                                      |

## Examples

Three runnable mini-apps live in `packages/pact/examples/`, each with its own
README and per-runtime run commands:

- **orbit** — a project-management API on oak exercising the whole surface:
  register + email verification, login/logout/refresh (JWT strategy), password reset,
  API keys, HMAC, MFA, per-route authorization, and the audit-trail events.
- **passkey-signin** — passwordless sign-up and sign-in with passkeys in a
  real browser, including usernameless login and the oak middleware.
- **oauth-signin** — "Sign in with Google/GitHub" end to end: redirect with
  PKCE and state, callback exchange, JIT provisioning, and the shipped oak
  middleware. Bring your own provider credentials via env variables.

## What pact deliberately does not do

Header/cookie parsing, redirects, routes, CSRF, and every other transport
concern (the framework's — though the [middleware](https://github.com/TundraSoft/TundraLibs/wiki/Pact-Middleware)
covers the common cases); user/session storage (yours, via hooks — no schema,
no adapters, no migrations); token delivery (the reset / verification email
is yours to send) and the status write a verified email unlocks; per-instance
authorization ("edit this post" is app
logic); group/role membership resolution (compose effective grants in your
`getUser`).

See the [Roadmap](https://github.com/TundraSoft/TundraLibs/blob/main/packages/pact/ROADMAP.md) for known limitations and planned
work.

## License

MIT
