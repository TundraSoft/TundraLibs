# Storage

A suggested table structure that supports every pact capability — login,
sessions and refresh families, API keys, HMAC, public-key request signing
keys, password reset, MFA, OAuth sign-in, OAuth access tokens, a sign-in server
of your own, and grants.
pact never reads your database directly; these tables are one proven way to
back the [hooks](Pact-Hooks.md), sized so each hook is a single indexed
query. Rename anything; the hook shapes are the only contract.

## Table of Contents

- [Schema](#schema)
- [Exact requirements](#exact-requirements)
- [Hook implementation sketch](#hook-implementation-sketch)
- [Notes per table](#notes-per-table)

## Schema

ANSI-flavoured DDL; adjust types to taste (`TEXT` → `VARCHAR(n)`,
`TIMESTAMP` → `TIMESTAMPTZ` on PostgreSQL, `JSON` → `JSONB`/`TEXT`).

```sql
CREATE TABLE users (
  id             TEXT PRIMARY KEY,          -- stable actor id
  identifier     TEXT NOT NULL UNIQUE,      -- login identifier (email)
  status         TEXT NOT NULL,             -- ACTIVE / PENDING / LOCKED / ...
  password_hash  TEXT,                      -- pbkdf2 string from pact; NULL = password-less
  mfa_secret     TEXT,                      -- TOTP seed, ENCRYPTED app-side; NULL = not enrolled
  totp_step      BIGINT,                    -- last accepted TOTP step (claimTotpStep)
  grants         TEXT NOT NULL,             -- serializeGrants() JSON
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE user_oauth_links (
  provider       TEXT NOT NULL,             -- the oauth instance name ('google')
  subject        TEXT NOT NULL,             -- provider's stable user id
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  profile        JSON,                      -- last normalized profile (optional)
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (provider, subject)
);

CREATE TABLE api_keys (
  id             TEXT PRIMARY KEY,          -- pact_ak_... — the APIKEY actor id
  user_id        TEXT REFERENCES users (id) ON DELETE CASCADE,  -- NULL = service key
  status         TEXT NOT NULL,
  secret         TEXT NOT NULL,             -- ENCRYPTED app-side; hooks decrypt
  grants         TEXT NOT NULL,             -- serializeGrants() JSON
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE signing_keys (
  id             TEXT PRIMARY KEY,          -- pact_sk_... — the APIKEY actor id
  user_id        TEXT REFERENCES users (id) ON DELETE CASCADE,  -- NULL = service key
  status         TEXT NOT NULL,
  public_key     TEXT NOT NULL,             -- normalized JWK JSON; not secret
  algorithm      TEXT NOT NULL,             -- 'EdDSA' | 'ES256' | ... | 'PS256'
  grants         TEXT NOT NULL,             -- serializeGrants() JSON
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id             TEXT PRIMARY KEY,          -- sha-256 of the token (JWT: the family sid)
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at     TIMESTAMP NOT NULL,
  generation     INTEGER,                   -- JWT refresh family generation; NULL for opaque
  rotated_at     TIMESTAMP,                 -- last rotation; NULL for opaque
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX sessions_user_id ON sessions (user_id);  -- deleteSessions(userId)

CREATE TABLE access_tokens (                -- optional: OAuth clients calling your API
  id             TEXT PRIMARY KEY,          -- sha-256 of the token
  connection_id  TEXT NOT NULL,             -- the sign-in it came from
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      TEXT NOT NULL,             -- the OAuth client that holds it
  resource       TEXT NOT NULL,             -- the address it is for
  scopes         JSON NOT NULL,             -- ['posts:read', ...]
  expires_at     TIMESTAMP NOT NULL,
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX access_tokens_connection_id ON access_tokens (connection_id);  -- end one connection

CREATE TABLE oauth_codes (                  -- optional: your own sign-in server
  id             TEXT PRIMARY KEY,          -- sha-256 of the code
  issuer         TEXT NOT NULL,             -- the server that issued it
  client_id      TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  redirect_uri   TEXT NOT NULL,
  resource       TEXT NOT NULL,
  scopes         JSON NOT NULL,
  code_challenge TEXT NOT NULL,             -- PKCE S256
  refresh        BOOLEAN NOT NULL,          -- whether a refresh token follows
  expires_at     TIMESTAMP NOT NULL,        -- 60 seconds on
  metadata       JSON
);

CREATE TABLE oauth_connections (            -- one client connected to one person
  id             TEXT PRIMARY KEY,          -- access_tokens.connection_id
  issuer         TEXT NOT NULL,
  client_id      TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  resource       TEXT NOT NULL,
  scopes         JSON NOT NULL,
  refresh_hash   TEXT,                      -- sha-256 of the refresh token
  previous_refresh_hash TEXT,               -- of the one before it
  rotated_at     TIMESTAMP NOT NULL,        -- when the client last got a token
  expires_at     TIMESTAMP NOT NULL,
  metadata       JSON,
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX oauth_connections_user_id ON oauth_connections (user_id);  -- "connected apps"

CREATE TABLE passkeys (
  id             TEXT PRIMARY KEY,          -- WebAuthn credential id, base64url
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  public_key     TEXT NOT NULL,             -- JWK JSON from registration; not secret
  algorithm      TEXT NOT NULL,             -- 'ES256', 'RS256', ... (6 values)
  sign_count     INTEGER NOT NULL,
  rp_id          TEXT,                      -- rpId it was registered under; needed for several sites
  transports     JSON,                      -- ['internal', 'hybrid', ...]
  metadata       JSON,                      -- device label etc.
  created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX passkeys_user_id ON passkeys (user_id);  -- getPasskeys(userId)

CREATE TABLE reset_tokens (                 -- password reset AND email verification
  id             TEXT PRIMARY KEY,          -- sha-256 of the token
  user_id        TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose        TEXT NOT NULL,             -- 'PASSWORD_RESET' | 'EMAIL_VERIFICATION'
  expires_at     TIMESTAMP NOT NULL,
  code           TEXT,                      -- verification codes only: sha-256 of the code
  attempts       INTEGER                    -- verification codes only: wrong guesses so far
);

CREATE TABLE magic_links (                  -- optional: magic links and email OTP
  id             TEXT PRIMARY KEY,          -- sha-256 of the token or code key
  identifier     TEXT NOT NULL,             -- usually an email; not a users FK
  expires_at     TIMESTAMP NOT NULL,
  code           TEXT,                      -- codes only: sha-256 of the code
  attempts       INTEGER,                   -- codes only: wrong guesses so far
  metadata       JSON
);
```

## Exact requirements

One matrix per table: the exact hook-shape field and TypeScript type each
column serves, whether pact requires it, and the constraint that makes the
hook correct. `NULL` columns map to `undefined` on the hook boundary in
both directions. `created_at` columns are app-only; pact never reads them.

### users

| Column          | Type   | Null     | Hook field · TS type                     | Requirement                                                                       |
| --------------- | ------ | -------- | ---------------------------------------- | --------------------------------------------------------------------------------- |
| `id`            | TEXT   | NOT NULL | `PactStoredUser.id` · `string`           | Primary key; becomes the USER principal id; one id namespace with all key ids     |
| `identifier`    | TEXT   | NOT NULL | — (lookup only)                          | UNIQUE — serves `getUser({by:'IDENTIFIER'})` and settles register races           |
| `status`        | TEXT   | NOT NULL | `.status` · `string`                     | Must hold a value comparable against `activeStatuses`                             |
| `password_hash` | TEXT   | NULL     | `.passwordHash?` · `string`              | pact-written pbkdf2 string via `createUser`/`setPassword`; NULL = password-less   |
| `mfa_secret`    | TEXT   | NULL     | `.mfaSecret?` · `string`                 | Store encrypted; `getUser` returns it decrypted (raw base32 seed)                 |
| `totp_step`     | BIGINT | NULL     | `claimTotpStep` hook                     | Last accepted 30-second TOTP step; updated monotonically (`WHERE totp_step < $2`) |
| `grants`        | TEXT   | NOT NULL | `.grants` · `string`                     | Verbatim `serializeGrants` JSON; never edited in SQL                              |
| `metadata`      | JSON   | NULL     | `.metadata?` · `Record<string, unknown>` | Copied verbatim onto the resolved principal                                       |

### user_oauth_links

| Column     | Type | Null     | Hook field · TS type                | Requirement                                                          |
| ---------- | ---- | -------- | ----------------------------------- | -------------------------------------------------------------------- |
| `provider` | TEXT | NOT NULL | `PactUserQuery.provider` · `string` | The oauth instance name; composite PK `(provider, subject)`          |
| `subject`  | TEXT | NOT NULL | `PactUserQuery.subject` · `string`  | Provider's stable user id; the PK bars one identity → two users      |
| `user_id`  | TEXT | NOT NULL | — (join to `users`)                 | FK; row written from `PactCreateUserInput.oauth` on JIT provisioning |
| `profile`  | JSON | NULL     | `PactCreateUserInput.oauth.profile` | Optional convenience copy; pact never reads it back                  |

### api_keys

| Column     | Type | Null     | Hook field · TS type                     | Requirement                                                                                |
| ---------- | ---- | -------- | ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`       | TEXT | NOT NULL | `PactStoredApiKey.id` · `string`         | Primary key; `<prefix>_ak_` + 32 hex chars as pact generates it                            |
| `user_id`  | TEXT | NULL     | `.userId?` · `string`                    | FK; NULL = service key (no owner gate); non-NULL keys inherit the owner's status           |
| `status`   | TEXT | NOT NULL | `.status` · `string`                     | Gated against `activeStatuses` like a user status                                          |
| `secret`   | TEXT | NOT NULL | `.secret` · `string`                     | Encrypt at rest; `getApiKey` MUST return it decrypted (raw, `<prefix>_as_` + 64 hex chars) |
| `grants`   | TEXT | NOT NULL | `.grants` · `string`                     | Verbatim `serializeGrants` JSON                                                            |
| `metadata` | JSON | NULL     | `.metadata?` · `Record<string, unknown>` | Copied onto the APIKEY principal                                                           |

### signing_keys

| Column       | Type | Null     | Hook field · TS type                         | Requirement                                                                      |
| ------------ | ---- | -------- | -------------------------------------------- | -------------------------------------------------------------------------------- |
| `id`         | TEXT | NOT NULL | `PactStoredSigningKey.id` · `string`         | Primary key; `<prefix>_sk_` + 32 hex chars as pact generates it                  |
| `user_id`    | TEXT | NULL     | `.userId?` · `string`                        | FK; NULL = service key (no owner gate); non-NULL keys inherit the owner's status |
| `status`     | TEXT | NOT NULL | `.status` · `string`                         | Gated against `activeStatuses` like a user status                                |
| `public_key` | TEXT | NOT NULL | `.publicKey` · `string`                      | JWK JSON of the key members only, as `registerSigningKey` wrote it; not a secret |
| `algorithm`  | TEXT | NOT NULL | `.algorithm` · `PactRequestSigningAlgorithm` | Returned verbatim; picks the verification, whatever the request says             |
| `grants`     | TEXT | NOT NULL | `.grants` · `string`                         | Verbatim `serializeGrants` JSON                                                  |
| `metadata`   | JSON | NULL     | `.metadata?` · `Record<string, unknown>`     | Copied onto the APIKEY principal                                                 |

### sessions

| Column       | Type      | Null     | Hook field · TS type                     | Requirement                                                                                            |
| ------------ | --------- | -------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`         | TEXT      | NOT NULL | `PactStoredSession.id` · `string`        | Primary key, pact-minted: 64 hex chars (opaque, sha-256 of the token) or 32 hex chars (JWT family sid) |
| `user_id`    | TEXT      | NOT NULL | `.userId` · `string`                     | FK; index required — `deleteSessions(userId)` deletes by it                                            |
| `expires_at` | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                    | Absolute expiry; must round-trip as a `Date`                                                           |
| `generation` | INTEGER   | NULL     | `.generation?` · `number`                | JWT strategy only; monotonically overwritten on refresh                                                |
| `rotated_at` | TIMESTAMP | NULL     | `.rotatedAt?` · `Date`                   | JWT strategy only; timestamps the last rotation for the grace window                                   |
| `metadata`   | JSON      | NULL     | `.metadata?` · `Record<string, unknown>` | From `createSession(..., { metadata })`                                                                |

### access_tokens

| Column          | Type      | Null     | Hook field · TS type                     | Requirement                                                                           |
| --------------- | --------- | -------- | ---------------------------------------- | ------------------------------------------------------------------------------------- |
| `id`            | TEXT      | NOT NULL | `PactStoredAccessToken.id` · `string`    | Primary key; 64 hex chars (sha-256 of the token)                                      |
| `connection_id` | TEXT      | NOT NULL | `.connectionId` · `string`               | Index it to end one connection; pact does not read it                                 |
| `user_id`       | TEXT      | NOT NULL | `.userId` · `string`                     | FK; the token stops working while this user is inactive                               |
| `client_id`     | TEXT      | NOT NULL | `.clientId` · `string`                   | App-owned; pact does not read it                                                      |
| `resource`      | TEXT      | NOT NULL | `.resource` · `string`                   | Compared exactly with the address being called                                        |
| `scopes`        | JSON      | NOT NULL | `.scopes` · `readonly string[]`          | What `getAccessToken` computes `grants` from; pact does not read it                   |
| `expires_at`    | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                    | Absolute expiry; must round-trip as a `Date`                                          |
| —               | —         | —        | `.grants?` · `string`                    | Not a column: `getAccessToken` computes it ([The hook](Pact-OAuthServer.md#the-hook)) |
| `metadata`      | JSON      | NULL     | `.metadata?` · `Record<string, unknown>` | Copied onto the TOKEN principal                                                       |

### oauth_codes

| Column           | Type      | Null     | Hook field · TS type                     | Requirement                                                                  |
| ---------------- | --------- | -------- | ---------------------------------------- | ---------------------------------------------------------------------------- |
| `id`             | TEXT      | NOT NULL | `PactStoredOAuthCode.id` · `string`      | Primary key; 64 hex chars (sha-256 of the code)                              |
| `issuer`         | TEXT      | NOT NULL | `.issuer` · `string`                     | Compared exactly; another server's code is refused                           |
| `client_id`      | TEXT      | NOT NULL | `.clientId` · `string`                   | Not a foreign key: clients named by an address have no row, up to 2048 chars |
| `user_id`        | TEXT      | NOT NULL | `.userId` · `string`                     | FK; checked again when the code is exchanged                                 |
| `redirect_uri`   | TEXT      | NOT NULL | `.redirectUri` · `string`                | Compared exactly                                                             |
| `resource`       | TEXT      | NOT NULL | `.resource` · `string`                   | One of the server's `resources`, as configured                               |
| `scopes`         | JSON      | NOT NULL | `.scopes` · `readonly string[]`          | What the person approved, `offline_access` included                          |
| `code_challenge` | TEXT      | NOT NULL | `.codeChallenge` · `string`              | 43 chars; not a secret                                                       |
| `refresh`        | BOOLEAN   | NOT NULL | `.refresh` · `boolean`                   | Whether the exchange also issues a refresh token                             |
| `expires_at`     | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                    | 60 seconds after the approval; `consumeCode` returns expired rows too        |
| `metadata`       | JSON      | NULL     | `.metadata?` · `Record<string, unknown>` | From `approve`; copied to the connection                                     |

### oauth_connections

| Column                  | Type      | Null     | Hook field · TS type                      | Requirement                                                    |
| ----------------------- | --------- | -------- | ----------------------------------------- | -------------------------------------------------------------- |
| `id`                    | TEXT      | NOT NULL | `PactStoredOAuthConnection.id` · `string` | Primary key; 64 hex chars; safe to show and to log             |
| `issuer`                | TEXT      | NOT NULL | `.issuer` · `string`                      | Compared exactly; another server's connection is refused       |
| `client_id`             | TEXT      | NOT NULL | `.clientId` · `string`                    | As in `oauth_codes`                                            |
| `user_id`               | TEXT      | NOT NULL | `.userId` · `string`                      | FK, indexed; refreshing is refused while this user is inactive |
| `resource`              | TEXT      | NOT NULL | `.resource` · `string`                    | Copied to each access token                                    |
| `scopes`                | JSON      | NOT NULL | `.scopes` · `readonly string[]`           | The most a refresh may ask for                                 |
| `refresh_hash`          | TEXT      | NULL     | `.refreshHash` · `string \| null`         | `rotateConnection` updates only while it is unchanged          |
| `previous_refresh_hash` | TEXT      | NULL     | `.previousRefreshHash` · `string \| null` | Read only while `refreshGrace` is above 0                      |
| `rotated_at`            | TIMESTAMP | NOT NULL | `.rotatedAt` · `Date`                     | Starts the `refreshGrace` window; must round-trip as a `Date`  |
| `expires_at`            | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                     | Moves with each refresh                                        |
| `metadata`              | JSON      | NULL     | `.metadata?` · `Record<string, unknown>`  | Copied to each access token                                    |

### passkeys

| Column       | Type    | Null     | Hook field · TS type                     | Requirement                                                                                                                            |
| ------------ | ------- | -------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `id`         | TEXT    | NOT NULL | `PactStoredPasskey.id` · `string`        | Primary key; base64url WebAuthn credential id, at most 1364 chars (1023 bytes)                                                         |
| `user_id`    | TEXT    | NOT NULL | `.userId` · `string`                     | FK; index required — `getPasskeys(userId)` selects by it                                                                               |
| `public_key` | TEXT    | NOT NULL | `.publicKey` · `string`                  | JSON-serialized JWK, stored verbatim; verification key, not a secret                                                                   |
| `algorithm`  | TEXT    | NOT NULL | `.algorithm` · `PactPasskeyAlgorithm`    | One of `ES256`, `ES384`, `ES512`, `RS256`, `RS384`, `RS512`                                                                            |
| `sign_count` | INTEGER | NOT NULL | `.signCount` · `number`                  | 0 to 2^32-1; write via `updatePasskeyCounter` guarded `WHERE sign_count < ?`                                                           |
| `rp_id`      | TEXT    | NULL     | `.rpId?` · `string`                      | Set when `options.passkeys` is a map of sites; there a row without it cannot sign in ([Several sites](Pact-Passkeys.md#several-sites)) |
| `transports` | JSON    | NULL     | `.transports?` · `readonly string[]`     | Echoed into `allowCredentials`; store what registration reported                                                                       |
| `metadata`   | JSON    | NULL     | `.metadata?` · `Record<string, unknown>` | App-owned (device label etc.)                                                                                                          |

### reset_tokens

| Column       | Type      | Null     | Hook field · TS type                 | Requirement                                                    |
| ------------ | --------- | -------- | ------------------------------------ | -------------------------------------------------------------- |
| `id`         | TEXT      | NOT NULL | `PactStoredResetToken.id` · `string` | Primary key; 64 hex chars (sha-256 of the token, pact-minted)  |
| `user_id`    | TEXT      | NOT NULL | `.userId` · `string`                 | FK to the user the token was minted for                        |
| `purpose`    | TEXT      | NOT NULL | `.purpose` · `PactTokenPurpose`      | `PASSWORD_RESET` or `EMAIL_VERIFICATION`; returned verbatim    |
| `expires_at` | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                | Absolute window end; `consumeResetToken` deletes on first read |
| `code`       | TEXT      | NULL     | `.code?` · `string`                  | Code-kind email verification only; returned verbatim           |
| `attempts`   | INTEGER   | NULL     | `.attempts?` · `number`              | Code-kind email verification only; returned verbatim           |

### magic_links _(optional — or back `saveMagicLink` / `consumeMagicLink` with Redis `SET … PXAT` + `GETDEL`, reviving `expiresAt` with `new Date(...)` and honoring `options?.ifAbsent` via `NX`)_

| Column       | Type      | Null     | Hook field · TS type                     | Requirement                                                   |
| ------------ | --------- | -------- | ---------------------------------------- | ------------------------------------------------------------- |
| `id`         | TEXT      | NOT NULL | `PactStoredMagicLink.id` · `string`      | Primary key; 64 hex chars (sha-256 of token or code key)      |
| `identifier` | TEXT      | NOT NULL | `.identifier` · `string`                 | Identifier (typically email) being authenticated              |
| `expires_at` | TIMESTAMP | NOT NULL | `.expiresAt` · `Date`                    | Absolute window end; `consumeMagicLink` deletes on first read |
| `code`       | TEXT      | NULL     | `.code?` · `string`                      | Code-kind magic link only; returned verbatim                  |
| `attempts`   | INTEGER   | NULL     | `.attempts?` · `number`                  | Code-kind magic link only; returned verbatim                  |
| `metadata`   | JSON      | NULL     | `.metadata?` · `Record<string, unknown>` | Optional app context echoed back by `verifyMagicLink*`        |

## Hook implementation sketch

```ts ignore
import { deserializeGrants, type PactHooks } from '@tundralibs/pact';

const hooks: PactHooks<'Post' | 'Billing'> = {
  getUser: async (q) => {
    const row = q.by === 'ID'
      ? await db.one('SELECT * FROM users WHERE id = $1', [q.id])
      : q.by === 'IDENTIFIER'
      ? await db.one('SELECT * FROM users WHERE identifier = $1', [
        q.identifier,
      ])
      : await db.one(
        `SELECT u.* FROM users u
           JOIN user_oauth_links l ON l.user_id = u.id
          WHERE l.provider = $1 AND l.subject = $2`,
        [q.provider, q.subject],
      );
    if (row === null) return null;
    return {
      id: row.id,
      status: row.status,
      passwordHash: row.password_hash ?? undefined,
      mfaSecret: row.mfa_secret === null ? undefined : decrypt(row.mfa_secret),
      grants: row.grants,
      metadata: row.metadata ?? undefined,
    };
  },
  getApiKey: async (id) => {
    const row = await db.one('SELECT * FROM api_keys WHERE id = $1', [id]);
    return row === null ? null : {
      id: row.id,
      userId: row.user_id ?? undefined,
      status: row.status,
      secret: decrypt(row.secret), // raw at the hook boundary
      grants: row.grants,
    };
  },
  saveSession: (s) =>
    (s.generation ?? 0) > 0
      // Rotation write: update an existing family only, so a refresh racing
      // a concurrent logout cannot resurrect a deleted session.
      ? db.run(
        `UPDATE sessions SET generation = $2, rotated_at = $3 WHERE id = $1`,
        [s.id, s.generation, s.rotatedAt],
      )
      : db.run(
        `INSERT INTO sessions (id, user_id, expires_at, generation, rotated_at, metadata)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [s.id, s.userId, s.expiresAt, s.generation, s.rotatedAt, s.metadata],
      ),
  getSession: (id) => db.one('SELECT ... FROM sessions WHERE id = $1', [id]),
  deleteSession: (id) => db.run('DELETE FROM sessions WHERE id = $1', [id]),
  deleteSessions: (userId) =>
    db.run('DELETE FROM sessions WHERE user_id = $1', [userId]),
  // getSigningKey: getApiKey over signing_keys, with nothing to decrypt.
  // getAccessToken: worked out in "Accepting access tokens". The hooks of
  // your own sign-in server are listed in "Storing codes and connections".
  // createUser, saveApiKey, revokeApiKey, saveSigningKey,
  // revokeSigningKey, setPassword,
  // saveResetToken, consumeResetToken, saveMagicLink, consumeMagicLink:
  // single-statement writes on the tables above. The save hooks upsert
  // on id (INSERT ... ON CONFLICT (id) DO UPDATE), or DO NOTHING when
  // options?.ifAbsent is true. The consume hooks are DELETE ... RETURNING
  // (or a SELECT + DELETE in one transaction) — return-and-delete is what
  // makes action tokens single-use.
};
```

## Notes per table

- **users** — the unique index on `identifier` is what ultimately settles
  concurrent `register` races; pact's existence check is advisory. Grants
  strings are opaque to SQL: update them by writing a new
  `serializeGrants(...)` value, then call `invalidatePrincipal(userId)`.
- **user_oauth_links** — one row per provider identity. The composite
  primary key prevents one provider identity from linking to two users.
  Linking an existing signed-in user to a new provider is an app flow: an
  authenticated `INSERT` into this table.
- **api_keys** — `secret` is encrypted with your key, not hashed: both the
  APIKEY scheme (constant-time compare) and HMAC (signature recompute) need
  the raw bytes. `revokeApiKey` may delete the row or set a non-active
  status; keep the row when you want revoked keys auditable.
- **signing_keys** — `api_keys` without a secret: the client keeps the
  private key, so this table needs no encryption. `revokeSigningKey` may
  delete the row or set a non-active status, as for API keys.
- **sessions** — for the JWT strategy each row is a refresh family
  (`id` = the `sid` claim), not an access token; access tokens are signed,
  not stored. The sketch above inserts on initial mint (`generation` absent
  or `0`) and runs a plain `UPDATE` on rotation (`generation > 0`) so a
  refresh racing a logout cannot resurrect a deleted row — see [Hooks](Pact-Hooks.md). An `expires_at` sweep
  (cron `DELETE WHERE expires_at < now()`) keeps the table bounded; expiry
  is enforced by pact regardless.
- **access_tokens** — grants are left out on purpose: `getAccessToken`
  computes them from `scopes`, and pact limits them to what the user holds
  now. Deleting a row revokes the token at the next request. The expiry
  sweep applies here too.
- **oauth_codes / oauth_connections** — only for a
  [sign-in server](Pact-OAuthServer.md#storing-codes-and-connections) of your
  own. Make `access_tokens.connection_id` a foreign key to `oauth_connections`
  with `ON DELETE CASCADE`, and deleting a connection also deletes its access
  tokens. The expiry sweep applies to both.
- **passkeys** — one row per registered authenticator; a user may hold
  several. `public_key` is a verification key, so this table needs no
  encryption. Deleting a row revokes the passkey (app management UI).
  Write `updatePasskeyCounter` as a guarded update —
  `UPDATE passkeys SET sign_count = ? WHERE id = ? AND sign_count < ?` —
  so concurrent assertions cannot race the clone check backwards.
- **reset_tokens** — rows are short-lived (default 15-minute reset window,
  24-hour verification window) and deleted on consumption; the same expiry
  sweep applies.
- **magic_links** — rows live for `magicLink.ttl` (default 15 minutes) and
  are deleted on consumption; links and codes nobody redeems stay until the
  same expiry sweep removes them. `identifier` is stored as passed and
  matched exactly, so normalise it (trim, lowercase an email) before both
  `requestMagicLink` and `verifyMagicLinkCode`.

---

[← Back to Pact](../README.md)
