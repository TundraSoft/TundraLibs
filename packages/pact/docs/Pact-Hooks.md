# Hooks

The storage seam: flat, optional, Promise-friendly functions that connect
pact to your database. pact calls them, optionally caches what they return
(see [Caching](Pact-Caching.md)), and never owns a schema. Ready-made
tables for every hook are in [Storage](Pact-Storage.md).

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)

## Table of Contents

- [Which features need which hooks](#which-features-need-which-hooks)
- [Stored shapes](#stored-shapes)
- [The hooks](#the-hooks)
- [How secrets are stored](#how-secrets-are-stored)
- [Contract rules](#contract-rules)

## Which features need which hooks

Every hook is optional. A feature whose hooks are missing throws
`MISSING_HOOK` the first time it is used, so misconfiguration is loud and
immediate.

| Feature                                    | Hooks required                                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hasPermission` / `assert` / `principalOf` | `getPrincipal`, or `getUser`, or `getApiKey`, or `getSigningKey`, or `getAccessToken`                                                                                  |
| `principalsOf`                             | as `principalOf`; `getPrincipals` (with `getPrincipal`) resolves the cache misses in one call instead of one lookup each                                               |
| `register`                                 | `getUser` + `createUser`                                                                                                                                               |
| `login` / `verifyCredentials`              | `getUser`, plus a session store (below)                                                                                                                                |
| Session store                              | `saveSession` + `getSession` + `deleteSession` — or a `session` cache TTL (cache-only mode)                                                                            |
| `authenticate` `BEARER`                    | the session store + `getUser`/`getPrincipal`                                                                                                                           |
| `authenticate` `BASIC`                     | `getUser`                                                                                                                                                              |
| `authenticate` `APIKEY` / `HMAC`           | `getApiKey`                                                                                                                                                            |
| `authenticate` `SIGNATURE`                 | `getSigningKey`                                                                                                                                                        |
| `authenticate` `OAUTH`                     | `getAccessToken`, and `getUser` or `getPrincipal` unless `ownerLimit.tokens` is `false` — checked at construction                                                      |
| `oauthServer`, your own sign-in server     | nine hooks of its own, passed to it and not to pact ([OAuth server](Pact-OAuthServer.md#storing-codes-and-connections))                                                |
| HMAC / SIGNATURE middleware, nonce signed  | `claimNonce` when more than one process runs (otherwise tracked per process)                                                                                           |
| `issueApiKey` / `revokeApiKey`             | `saveApiKey` / `revokeApiKey`                                                                                                                                          |
| `registerSigningKey` / `revokeSigningKey`  | `saveSigningKey` / `revokeSigningKey`                                                                                                                                  |
| `assertWithinOwner`, `ownerLimit.keys`     | `getUser` or `getPrincipal`; for `ownerLimit.keys` checked at construction ([Security](Pact-Security.md#owner-limit))                                                  |
| `logoutAll`                                | `deleteSessions`                                                                                                                                                       |
| `setPassword` / password reset             | `setPassword` (+ `saveResetToken` / `consumeResetToken` for the reset flow)                                                                                            |
| Custom password hashing (not PBKDF2)       | `hashPassword` + `verifyPassword`, together — checked at construction ([Security](Pact-Security.md#password-hashing))                                                  |
| Email verification                         | `getUser` + `saveResetToken` / `consumeResetToken` — the status change is yours (no status hook)                                                                       |
| Magic links & email OTP                    | `saveMagicLink` / `consumeMagicLink` — verifies the identifier (+ optional `metadata`) without touching `users`; login, signup, and `createSession` stay in app code   |
| `verifyMFA` / `attemptMFA`                 | `getUser`, plus `claimTotpStep` + `countMfaAttempt` + `resetMfaAttempts` when more than one process runs (otherwise tracked per process)                               |
| OAuth login / `verifyOAuth`                | `getUser` (+ `createUser` when `autoProvision` is on, `linkOAuth` when `linkVerifiedEmail` is on, and optionally `oauthIdentifier`)                                    |
| Passkeys (all four ceremonies)             | `getPasskey` + `getPasskeys` + `savePasskey` + `updatePasskeyCounter` + `getUser` — checked at construction; `finishPasskeyLogin` additionally needs the session store |

## Stored shapes

All shapes are exported from `@tundralibs/pact/types`.

| Type                        | Purpose                                                                                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `PactStoredUser`            | `id`, `status`, `passwordHash?`, `mfaSecret?`, `grants`, `metadata?`                                                                           |
| `PactStoredApiKey`          | `id`, `userId?`, `status`, `secret` (raw at this boundary), `grants`, `metadata?`                                                              |
| `PactStoredSigningKey`      | `id`, `userId?`, `status`, `publicKey` (JWK string), `algorithm`, `grants`, `metadata?`                                                        |
| `PactStoredSession`         | `id` (token sha-256), `userId`, `expiresAt`, `generation?`, `rotatedAt?`, `metadata?`                                                          |
| `PactStoredAccessToken`     | `id` (token sha-256), `connectionId`, `userId`, `clientId`, `resource`, `scopes`, `expiresAt`, `grants?`, `metadata?`                          |
| `PactStoredOAuthCode`       | `id` (code sha-256), `issuer`, `clientId`, `userId`, `redirectUri`, `resource`, `scopes`, `codeChallenge`, `refresh`, `expiresAt`, `metadata?` |
| `PactStoredOAuthConnection` | `id`, `issuer`, `clientId`, `userId`, `resource`, `scopes`, `refreshHash`, `previousRefreshHash`, `rotatedAt`, `expiresAt`, `metadata?`        |
| `PactStoredResetToken`      | `id` (token sha-256), `userId`, `purpose` (`PASSWORD_RESET` \| `EMAIL_VERIFICATION`), `expiresAt`, `code?`, `attempts?`                        |
| `PactStoredMagicLink`       | `id` (token sha-256), `identifier`, `expiresAt`, `code?`, `attempts?`, `metadata?`                                                             |
| `PactVerifiedMagicLink`     | `{ identifier, metadata? }` returned by `verifyMagicLink` / `verifyMagicLinkCode`                                                              |
| `PactStoredPasskey`         | `id` (credential id), `userId`, `publicKey` (JWK string), `algorithm`, `signCount`, `rpId?`, `transports?`, `metadata?`                        |
| `PactUserQuery`             | `{by:'ID'}` \| `{by:'IDENTIFIER'}` \| `{by:'OAUTH', provider, subject}`                                                                        |
| `PactCreateUserInput`       | What `createUser` receives, including the OAuth link on JIT provisioning                                                                       |
| `PactPrincipal`             | What `getPrincipal` returns: `kind`, `id`, per-module bigint `grants` (keys may be tenant-scoped)                                              |

`grants` on stored records is the serialized form — a JSON object of module
name to decimal bit-string, produced by `serializeGrants` and parsed by
`deserializeGrants`. Deserialization drops `__proto__`/`constructor`/
`prototype` keys and caps masks at 100 digits.

## The hooks

The authoritative contracts live in the `PactHooks` JSDoc; the load-bearing
points:

- **`getPrincipal(id)`** returns a fully composed principal: effective
  per-module masks with groups/roles already folded in. Return `null` for
  an unknown actor or one that must not authorize. When both `getPrincipal`
  and `getUser` exist, `getPrincipal` wins for id-based resolution.
- **`getUser(query)`** serves three discriminated lookups: by id, by login
  identifier, and by OAuth link (`provider` + `subject`). Return `null` for
  no match; never throw for absence.
- **`createUser(input)`** persists and returns the stored record. On OAuth
  JIT provisioning `input.oauth` carries the link (`provider`, `subject`,
  normalized `profile`) — store it so the `by: 'OAUTH'` query finds the user
  next login.
- **`oauthIdentifier(identifier, profile)`** maps the identifier pact derives
  for a JIT-provisioned user before the duplicate check and `createUser`.
  Use it to scope accounts per tenant; see
  [Tenants](Pact-Tenants.md#one-account-per-tenant).
- **`getApiKey(keyId)`** returns the record with `secret` decrypted — see
  [How secrets are stored](#how-secrets-are-stored).
  The `grants` it returns are what the key may do. pact refuses a key whose
  owner is inactive, and with `ownerLimit.keys` on it also limits the key to
  what its owner holds now ([Owner limit](Pact-Security.md#owner-limit)). To
  suspend a key with its tenant, compute `status` here. With an `apiKey`
  cache TTL, changes apply when the cached entry expires.
- **`getSigningKey(keyId)`** returns the record `saveSigningKey` stored;
  `grants` and `status` work as for `getApiKey`, under the `signingKey`
  cache TTL. pact verifies with the stored `algorithm`, never one the
  request names.
- **`getAccessToken(id)`** returns the OAuth access token whose sha-256 is
  `id`, or `null` for an unknown or revoked one. Compute `grants` here from
  the token's scopes; pact limits them to what the person holds now, unless
  `ownerLimit.tokens` is off. It is called on every request and never cached.
  See
  [Accepting access tokens](Pact-OAuthServer.md#the-hook).
- **`revokeSigningKey(keyId)`** deletes the record or flips its status to
  an inactive one, as `revokeApiKey` does for API keys.
- **`saveSession(session)`** should be an insert (or a
  conditional/keyed write), not a blind upsert of arbitrary ids: session ids
  are pact-minted, and a blind upsert lets a deleted session be resurrected
  by a late write racing a logout.
- **`saveResetToken(record, options?)` / `consumeResetToken(id)`** carry the
  atomic single-use contract: `consumeResetToken` returns and deletes in one
  motion (e.g. `DELETE … WHERE id = $1 RETURNING *`; a read then a delete
  lets two concurrent resets both succeed). Return the record whatever its
  `purpose`: pact checks the purpose after consumption, so a reset token
  presented to `verifyEmail` (or the reverse) is rejected and burned in the
  same motion. When `options?.ifAbsent` is `true` (attempt write-back from
  `verifyEmailCode`), write only if the key is absent (`ON CONFLICT (id) DO
  NOTHING` in SQL, `NX` in Redis) so a concurrent resend is never
  overwritten or rejected.
- **`saveMagicLink(record, options?)` / `consumeMagicLink(id)`** carry the
  same atomic return-and-delete contract without coupling to `users`, so
  Redis/KV (`SET ml:<id> <json> PXAT <ms>` + `GETDEL ml:<id>`, reviving
  `expiresAt: new Date(parsed.expiresAt)` on read) or a SQL table
  (`DELETE … WHERE id = $1 RETURNING *` and `INSERT … ON CONFLICT (id) DO
  UPDATE` on save) both work for existing users and new signups alike. When
  `options?.ifAbsent` is `true` (attempt write-back from
  `verifyMagicLinkCode`), write only if the key is absent (`NX` in Redis,
  `ON CONFLICT (id) DO NOTHING` in SQL) so a concurrent resend is never
  overwritten or rejected. For link tokens, have your `GET` route
  render a confirmation form and consume on `POST` so email link scanners
  cannot burn single-use links; for `kind: 'CODE'`, rate-limit your resend
  endpoint per identifier and per IP because every new code restores the
  five-guess budget.
- **`claimTotpStep(userId, step)`** atomically stores `step` as the user's
  last accepted TOTP step only if it is later than the stored one, and
  returns whether it did: `UPDATE users SET totp_step = $2 WHERE id = $1
  AND (totp_step IS NULL OR totp_step < $2)`, true when a row changed.
- **`countMfaAttempt(userId, window)`** counts one attempt and returns the
  count in the live window, starting a `window`-second one when none is
  live (redis `INCR` + `EXPIRE NX`); **`resetMfaAttempts(userId)`** clears
  it after a success.
- **`savePasskey(record)`, `getPasskey(id)` and `getPasskeys(userId)`** must
  store and return `rpId` when `options.passkeys` is a map of sites.
  `getPasskeys` returns the user's passkeys of every site; pact leaves out
  those with another `rpId`. See
  [Several sites](Pact-Passkeys.md#several-sites).
- **`claimNonce(keyId, nonce, ttl)`** records the nonce for that key for
  `ttl` seconds only if it is not already recorded, and returns whether it
  did: redis `SET <keyId>:<nonce> 1 NX EX <ttl>`, true on `OK`. The HMAC
  and SIGNATURE middleware call it for each signed request whose template
  signs `${x-nonce}`.

Actor ids share one namespace across kinds: user, API-key, signing-key, and
access-token ids must never collide (pact's generated `pact_ak_...` and
`pact_sk_...` key ids, and the sha-256 id of an access token, make this true
by construction; prefix your own ids if you mint them yourself).

## How secrets are stored

Each credential kind has one correct storage treatment, and pact's boundary
shapes assume it:

| Value                                         | Treatment                                        | Why                                                              |
| --------------------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------- |
| Password                                      | pbkdf2 hash (pact hashes it, or `hashPassword`)  | Verification only ever compares hashes                           |
| API-key secret                                | Encrypt at rest, app-side                        | APIKEY comparison and HMAC recomputation both need the raw bytes |
| Signing-key public key                        | Nothing — it is not secret                       | Only the client holds the private key that signs                 |
| OAuth client secret                           | sha-256, app-side, as `secretHash`               | Generated, so a plain hash is enough                             |
| TOTP seed (`mfaSecret`)                       | Encrypt at rest, app-side                        | TOTP computation needs the raw seed                              |
| Session / action / access tokens, OAuth codes | Nothing — the stored `id` is the token's sha-256 | The raw token is shown once and never stored                     |

Hooks return raw secrets: decrypt inside `getApiKey`/`getUser`, encrypt
inside `saveApiKey`/your enrollment write. pact never sees or owns your
encryption keys. The AWS SigV4 model is the precedent for retrievable API
secrets: one secret serves both presented-secret and signature schemes.

## Contract rules

1. Return `null` for absence; throw only for real faults (a down database).
   A thrown hook error surfaces to the caller unchanged — it is never
   swallowed into a false "denied".
2. Hooks may be sync or async; pact awaits everything.
3. Statuses are yours. pact only asks "is this status in `activeStatuses`";
   `PENDING`, `LOCKED`, `TRIAL` and friends are app vocabulary.
4. After changing an actor's grants or status in storage, call
   `invalidatePrincipal(id)` — with caching on, pact cannot see your
   writes. See [Caching](Pact-Caching.md).

---

[← Back to Pact](../README.md)
