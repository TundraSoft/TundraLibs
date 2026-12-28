/**
 * @module
 *
 * Stable, machine-readable error codes for `@tundralibs/norm`. Every
 * typed norm error can carry one on its `context.code`, surfaced as
 * `error.code`, so callers branch on a symbol instead of parsing a
 * message string. Mirrors the drivers package's `EngineErrorCode`
 * union style (see `@tundralibs/drivers/errors/EngineErrorCodes.ts`).
 *
 * Codes are grouped by the surface that raises them. They are additive
 * — new codes may be appended; existing ones are never renamed or
 * repurposed once shipped.
 *
 * @since 1.0.0
 */

/** Union of every stable norm error code. Read it off a caught error
 * as `error.code` (present when the throw-site set one). */
export type NormErrorCode =
  // ── Query surface ({@link NormQueryError}) ─────────────────────────
  /** The requested entity key is not registered. */
  | 'UNKNOWN_ENTITY'
  /** A filter / orderBy / aggregate referenced a column that cannot be
   * filtered (explicit `unfilterable()` or implied by `encrypt()`), or
   * a hashed column was filtered with an unsupported value/operator. */
  | 'NON_FILTERABLE_COLUMN'
  /** An aggregate request is malformed or combined with an
   * incompatible option (relations, masks, total, encrypted column). */
  | 'AGGREGATE_MISUSE'
  /** An upsert `conflictKeys` / `updateOnConflict` / `update` entry is
   * invalid — an encrypted (nondeterministic) key, a virtual mask, a
   * primary-key or insert-only column, a batch that cannot keep a
   * hash sibling in sync, or a copy a `beforeUpdate` hook cannot see. */
  | 'UPSERT_CONFLICT_KEY'
  /** An upsert batch passes different columns in different rows; one
   * conflict clause cannot serve them all. */
  | 'UPSERT_BATCH_SHAPE'
  /** A `db.scope(...)` spec is invalid, or a scoped write would move a
   * row out of its scope. */
  | 'SCOPE_VIOLATION'
  /** A projection is malformed — a bad key, a sub-projection on a
   * non-relation, an unknown target, two values under one output key,
   * or a relation-only projection. */
  | 'INVALID_PROJECTION'
  /** A relation alias in a filter/orderBy/projection resolves to
   * neither a foreign key nor a reverse relation. */
  | 'UNKNOWN_RELATION'
  /** A supplied `EffectiveFrom` on a temporal insert is in the past —
   * history is immutable; versions can only start now or in the future. */
  | 'TEMPORAL_PAST'
  /** A supplied `EffectiveFrom` on a temporal insert is at/before the
   * start of the version it would supersede (it must fall strictly
   * inside the open period). */
  | 'TEMPORAL_OVERLAP'
  /** A filter cannot be run as written — an empty list of values, an
   * `update()` / `delete()` / `findAndLock()` filter that reads through
   * a relation, or `findAndLock()` without a filter. */
  | 'INVALID_FILTER'
  /** A `limit` or `offset` is not a whole number, zero or more. */
  | 'INVALID_PAGING'
  /** A write was given nothing to write — `insert()` / `upsert()` with
   * no rows, or `update()` with no column to set. */
  | 'EMPTY_PAYLOAD'
  /** An `update()` on an audited entity sets a primary-key column from
   * an expression, so norm cannot know the new key to mirror. */
  | 'AUDIT_KEY_EXPRESSION'
  /** `findAndLock()` was called outside a transaction. */
  | 'TRANSACTION_REQUIRED'
  /** `findAndLock()` was given an option it does not take, such as
   * `offset` or `total`. */
  | 'INVALID_OPTION'
  // ── Crypto surface ({@link NormCryptoError}) ───────────────────────
  /** Encryption / decryption was requested but no `secret` was
   * supplied to `new Norm({ secret })`. */
  | 'MISSING_SECRET'
  // ── Instance / configuration ({@link NormError}) ───────────────────
  /** A value passed where a `NormDb` handle was expected is not one
   * (e.g. `runtimeOf()` / the migration seam). */
  | 'INVALID_HANDLE'
  /** `new Norm({...})` engine/database configuration is invalid. */
  | 'INVALID_ENGINE_CONFIG'
  /** `new Norm({ database })` named a known dialect whose engine module
   * has not been imported — import `@tundralibs/norm/engines/<dialect>`,
   * or the root `@tundralibs/norm` barrel which registers all of them. */
  | 'ENGINE_NOT_REGISTERED'
  /** The `cache` config on `new Norm({...})` or a per-entity `cache`
   * TTL is invalid, out of range, or would cache the plaintext of
   * encrypted columns on a non-MEMORY engine. */
  | 'INVALID_CACHE_CONFIG'
  // ── Date and time helpers ({@link NormError}) ──────────────────────
  /** A zoned helper was given a time zone name the runtime does not
   * know. */
  | 'INVALID_TIME_ZONE'
  /** A zoned helper was given an invalid `Date`, or text that is not a
   * date or date-time. Also carried by {@link NormQueryError} when a
   * filter value or `@AsOf` names a day or time no calendar has. */
  | 'INVALID_DATE'
  // ── Definition / registry ({@link NormDefinitionError}) ────────────
  /** Two registry keys map to the same database object, a key is
   * provided by more than one composed schema, or an `audit.name`
   * collides with an entity or another replica. */
  | 'DUPLICATE_ENTITY'
  /** A foreign key references an entity key that is not registered. */
  | 'UNRESOLVED_FK'
  /** A foreign key is structurally invalid — missing target column, a
   * join over an encrypted column, or `SET_NULL` on a NOT NULL column. */
  | 'INVALID_FK'
  /** A column is declared in a way that can never work — a size no
   * database accepts, an id generator length out of range, a builder
   * call the column kind refuses, or a temporal / audit column that
   * collides with a declared one. */
  | 'INVALID_COLUMN'
  /** An `index` / `unique` can never work — it names no column, an
   * encrypted or salted column, or is a `unique` on a temporal table
   * without its end column. Also a temporal key with the same faults. */
  | 'INVALID_INDEX'
  /** A derived reverse-relation name collides with a column, a foreign-key
   * alias, or another reverse on the target entity. */
  | 'REVERSE_COLLISION'
  /** A stored SELECT reads from, or a foreign key targets, a terminal
   * QUERY entity (QUERYs cannot be joined or built upon). */
  | 'TERMINAL_JOIN'
  /** An entity or schema is declared in a way that can never work — an
   * empty name, no columns, `temporal` together with `audit`, or an
   * `audit` with an empty name or no primary key to version by. */
  | 'INVALID_ENTITY'
  // ── Migrations ({@link NormMigrationError}) ────────────────────────
  /** The applied head no longer matches its recorded snapshot hash —
   * the definitions or the snapshot file drifted after apply. */
  | 'DRIFT'
  /** `apply()` would DROP a table/column without `allowDrop`. */
  | 'BLOCKED_DROPS'
  /** A stored plan artifact's hash no longer matches the plan `apply()`
   * would execute. */
  | 'PLAN_HASH_MISMATCH'
  /** A version left a partial-apply checkpoint (engines without
   * transactional DDL), but its plan has changed since — resuming would
   * skip the wrong statements. */
  | 'PLAN_CHANGED'
  /** A reviewed `.sql` plan artifact is missing. */
  | 'MISSING_ARTIFACT'
  /** A versioned snapshot file is missing or unreadable. */
  | 'MISSING_SNAPSHOT'
  /** `snapshot()` / `renderPlans()` on a Migrator whose source cannot
   * be written (e.g. a `memorySource`). */
  | 'READ_ONLY_SOURCE'
  /** A `memorySource` was given a snapshot key that is not a positive
   * integer. */
  | 'INVALID_SOURCE'
  /** A migration lock (file or server-side advisory) could not be
   * acquired within the timeout. */
  | 'LOCK_TIMEOUT'
  /** The server closed the connection holding the migration advisory
   * lock while `apply()` / `rollback()` was running. */
  | 'LOCK_LOST'
  /** A rollback target is not below the applied head. */
  | 'INVALID_ROLLBACK'
  /** A one-way digest column's algorithm changed — there is no
   * plaintext to re-digest, so it cannot be migrated in place. */
  | 'DIGEST_IMMUTABLE'
  /** A table rebuild copied a different row count than the original. */
  | 'REBUILD_COUNT_MISMATCH'
  /** A SQLite table rebuild left rows whose foreign key no longer
   * resolves. */
  | 'FOREIGN_KEY_VIOLATION'
  /** A table rebuild was refused because other tables hold a foreign
   * key to the table and the engine cannot suspend enforcement. */
  | 'REBUILD_REFERENCED'
  /** An unsupported rename was requested (e.g. `renamedFrom` on a
   * VIEW). */
  | 'UNSUPPORTED_RENAME'
  /** Views read each other in a cycle, so none can be created first. */
  | 'VIEW_CYCLE';
