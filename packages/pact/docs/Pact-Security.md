# Security

The contracts and design decisions an integrator should know before
shipping: how failures map to responses, what pact hides on purpose, and
where the trust boundaries sit.

## Table of Contents

- [The error contract](#the-error-contract)
- [Enumeration resistance](#enumeration-resistance)
- [Bound principals](#bound-principals)
- [HMAC requests](#hmac-requests)
- [Public-key signed requests](#public-key-signed-requests)
- [Owner limit](#owner-limit)
- [OAuth access tokens](#oauth-access-tokens)
- [TOTP](#totp)
- [Magic links & email OTP](#magic-links--email-otp)
- [Password hashing](#password-hashing)
- [Content signing](#content-signing)
- [Trust boundaries](#trust-boundaries)

## The error contract

Authentication failures throw typed errors; authorization answers are
booleans (`assert` being the throwing convenience). Every `PactError`
carries a stable `code`; adapters map mechanically — this is exactly what
the shipped [middleware](../middleware/Pact-Middleware.md) does via
`failureResponse`:

| Codes                                                                                               | Response                                         |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `PACT_AUTH_FAILURE_CODES`: `INVALID_CREDENTIALS`, `NOT_ACTIVE`, `SESSION_EXPIRED`, `REFRESH_REUSED` | 401                                              |
| `PERMISSION_DENIED`, `GRANTS_EXCEED_OWNER`                                                          | 403                                              |
| `USER_EXISTS`                                                                                       | 409                                              |
| `ENCRYPTION_INVALID`, `OAUTH_REQUEST_INVALID`                                                       | 400                                              |
| `MFA_LOCKED`                                                                                        | 429                                              |
| Everything else (`MISSING_HOOK`, `INVALID_GRANTS`, ...)                                             | 500 — config/storage faults, never auth verdicts |

## Enumeration resistance

`INVALID_CREDENTIALS` is deliberately variable-free and collapsed: unknown
identifier, password-less account, and wrong password are the same error,
with comparable pbkdf2 work burned on every path (a dummy hash is verified
for unknown identifiers, so timing does not distinguish them either).
`NOT_ACTIVE` — which does carry the status, so the app can route
"verify your email" vs "suspended" — is reachable only after the password
verified, and is therefore not an existence oracle. What to disclose to
the end user is the application's call; the codes give it the choice.

`requestPasswordReset` and `requestEmailVerification` return `null` for an
unknown identifier rather than throwing, so those endpoints can answer
uniformly. The two flows share one token store, told apart by `purpose`:
a token minted for one flow is rejected — and consumed — by the other.

`requestEmailVerification(identifier, { kind: 'CODE' })` mints a six-digit
code to type instead of a link, checked by `verifyEmailCode(identifier,
code)`. The code comes from crypt's `generateTOTP` over a fresh random
secret that is never stored; magic-link codes are made the same way.
A million codes is guessable without a budget, so a user holds one
code at a time, a new one replaces the last, and each allows five guesses:
the fifth wrong one burns it. A new code restores the budget, so rate-limit
the endpoint that sends one: five sends allow 25 guesses at a million codes.
The stored row keeps the code's sha-256 and the guess count in `code` and
`attempts` ([Storage](Pact-Storage.md)). A short `ttl` suits a code better
than the day-long `verification.ttl`.

## Bound principals

`authenticate` and `principalOf(id)` return principals whose
`hasPermission`/`assert` evaluate against already-resolved grants. The
model is "an object is a proof with a shelf life":

- **Fresh** (within the freshness budget — the `principal` cache TTL, or
  60 seconds uncached, which an access token always is) a check is pure bit math, no I/O.
- **Stale**, or after `invalidatePrincipal`/`revokeApiKey`/
  `revokeSigningKey`/`clearCache` bump the revocation epoch, the object transparently re-resolves by its
  id and swaps its grants — a long-held reference (a WebSocket
  connection) self-heals and sees revocation at its next check.
- **Forged** objects do not work: the check methods close over the
  minting instance, so hand-built objects have nothing to call, and JSON
  cannot even represent bigint grants (deserialized masks clamp to no
  access). Structured clone strips the capability — across a process
  boundary you pass the id and re-resolve, by construction.

Evaluation fails closed throughout: unknown actors, junk ids, negative or
non-bigint masks, and modules absent from grants all deny. Definition
misuse (unknown module or permission name) throws instead — a typo must
never read as "denied".

## HMAC requests

The HMAC scheme verifies a signature over a canonical payload; the engine
never guesses which request bytes are signed — the
[middleware](../middleware/Pact-Middleware.md#signed-exchanges-hmac)
renders it from a template whose mandatory keys are the method, the path,
a timestamp, and an RFC 9530 body digest, rejects timestamps outside
`maxSkew`, and signs the response back over status, server timestamp, and
body digest. Calling `authenticate` directly makes canonicalization your
contract: cover at least what the default template covers.

- **Replay**: the timestamp window bounds replays; adding `${x-nonce}` to
  the request signing template makes each request single-use within that
  window (`INVALID_NONCE` / `NONCE_REUSED`). Nonces are tracked per process
  by default; supply the `claimNonce` hook ([Hooks](Pact-Hooks.md)) across
  multiple replicas. See
  [Signed exchanges](../middleware/Pact-Middleware.md#signed-exchanges-hmac).
- **Payload confidentiality** is separate from integrity: TLS in transit,
  or the middleware's key-bound JWE option end to end. That option derives
  one AES-GCM key per API key (HKDF over the secret, salted with the key
  id) and uses random 96-bit IVs, so the usual per-key message bound
  applies across the key's lifetime — rotate keys rather than run one for
  years at high volume.

## Public-key signed requests

The SIGNATURE scheme verifies the same canonical payload as HMAC, with a
public key registered by `registerSigningKey`, so a leak of pact's storage
cannot sign requests. The rules above on canonicalization and replay apply
unchanged; the differences:

- **Algorithm**: each key is registered with one algorithm, and only that
  algorithm verifies its signatures. The request never names one, so it
  cannot choose a different check.
- **Registration** refuses a JWK with any private member, a key type or
  curve that does not match the algorithm, and an RSA key under 2048 bits;
  pact stores only the public key members.
- **No response signature or JWE**: both need a secret shared with the
  server, and a signing key has none. Rely on TLS for the response.

## Owner limit

A key or access token acts for the user it belongs to. Under the owner limit
it never does more than that user can: a check passes only when its own
grants pass it and the owner's current grants do too. `principal.grants`
shows what is left.

| `options.ownerLimit` | Covers                    | Default |
| -------------------- | ------------------------- | ------- |
| `tokens`             | OAuth access tokens       | `true`  |
| `keys`               | API keys and signing keys | `false` |

- **If your users' permissions are not in pact, set `tokens: false`.** To
  pact those users hold nothing, so every token would be allowed nothing.
- **A key without a `userId` is a service key** and is never limited.
- **The owner is read through `getPrincipal` or `getUser`.** Construction
  throws `MISSING_HOOK` when a limit applies and neither exists. The status
  check already loads the owner, so there is no extra hook call. The one
  exception is a key your own `getPrincipal` answers for.
- **A change to the owner** counts from the next request, or as
  [Caching](Pact-Caching.md#invalidation-is-freshness) describes when
  principals are cached.

With `keys` on, `issueApiKey` and `registerSigningKey` throw
`GRANTS_EXCEED_OWNER` for grants the owner does not hold, and save nothing.
When you change a key's grants in your own storage, make the same check with
`assertWithinOwner`, which works whatever `ownerLimit` says:

```ts
import { Pact, PactError } from '@tundralibs/pact';
import type { PactStoredUser } from '@tundralibs/pact/types';

declare const db: { userById(id: string): Promise<PactStoredUser | null> };

const pact = Pact.create({
  bits: { READ: 1n, EDIT: 2n },
  modulePermissions: { Post: ['READ', 'EDIT'] },
  hooks: {
    getUser: (query) => query.by === 'ID' ? db.userById(query.id) : null,
  },
  options: { ownerLimit: { keys: true } },
});

try {
  await pact.assertWithinOwner('user-1', { Post: 1n | 2n });
} catch (error) {
  if (error instanceof PactError && error.code === 'GRANTS_EXCEED_OWNER') {
    console.log(error.context.excess); // { Post: ['EDIT'] } for a reader
  }
}
```

It reads the owner from your storage, never from the cache. A user who is
missing or inactive holds nothing. A global grant covers every tenant, and a
tenant's grant covers only that tenant.

## OAuth access tokens

The OAUTH scheme looks an access token up by its sha-256 on every request
([Accepting access tokens](Pact-OAuthServer.md#accepting-access-tokens)):

- **Audience**: a token is accepted only at the address it was issued for,
  compared exactly. One stolen from another service, or from another
  resource of yours, is `INVALID_CREDENTIALS`.
- **No mixing with sessions**: a session token never passes as an access
  token, nor the reverse. They come from different hooks.
- **Never more than the person**: the [owner limit](#owner-limit) is on for
  tokens. If you switch it off, `getAccessToken` has to limit `grants`, or a
  token can do more than the person.
- **Expiry**: a request with an expired token is `SESSION_EXPIRED`. A
  principal held across requests can outlive the token by up to 60 seconds.

Your own [sign-in server](Pact-OAuthServer.md#issuing-access-tokens) can be
called by strangers. It accepts PKCE with S256 only, ends a connection when a
used code or an old refresh token comes back, and answers only at addresses the
client is known to have. The [consent page](Pact-OAuthServer.md#the-consent-page)
is yours, and so is limiting how often its routes are called.

## TOTP

`verifyMFA` accepts a code within one 30-second step of now, and each code
works once:

- **Replay.** Once a step is accepted, that step and every earlier one are
  refused (RFC 6238 §5.2), so an intercepted code cannot be reused. The
  `claimTotpStep` hook stores the last step, e.g. a `totp_step` column next
  to `mfa_secret`. Without it pact remembers steps in process memory, which
  protects a single process only.
- **Guessing.** With three valid codes at any moment, unlimited attempts
  make a known password plus brute force practical. `options.mfa` allows
  `maxAttempts` (default 5) per `window` minutes (default 15). Past that,
  `verifyMFA` throws `MFA_LOCKED` even for a correct code, until the window
  ends; map it to 429. `attemptMFA` applies the same count but returns the
  lockout as `{ ok: false, reason: 'LOCKED', window }`, so a sign-in flow
  can answer it without a `try`. A success resets the count. Counts go through the
  `countMfaAttempt` / `resetMfaAttempts` hooks, or process memory without
  them.

Run more than one process? Implement all three hooks, or the protections
hold per process only.

## Magic links & email OTP

`requestMagicLink` / `verifyMagicLink` / `verifyMagicLinkCode` authenticate
an identifier without touching `users`; login, signup, status checks, MFA,
and `createSession` stay in application code:

- **Single use.** `consumeMagicLink` must return and delete atomically
  (Redis `GETDEL` or SQL `DELETE … WHERE id = $1 RETURNING *`). Link tokens
  carry a `<prefix>_ml_` shape guard checked before storage so code-record
  preimages cannot burn a live 6-digit code.
- **Link scanners.** Email security scanners prefetch `GET` URLs and can
  burn single-use links before the user clicks. Render a confirmation button
  on `GET` and consume the token on `POST`, or use `kind: 'CODE'` for a
  6-digit OTP.
- **Code guessing and resends.** Each 6-digit code allows five guesses —
  the fifth wrong one burns it — and retry write-backs pass `{ ifAbsent: true }` so
  an overlapping wrong guess cannot overwrite a fresh code. Because every
  new code restores the five-guess budget and authenticates the identifier,
  rate-limit your resend endpoint per identifier and per IP.

## Password hashing

pact hashes passwords with crypt's `pbkdf2Hash`: 600 000 iterations of
SHA-256 by default. It does this at `register`, `setPassword`, password
reset, and for the dummy hash that unknown identifiers are verified against.
Each stored hash records its own count, so changing the settings never
breaks an existing login.

Cloudflare Workers refuses PBKDF2 above 100 000 iterations, so a Workers
deployment lowers the count:

```ts
import { Pact } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  options: { password: { iterations: 100_000 } },
});
```

Hashes written at a higher count cannot be checked on Workers. crypt throws a
`DigestError` for them rather than reporting a wrong password, so they surface
as a 500, not `INVALID_CREDENTIALS`. Those users need a password reset.

A lower count costs brute-force resistance; a pepper buys it back. Set
`password.pepper` to a server-side secret of at least 32 characters, kept in
the environment and never in the database:

```ts
import { Pact } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Post: ['READ'] },
  options: {
    password: {
      iterations: 100_000,
      pepper: 'a-32-character-or-longer-secret!',
    },
  },
});
```

New hashes are then PBKDF2 over an HMAC-SHA-256 of the password, under a key
HKDF-derived from the pepper, stored as `pepper$pbkdf2-…`. A stolen table
alone cannot be brute-forced. Hashes made before the pepper still verify, and
a successful login against one rewrites it peppered through the
`setPassword` hook when that hook exists. A peppered hash read by an instance
with no pepper fails as `INVALID_OPTION`, a deployment fault rather than a
wrong password. Changing the pepper invalidates every peppered hash, so treat
it like a database encryption key.

For any other scheme, supply the `hashPassword` and `verifyPassword` hooks. pact then
uses them everywhere it hashes, including the dummy hash. They must be
configured together, and the `password` option is refused alongside them.
`verifyPassword` returns `false` for a wrong password and throws only for a
failure that is not the user's.

## Content signing

`sign`/`verifySignature` HMAC arbitrary content. Without an explicit key
they derive one from `session.secret` via HKDF under a distinct info
label, so content signatures and JWTs can never validate as each other
even though one secret is configured.

## Trust boundaries

- **Your process is trusted.** In-process code can call anything; the API
  defends against accidents (fail-closed clamps, unforgeable bound
  principals, loud misconfiguration), not against the codebase itself.
- **Your cache engine is trusted once you opt in** — with write access to
  it, sessions can be minted and principals poisoned; with read access,
  cached API-key secrets leak. See [Caching](Pact-Caching.md).
- **Hooks see raw secrets by design** (API-key secret, TOTP seed) and are
  the place encryption-at-rest happens. See [Hooks](Pact-Hooks.md).
- **Grants never travel through client-reachable channels.** JWTs carry
  only ids; sessions store only ids; principals are re-resolved
  server-side. There is nothing signed-but-readable for a client to tamper
  with.

---

[← Back to Pact](../README.md)
