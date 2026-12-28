# Passkeys

Passwordless sign-in with WebAuthn credentials: four ceremony methods
over the same hook-and-session machinery as every other login. pact
verifies the ceremonies server-side; the browser half is two calls on
the standard JSON APIs, shown in the runnable
[passkey-signin example](../examples/passkey-signin/README.md).

## Table of Contents

- [Configuration](#configuration)
- [Registration](#registration)
- [Login](#login)
- [Several sites](#several-sites)
- [Verification and failure semantics](#verification-and-failure-semantics)
- [Clone detection](#clone-detection)
- [Scope](#scope)

## Configuration

```typescript
import { Pact } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Notes: ['READ'] },
  hooks: {
    /* getUser + the four passkey hooks — see below */
  },
  options: {
    passkeys: {
      rpId: 'example.com', // the domain credentials are scoped to
      rpName: 'Example',
      origins: ['https://app.example.com'],
      // userVerification: 'REQUIRED' (default) | 'PREFERRED' | 'DISCOURAGED'
      // algorithms: ['ES256', 'RS256']
      // timeout: 60000
    },
  },
});
```

Option values follow pact's uppercase convention; pact maps them to the
lowercase wire values WebAuthn expects. `userVerification` defaults to
`'REQUIRED'`: a passkey login replaces the password and the second factor,
so presence alone (an unlocked key without a PIN) is refused. Set
`'PREFERRED'` to accept authenticators that cannot verify the user.
`algorithms` also takes `'ES384'`, `'ES512'`, `'RS384'` and `'RS512'`;
registration offers the listed algorithms in that order. They limit
registration only: login verifies with the algorithm stored on the passkey.
Configuring `passkeys` makes
`getPasskey`, `getPasskeys`, `savePasskey`, `updatePasskeyCounter`, and
`getUser` required — checked at construction, so a missing hook fails at
boot rather than surfacing mid-request. The stored shape is
`PactStoredPasskey` (public key as a JWK string; nothing in it is
secret); a suggested table lives in [Storage](Pact-Storage.md).

## Registration

An authenticated flow — the caller vouches for `userId` (a signed-in
user adding a device, or a signup that just created the account):

```ts ignore
// 1. Begin: options for the browser, a challenge for the app to stash.
const begin = await pact.beginPasskeyRegistration(userId, displayName);
await stash(begin.challenge);

// browser: navigator.credentials.create({
//   publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(begin.options),
// }) → credential.toJSON() back to the server

// 2. Finish: verify and persist.
const record = await pact.finishPasskeyRegistration(userId, responseJson, {
  challenge: await unstash(),
});
```

The challenge is app-owned between the calls, exactly like the OAuth
`state` — pact holds no ceremony state, so **the app must bind finish to
its begin**: authenticate the finish call as the same `userId` the
ceremony was begun for, or key the challenge stash by user and ceremony
kind (`Map<challenge, { kind, userId }>`, as the example does). Under
attestation policy `none` a registration response needs no real
authenticator, so an unbound finish endpoint would let anyone attach
their own passkey to any account. Both ceremonies also re-check that the
user exists and is active at finish time. Existing credentials go into
`excludeCredentials`, so an authenticator refuses to re-register itself.

## Login

```ts ignore
// Identifier-first: allowCredentials narrows to the user's passkeys.
const begin = await pact.beginPasskeyLogin('ada@example.dev');

// Usernameless: empty allowCredentials; the browser offers its
// discoverable credentials and pact resolves the user from the
// asserted credential.
const anonymous = await pact.beginPasskeyLogin();

// Finish mints a session through the standard pipeline — the result is
// a PactLoginResult, the `login` event fires with method 'PASSKEY'.
const result = await pact.finishPasskeyLogin(responseJson, { challenge });

// Or verify only, and mint your own session (device metadata, a ttl).
const principal = await pact.verifyPasskeyLogin(responseJson, { challenge });
await pact.createSession(principal.id, { method: 'PASSKEY', ttl: 60 });
```

An unknown identifier is indistinguishable from a user with no
passkeys; a user with passkeys necessarily reveals their credential ids
in `allowCredentials` — the inherent identifier-first tradeoff. Offer
the usernameless form where that matters. The minted session is an ordinary bearer token: the middleware,
refresh, and logout all apply unchanged.

## Several sites

One `Pact` can serve several apps that each register passkeys under their own
hostname. Do not list both apps in the `origins` of one config for that: pact
accepts any listed origin for any challenge, so a page on one app could
complete a sign-in begun for the other. Give `passkeys` a map of site name to
config, and name the site in every call:

```typescript
import { Pact, type PactPasskeyAssertionResponse } from '@tundralibs/pact';

const pact = Pact.create({
  bits: { READ: 1n },
  modulePermissions: { Notes: ['READ'] },
  hooks: {
    /* getUser + the four passkey hooks */
  },
  options: {
    passkeys: {
      console: {
        rpId: 'console.example.com',
        rpName: 'Example Console',
        origins: ['https://console.example.com'],
      },
      admin: {
        rpId: 'admin.example.com',
        rpName: 'Example Admin',
        origins: ['https://admin.example.com'],
      },
    },
  },
});

// In the admin app. The site is a constant of the app, not an input.
const site = 'admin';

export const beginLogin = (identifier?: string) =>
  pact.beginPasskeyLogin(identifier, { site });

export const finishLogin = (
  response: PactPasskeyAssertionResponse,
  challenge: string,
) => pact.finishPasskeyLogin(response, { challenge, site });
```

`beginPasskeyRegistration(userId, displayName, { site })`,
`finishPasskeyRegistration(userId, response, { challenge, site })` and
`verifyPasskeyLogin(response, { challenge, site })` take it the same way. Pass
the same site to finish as to begin.

**The app that serves the request decides the site. Never read it from the
request.** A caller who picks the site picks whose origins are accepted.

A ceremony uses only its own site's `rpId`, `origins`, `userVerification`,
`algorithms` and `timeout`. Names match exactly, and there is no default: a
missing or unknown site is refused with `INVALID_OPTION` before any hook runs.
So is a site given when `passkeys` is one config. An object with any config
field, such as `rpId` or `timeout`, is read as one config, so a site cannot
take one of those names.

### The stored rpId

Under a map, `finishPasskeyRegistration` sets the site's `rpId` on the record.
`savePasskey` must store it, and `getPasskey` and `getPasskeys` must return it.

This field is what keeps a passkey on its own site. The assertion carries a
hash of an `rpId` too, but the holder of the private key signs that hash, and
a software key can sign any. Without the stored value, someone who got their
own key onto an account through one app could sign in to the others.

pact refuses a passkey stored with another `rpId` as `INVALID_CREDENTIALS`, and
leaves it out of `excludeCredentials` and `allowCredentials`. Both also apply
when `passkeys` is one config. One config never writes `rpId`, though, so use
one `Pact` with a map rather than several over one passkeys table.

Sites that share an `rpId` share passkeys: one registered on either signs in
on both. Their ceremonies stay apart, because each still accepts only its own
origins. Give each site its own `rpId` to keep the passkeys apart as well.

### Moving from one config to a map

Passkeys saved under one config have no `rpId`. Before the switch, give every
one the `rpId` of that config, which is the one it was registered under:

```sql
UPDATE passkeys SET rp_id = 'example.com' WHERE rp_id IS NULL;
```

`getPasskey` and `getPasskeys` may fill it in instead, from what the app knows.
Never fill in the `rpId` of the site being signed in to: that would open the
site to every old passkey. If no site in the map has the old `rpId`, those
passkeys sign in nowhere and their users must register new ones.

A passkey that was missed cannot sign in. It stays in the credential lists, and
once its assertion has passed every check the call throws `INVALID_OPTION`
naming the credential, with no session, no counter update and no event. An
assertion that fails a check gets `INVALID_CREDENTIALS` as usual, so only the
key's holder sees the difference.

### Sessions are not tied to a site

A session minted after a sign-in on one site is accepted by every app that uses
the same `Pact`. An app that needs its sessions apart mints them with its own
`metadata` and checks that on each request:

```ts ignore
const principal = await pact.verifyPasskeyLogin(responseJson, {
  challenge,
  site,
});
const result = await pact.createSession(principal.id, {
  method: 'PASSKEY',
  metadata: { site },
});

// On every request to this app:
const ctx = await pact.authenticate({ scheme: 'BEARER', token });
if (ctx.session?.metadata?.site !== site) {
  throw new Error('session belongs to another app');
}
```

Under the JWT strategy `refresh()` keeps the `metadata`. A session from
`finishPasskeyLogin` or `login` has none, so this check refuses it.

## Verification and failure semantics

Every ceremony verifies the full checklist: clientData type, challenge,
and origin; `rpIdHash` against the configured `rpId`, and the passkey's
stored `rpId` when it has one; user presence, and
user verification when `'REQUIRED'`; the assertion signature against the
stored public key (ECDSA on P-256, P-384 or P-521, or RSASSA-PKCS1-v1_5
with SHA-256, SHA-384 or SHA-512).

| Path                                                             | Failure                                                                                                                                                                   |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `finishPasskeyLogin` / `verifyPasskeyLogin`                      | `INVALID_CREDENTIALS` — collapsed: unknown credential, another site's credential, origin or challenge mismatch, bad signature, and suspected clones are identical outward |
| `finishPasskeyRegistration`                                      | `PASSKEY_REGISTRATION_FAILED` with a diagnostic `reason`                                                                                                                  |
| Ceremonies without `options.passkeys`                            | `INVALID_OPTION`                                                                                                                                                          |
| `site` missing or unknown under a map, or given under one config | `INVALID_OPTION`, before any hook runs                                                                                                                                    |
| Passkey stored without `rpId`, under a map                       | `INVALID_OPTION` when its assertion is valid, else `INVALID_CREDENTIALS`                                                                                                  |
| Malformed `options.passkeys`                                     | `INVALID_OPTION`, thrown at construction, naming the site                                                                                                                 |
| Missing passkey hooks                                            | `MISSING_HOOK`, thrown at construction (the five hooks above)                                                                                                             |
| No session store at login                                        | `MISSING_HOOK` from `finishPasskeyLogin` — a session store is a login-time need, not construction-checked                                                                 |

## Clone detection

A signature counter at or below the stored value (both non-zero) is the
cloned-authenticator signal: the login fails as `INVALID_CREDENTIALS`
and `passkeyCloneSuspected(credentialId, userId)` fires server-side —
the place to alert or force re-enrollment. Synced passkeys (iCloud,
Google Password Manager) report 0 forever and skip the check, per spec.

Two operational notes. An authenticator that reports the same non-zero
counter at registration and its first assertion is treated as a clone on
first use — spec-correct, and rare in practice. And the counter check
races: two assertions read-verify-write concurrently can both pass, so
have `updatePasskeyCounter` reject non-monotonic writes
(`UPDATE ... WHERE sign_count < ?` — see [Storage](Pact-Storage.md)) if
clone detection matters to your deployment.

## Scope

Attestation runs under policy `'none'`: the attestation statement is
parsed but certificate chains are not verified, which is the standard
posture unless you allowlist device models. Full attestation and
Ed25519 credentials are on the [roadmap](../ROADMAP.md); passkey
management (listing and deleting a user's credentials) is app UI over
your own storage.

---

[← Back to Pact](../README.md)
