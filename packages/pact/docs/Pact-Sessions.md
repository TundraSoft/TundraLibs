# Sessions

Login mints a session under one of two strategies; `authenticate` with the
`BEARER` scheme validates it. Both strategies share one result shape
(`PactLoginResult`) and one storage seam.

## Table of Contents

- [Choosing a strategy](#choosing-a-strategy)
- [Opaque sessions](#opaque-sessions)
- [JWT sessions and refresh families](#jwt-sessions-and-refresh-families)
- [Asymmetric signing and JWKS](#asymmetric-signing-and-jwks)
- [Cache-only mode](#cache-only-mode)
- [The login seam](#the-login-seam)
- [The session on a request](#the-session-on-a-request)
- [Logout and revocation](#logout-and-revocation)
- [Options and defaults](#options-and-defaults)

## Choosing a strategy

| Property               | `OPAQUE` (default)            | `JWT`                                    |
| ---------------------- | ----------------------------- | ---------------------------------------- |
| Bearer validation      | Store lookup by token sha-256 | Signature check + family lookup          |
| Revocation             | Immediate (delete the row)    | Family kill; access tokens die at `ttl`  |
| Refresh                | —                             | Rotating refresh family, reuse detection |
| Needs a signing secret | No                            | `session.secret` or `session.signing`    |

## Opaque sessions

`login` returns a `pact_st_...` token shown once; the store only ever holds
its sha-256 as the session id. Validation is one lookup; logout is one
delete. There is no refresh — re-login when it expires.

## JWT sessions and refresh families

With `session: { strategy: 'JWT', secret, ttl, refresh }` a login returns a
short-lived access token and a refresh token, both JWTs (HS256 unless
[`session.signing`](#asymmetric-signing-and-jwks) is set) pinned to
their purpose by a `use` claim (an access token can never refresh; a
refresh token can never authenticate). The stored record is the refresh
family — one row per login, keyed by the `sid` claim, carrying the current
`generation`.

`refresh(refreshToken)` rotates: the presented generation must match the
family's current one, and a new access + refresh pair is issued at the next
generation.

- A token one generation behind, presented within `refresh.grace` seconds
  of the last rotation, re-issues at the current generation instead — this
  absorbs the legitimate race of two tabs refreshing at once.
- Anything older is treated as replay of a stolen token: the family is
  deleted (every access and refresh token in it dies), `refresh` throws
  `REFRESH_REUSED`, and the `refreshReused` event fires with the session
  and user ids.

The reuse verdict is always taken against an authoritative store read,
never a cached copy, so a stale cache cannot make an honest refresh look
like theft. The family `ttl` bounds how long a stolen-but-unused refresh
token stays live; the access `ttl` bounds how long a revoked family's last
access token keeps working.

## Asymmetric signing and JWKS

`session.signing` signs access and refresh tokens with a private key
instead of HS256, so other services can verify access tokens with the
public key alone. `secret` becomes optional; content signing without an
explicit key still needs it, so when set it must still be 32+ characters.

```ts
import { Pact } from '@tundralibs/pact';

declare const privateKeyPem: string; // PKCS#8, from your secret store
declare const publicKeyPem: string; // its SPKI public key

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  options: {
    session: {
      strategy: 'JWT',
      signing: {
        algorithm: 'ES256',
        privateKey: privateKeyPem,
        publicKey: publicKeyPem,
      },
    },
  },
});

const jwks = await pact.jwks(); // serve at e.g. /.well-known/jwks.json
```

`algorithm` is `RS256`/`RS384`/`RS512`, `PS256`/`PS384`/`PS512`,
`ES256`/`ES384`/`ES512` or `EdDSA`; keys are PEM strings, `CryptoKey`s or
JWKs. Token headers carry a `kid`: the RFC 7638 thumbprint of `publicKey`
unless `kid` is set. `jwks()` returns the public keys with `kid`, `alg` and
`use: 'sig'`, never private members, and throws `INVALID_OPTION` without
`signing`. Keys load on first use: one that does not load, does not fit its
algorithm, or is not `privateKey`'s pair throws `INVALID_OPTION` there, as
do two keys with the same `kid`. Call `jwks()` at startup to check them
before the first login.

To rotate, configure the new pair and move the old public key into
`previous: [{ algorithm, publicKey, kid? }]`. New tokens are signed with
the new key; tokens signed under a `previous` key keep verifying, each
pinned to its own key's algorithm. Keep a key in `previous` as long as the
refresh families it signed live (`session.refresh.ttl`, or a longer
per-session `ttl`). A token with a missing or unknown `kid` fails as
`INVALID_CREDENTIALS` — that includes HS256 tokens minted before `signing`
was set, so the switch ends every existing session.

A validator holding only the JWKS checks the signature and `exp`. It cannot
see logout, `logoutAll` or reuse revocation, which live in the store: a
revoked family's access token passes there until its `ttl` ends. Refresh
tokens carry the same signature, so the validator must also require
`use: 'ACCESS'`:

```ts
import { decodeJWT, type JWTAlgorithm, verifyJWT } from '@tundralibs/crypt/JWT';
// Needs a separate install: deno add @tundralibs/crypt

declare const jwks: { keys: (JsonWebKey & { kid: string })[] };
declare const token: string;

const kid = decodeJWT(token).header.kid;
const key = jwks.keys.find((k) => k.kid === kid);
if (key === undefined) throw new Error('unknown kid');
const claims = await verifyJWT(token, key, {
  algorithm: key.alg as JWTAlgorithm,
});
if (claims.use !== 'ACCESS') throw new Error('not an access token');
```

## Cache-only mode

With no session hooks and a `session` cache TTL configured
(`cache: { ttl: { session: n } }`), the session cache is the store.
This is real, working session storage with two documented limits: it is
per-process on the MEMORY engine (a restart logs everyone out, and
multi-instance deployments need an external engine plus an instance
[name](Pact-Caching.md)), and `logoutAll`/`setPassword` cannot enumerate a
user's sessions from a cache — `logoutAll` still requires the
`deleteSessions` hook.

## The login seam

`login` is two public halves glued together, so app-owned flows can insert
steps between them:

```ts ignore
const { principal, mfaRequired } = await pact.verifyCredentials(email, pw);
if (mfaRequired && !await pact.verifyMFA(principal.id, code)) {
  throw new Error('bad TOTP');
}
const result = await pact.createSession(principal.id, { method: 'MFA' });
```

`verifyCredentials` proves identity with login's exact failure semantics
and reports whether the user carries an MFA secret. `createSession` mints
for an active user id with no credential proof — the caller vouches, which
is precisely what magic links and impersonation need; gate it accordingly.
It also accepts session `metadata` (stored on the record), a `method`
label for the `login` event, and a `ttl` in minutes that overrides
`session.ttl` for that one session, for a shared device or "remember me".
Under the JWT strategy the `ttl` sets the refresh family's lifetime; access
tokens keep `session.ttl`. Passkeys have the same split:
`verifyPasskeyLogin` returns the owner's principal without a session, and
`finishPasskeyLogin` is it plus `createSession`.

## The session on a request

A `BEARER` authentication returns the record it validated against as
`session` on the auth context, next to `sessionId`. Under `JWT` it is the
refresh-family record. Its `metadata` is the app's own data, as passed to
`createSession` or stored by the hooks. With the session hooks and a `session` cache TTL the record may be a cached copy up
to that TTL stale. `session` is undefined for the `APIKEY`, `BASIC`,
`HMAC` and `SIGNATURE` schemes.

## Logout and revocation

- `logout(token)` deletes the session (JWT: the family — expired access
  tokens still identify their family, so logout works after expiry).
- `logoutAll(userId)` calls `deleteSessions` and then clears the whole
  session cache. On a shared cache engine the clear spans that namespace;
  the instance [name](Pact-Caching.md) keeps it scoped to this app.
- `setPassword` ends the user's sessions via `deleteSessions` when the
  hook exists.

A `saveSession` implemented as a blind upsert can resurrect a session that
a concurrent logout just deleted; prefer an insert plus a keyed update of
rotation fields — see [Storage](Pact-Storage.md).

## Options and defaults

| Option                  | Default  | Meaning                                           |
| ----------------------- | -------- | ------------------------------------------------- |
| `session.strategy`      | `OPAQUE` | Session strategy                                  |
| `session.ttl`           | `480`    | Minutes: opaque session / JWT access lifetime     |
| `session.secret`        | —        | HS256 secret, 32+ chars; optional given `signing` |
| `session.signing`       | —        | Key pair signing JWTs instead of `secret`         |
| `session.refresh.ttl`   | `10080`  | Minutes the refresh family lives (7 days)         |
| `session.refresh.grace` | `30`     | Seconds a previous-generation refresh re-issues   |
| `reset.ttl`             | `15`     | Minutes a password-reset token stays valid        |
| `verification.ttl`      | `1440`   | Minutes an email-verification token stays valid   |

The `session`, `reset` and `verification` option groups replace wholesale: passing
`session: { strategy: 'JWT', secret }` resets the other session fields to
their defaults rather than merging with an earlier value.

---

[← Back to Pact](../README.md)
