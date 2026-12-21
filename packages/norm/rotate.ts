/**
 * @module
 *
 * `rotateKey()` — re-encrypt every at-rest `.encrypt()` cell from one
 * secret to another, IN PLACE, without a schema migration.
 *
 * Key rotation is an ADMIN activity, not a migration: no snapshot, no
 * plan file, no DDL. Run it during a downtime window (the app stopped,
 * or at least not writing encrypted columns), then restart the app with
 * the new `secret`. It walks each encrypted table by primary-key order
 * in chunks, decrypts each cell with `oldKey`, and re-encrypts it with
 * `newKey` — streaming, so a multi-million-row table never lands in
 * memory at once.
 *
 * ## Resumable + idempotent
 * Every ciphertext carries a fingerprint of the key that produced it
 * (see {@link stampKeyId}). Rotation reads that fingerprint to classify
 * each cell:
 * - stamped with `newKey`  → already rotated, skipped;
 * - stamped with `oldKey`, or LEGACY (un-stamped, written before key-id
 *   support — those pre-date rotation and are under the old key) → rotated;
 * - stamped with some THIRD key → left untouched and counted under
 *   `unknownCells` (a wrong `oldKey` shows up as "0 rotated, everything
 *   unknown", never as silent corruption).
 *
 * So a crashed run resumes safely: re-running skips what already moved.
 *
 * ## Rotation also upgrades the envelope
 * Cells written before the derived-cell-key fast path carry a
 * per-message salt and pay a full PBKDF2 on every read. Rotation
 * re-encrypts through the current default cipher, so rotated cells come
 * out in the fast `data:iv` envelope — after a rotation, every cell
 * reads at plain AES-GCM cost.
 *
 * ## Searchable hashes are rotation-invariant
 * `.hash()` sibling digests are derived from PLAINTEXT, not ciphertext —
 * rotation never touches them, and hashed-equality filters keep working
 * across a rotation with no reindex. `rehash: true` is the exception:
 * it re-digests every sibling with the instance's current hash — the
 * migration onto a `hashPepper`.
 *
 * ## Same key: move cells into the current envelope
 * `oldKey === newKey` re-encrypts every cell that is not already in the
 * instance's current envelope — legacy (un-stamped) cells, and `k1`
 * (PBKDF2) cells once the instance writes with `keyDerivation: 'HKDF'`
 * (`k2`). That is the migration a Cloudflare Workers deployment runs,
 * from a runtime that still allows PBKDF2, before serving from Workers.
 *
 * ## A cell that will not decrypt
 * By default the run stops at the first such cell with a
 * {@link NormCryptoError}. `skipUndecryptable: true` leaves the cell
 * exactly as stored, rotates everything else, and lists what it left in
 * the report's `undecryptable`: per column, a count and the primary keys
 * of up to 100 of those rows. With `dryRun` too, it decrypts each cell
 * and writes nothing, so the preview finds those cells before the real
 * run.
 *
 * ## Audit replicas rotate too
 * An `audit` replica stores its own copy of every version's ciphertext
 * and sibling digest. Rotation walks it like any other table, by its
 * `_auditId` key, and rewrites those cells in place: no version is
 * opened or closed, and the replica has its own entry in the report.
 *
 * @example
 * ```ts ignore
 * import { rotateKey } from '@tundralibs/norm';
 *
 * const report = await rotateKey(db, {
 *   oldKey: Deno.env.get('OLD_SECRET')!,
 *   newKey: Deno.env.get('NEW_SECRET')!,
 *   onProgress: (p) => console.log(`${p.entity}: ${p.rotated} cells`),
 * });
 * console.log(`rotated ${report.rotatedCells} cells across ${report.entities.length} tables`);
 * // then restart the app configured with newKey.
 * ```
 *
 * @since 1.0.0
 */

import type { Query } from '@tundralibs/oql/types';
import { runtimeOf } from './Norm.ts';
import { digestOf } from './compile.ts';
import {
  envelopeTagOf,
  keyFingerprint,
  readEnvelope,
  SIBLING_HASH_ALGORITHM,
} from './crypto.ts';
import { NormCryptoError, NormError } from './errors/mod.ts';

/** Options for {@linkcode rotateKey}. */
export type RotateKeyOptions = {
  /** The secret encrypted cells are CURRENTLY under. */
  readonly oldKey: string;
  /** The secret to re-encrypt cells with. */
  readonly newKey: string;
  /** Rows fetched (and rewritten) per batch. Default `500`. Larger =
   * fewer round-trips, more memory per batch. */
  readonly chunkSize?: number;
  /** Preview only: classify + count what WOULD rotate, decrypt nothing,
   * write nothing. A fast estimate of the job size (it does NOT verify
   * `oldKey` can actually decrypt — the real run does that cell by cell,
   * failing loudly and having written nothing on a bad key). With
   * `skipUndecryptable`, it decrypts every cell the real run would, at
   * the same cost, and reports those that fail. Default `false`. */
  readonly dryRun?: boolean;
  /** Called after each chunk and once when an entity finishes, for
   * progress reporting. May be async — it is awaited. */
  readonly onProgress?: (p: RotateKeyProgress) => void | Promise<void>;
  /** Also re-digest every `.encrypt().hash()` sibling with the instance's
   * current hash (keyed under its `hashPepper` when set). Decrypts every
   * hashed cell, so it is a full pass; idempotent. Default `false`. */
  readonly rehash?: boolean;
  /** Leave a cell that will not decrypt exactly as stored, and its
   * sibling digest with it, instead of stopping the run. Each is counted
   * in the report ({@linkcode RotateKeyReport.undecryptable}). With
   * `dryRun`, each cell is decrypted and nothing is written, so the
   * preview reports what the real run would leave. Default `false`: the
   * run stops at the first such cell with a {@link NormCryptoError}.
   * @since 1.16.0 */
  readonly skipUndecryptable?: boolean;
};

/** Cells {@linkcode rotateKey} left as stored because they would not
 * decrypt (`skipUndecryptable`), for one column under one key.
 * @since 1.16.0 */
export type RotateKeyUndecryptable = {
  /** Registry key of the entity. */
  readonly entity: string;
  /** The encrypted column. */
  readonly column: string;
  /** Which of the two given keys failed to decrypt the cells: the one
   * each cell's stamp names, `oldKey` for a cell with no stamp. */
  readonly key: 'oldKey' | 'newKey';
  /** How many cells. */
  readonly cells: number;
  /** The primary keys of the first 100 of those rows, in primary-key
   * order: the value for a one-column key, an object of the columns for
   * a composite key. Shorter than `cells` when more were left.
   * @since 1.17.0 */
  readonly pks: readonly unknown[];
};

/** Most primary keys one {@linkcode RotateKeyUndecryptable} lists. */
const UNDECRYPTABLE_PK_LIMIT = 100;

/** A progress tick from {@linkcode rotateKey}. */
export type RotateKeyProgress = {
  /** Registry key of the entity being rotated. */
  readonly entity: string;
  /** Rows scanned in this entity so far. */
  readonly scanned: number;
  /** Cells re-encrypted in this entity so far. */
  readonly rotated: number;
  /** `true` on the final tick for this entity. */
  readonly done: boolean;
};

/** Per-entity tally in a {@linkcode RotateKeyReport}. */
export type RotateKeyEntityReport = {
  /** Registry key of the entity. */
  readonly entity: string;
  /** Physical table name. */
  readonly table: string;
  /** Rows scanned. */
  readonly rows: number;
  /** Rows that received (or, in a dry run, WOULD receive) an UPDATE. */
  readonly rotatedRows: number;
  /** Cells re-encrypted under `newKey`. */
  readonly rotatedCells: number;
  /** Cells already under `newKey` (skipped). */
  readonly skippedCells: number;
  /** Cells under neither key — left untouched. `> 0` means data under an
   * unexpected key: investigate (often a mistyped `oldKey`). */
  readonly unknownCells: number;
  /** Sibling digests rewritten (`rehash: true`), or that would be. */
  readonly rehashedCells: number;
  /** Cells left as stored because they would not decrypt
   * (`skipUndecryptable`). */
  readonly undecryptableCells: number;
};

/** What {@linkcode rotateKey} did (or, for `dryRun`, would do). */
export type RotateKeyReport = {
  /** Whether this was a preview (`dryRun`). */
  readonly dryRun: boolean;
  /** Per-entity tallies, in rotation order. */
  readonly entities: readonly RotateKeyEntityReport[];
  /** Total cells re-encrypted across all entities. */
  readonly rotatedCells: number;
  /** Total cells already under `newKey` in the current envelope. */
  readonly skippedCells: number;
  /** Total cells under an unexpected key. */
  readonly unknownCells: number;
  /** Total sibling digests rewritten (`rehash: true`). */
  readonly rehashedCells: number;
  /** Total cells left as stored because they would not decrypt. */
  readonly undecryptableCells: number;
  /** Those cells by entity, column and key, in rotation order. Empty
   * unless `skipUndecryptable` met one. */
  readonly undecryptable: readonly RotateKeyUndecryptable[];
};

/**
 * Re-encrypt every at-rest encrypted cell from `oldKey` to `newKey`,
 * in place. Downtime-first, resumable, idempotent. See the module doc.
 *
 * @param db The handle from `norm.use(...)`.
 * @param opts Old/new keys plus chunking, dry-run, and progress.
 * @returns A tally of what was rotated, skipped, and left untouched.
 * @throws {NormError} `oldKey`/`newKey` missing, or an encrypted entity
 *   has no primary key to address rows by. (Identical keys are allowed:
 *   they move cells into the current envelope.)
 * @throws {NormCryptoError} A cell would not decrypt with `oldKey`
 *   (wrong key on legacy data, corruption, or tampering) — names the
 *   entity, column, and pk. Nothing was left half-written for that row.
 *   Not thrown with `skipUndecryptable`.
 */
export async function rotateKey(
  db: object,
  opts: RotateKeyOptions,
): Promise<RotateKeyReport> {
  const {
    oldKey,
    newKey,
    chunkSize = 500,
    dryRun = false,
    onProgress,
    rehash = false,
    skipUndecryptable = false,
  } = opts;
  if (
    typeof oldKey !== 'string' || oldKey.length === 0 ||
    typeof newKey !== 'string' || newKey.length === 0
  ) {
    throw new NormError(
      'rotateKey(): both oldKey and newKey are required.',
      {},
    );
  }
  // A non-positive or non-integer chunkSize would silently no-op (LIMIT 0
  // rotates nothing yet reports success) or loop pathologically — validate
  // it up front like the keys above, so a caller typo fails loudly.
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new NormError(
      `rotateKey(): chunkSize must be a positive integer (got ` +
        `${JSON.stringify(chunkSize)}).`,
      { chunkSize },
    );
  }

  const runtime = runtimeOf(db);
  const ex = runtime.executor;
  const crypto = runtime.crypto;
  const fpOld = await keyFingerprint(oldKey);
  const fpNew = await keyFingerprint(newKey);
  // A cell is CURRENT when it is under newKey AND in the envelope this
  // instance writes (k1 PBKDF2 / k2 HKDF) — so switching keyDerivation
  // makes same-key cells due for re-encryption.
  const targetTag = envelopeTagOf(crypto.keyDerivation);

  const entities: RotateKeyEntityReport[] = [];
  let rotatedCells = 0;
  let skippedCells = 0;
  let unknownCells = 0;
  let rehashedCells = 0;
  const undecryptable = new Map<
    string,
    RotateKeyUndecryptable & { cells: number; pks: unknown[] }
  >();

  for (const [key, ce] of runtime.compiled) {
    const def = ce.def as {
      type: string;
      name: string;
      dbSchema?: string;
      primaryKeys?: readonly string[];
    };
    // Only stored tables carry encrypted cells and can be UPDATE-d;
    // views/queries are derived and skipped. An audit replica is a stored
    // table: its versions hold their own copies of the ciphertext, so each
    // is rewritten in place by `_auditId`, opening no new version.
    if (def.type !== 'TABLE' && def.type !== 'AUDIT') continue;
    const encCols = [...ce.localEncrypted];
    if (encCols.length === 0) continue;

    const pkCols = def.primaryKeys ?? [];
    if (pkCols.length === 0) {
      throw new NormError(
        `rotateKey(): entity '${key}' has encrypted columns but no ` +
          `primary key — rows cannot be addressed for rewrite.`,
        { norm: runtime.name, subject: key },
      );
    }

    const schema = def.dbSchema !== undefined ? { schema: def.dbSchema } : {};
    const selCols = [...pkCols, ...encCols];
    // `@col` projection + stable pk ordering (LIMIT/OFFSET without an
    // ORDER BY is engine-dependent; pk is stable and the table is static
    // during downtime).
    const projection: Record<string, true> = {};
    for (const c of selCols) projection[`@${c}`] = true;
    const orderBy: Record<string, 'ASC'> = {};
    for (const c of pkCols) orderBy[`@${c}`] = 'ASC';

    let rows = 0;
    let rotatedRows = 0;
    let entRotated = 0;
    let entSkipped = 0;
    let entUnknown = 0;
    let entRehashed = 0;
    let entUndecryptable = 0;

    for (let offset = 0;; offset += chunkSize) {
      const res = await ex.execute<Record<string, unknown>>({
        type: 'SELECT',
        table: def.name,
        ...schema,
        columns: selCols,
        projection,
        orderBy,
        limit: chunkSize,
        offset,
      });
      const batch = res.data as Record<string, unknown>[];
      if (batch.length === 0) break;

      for (const row of batch) {
        rows++;
        const changed: Record<string, unknown> = {};
        let rowRotations = 0;
        for (const col of encCols) {
          const v = row[col];
          if (v === null || v === undefined || typeof v !== 'string') continue;
          const envelope = readEnvelope(v);
          const id = envelope?.keyId ?? null;
          const sibling = rehash ? ce.hashSiblings.get(col) : undefined;
          if (id !== null && id !== fpNew && id !== fpOld) {
            entUnknown++;
            continue; // under a third key — leave it
          }
          const current = id === fpNew && envelope!.tag === targetTag;
          if (current) entSkipped++;
          if (current && sibling === undefined) continue;
          // A dry run decrypts only to find the cells that will not
          // (`skipUndecryptable`); it encrypts and writes nothing.
          let canonical: string | undefined;
          if (!dryRun || skipUndecryptable) {
            // Decrypt with the key the cell is ACTUALLY under: newKey for
            // a same-key envelope move, oldKey for a stamped-old or legacy
            // cell.
            const under = id === fpNew ? 'newKey' : 'oldKey';
            try {
              canonical = await crypto.decrypt(
                v,
                under === 'newKey' ? newKey : oldKey,
                crypto.algorithm,
              );
            } catch (cause) {
              if (!skipUndecryptable) {
                throw new NormCryptoError(
                  {
                    norm: runtime.name,
                    entity: key,
                    column: col,
                    pk: pkOf(row, pkCols),
                    reason: 'decrypt',
                  },
                  cause as Error,
                );
              }
              // Nothing of this cell enters `changed`: it and its sibling
              // stay exactly as stored.
              entUndecryptable++;
              const slot = `${key}.${col}.${under}`;
              const left = undecryptable.get(slot) ??
                { entity: key, column: col, key: under, cells: 0, pks: [] };
              left.cells++;
              if (left.pks.length < UNDECRYPTABLE_PK_LIMIT) {
                left.pks.push(pkOf(row, pkCols));
              }
              undecryptable.set(slot, left);
              continue;
            }
          }
          const plain = dryRun ? undefined : canonical;
          if (!current) {
            rowRotations++;
            entRotated++;
            if (plain !== undefined) {
              changed[col] = await crypto.encrypt(
                plain,
                newKey,
                crypto.algorithm,
              );
            }
          }
          if (sibling !== undefined) {
            rowRotations++;
            entRehashed++;
            if (plain !== undefined) {
              changed[sibling] = await digestOf(
                crypto,
                plain,
                SIBLING_HASH_ALGORITHM,
                crypto.keyedHash !== undefined,
              );
            }
          }
        }
        if (rowRotations > 0) {
          rotatedRows++;
          if (!dryRun) {
            const where: Record<string, unknown> = {};
            for (const c of pkCols) where[`@${c}`] = row[c];
            await ex.execute({
              type: 'UPDATE',
              table: def.name,
              ...schema,
              columns: [...pkCols, ...Object.keys(changed)],
              data: changed,
              where,
            } as Query<'UPDATE'>);
          }
        }
      }

      if (onProgress) {
        await onProgress({
          entity: key,
          scanned: rows,
          rotated: entRotated,
          done: false,
        });
      }
      if (batch.length < chunkSize) break;
    }

    rotatedCells += entRotated;
    skippedCells += entSkipped;
    unknownCells += entUnknown;
    rehashedCells += entRehashed;
    entities.push({
      entity: key,
      table: def.name,
      rows,
      rotatedRows,
      rotatedCells: entRotated,
      skippedCells: entSkipped,
      unknownCells: entUnknown,
      rehashedCells: entRehashed,
      undecryptableCells: entUndecryptable,
    });
    if (onProgress) {
      await onProgress({
        entity: key,
        scanned: rows,
        rotated: entRotated,
        done: true,
      });
    }
  }

  return {
    dryRun,
    entities,
    rotatedCells,
    skippedCells,
    unknownCells,
    rehashedCells,
    undecryptableCells: [...undecryptable.values()].reduce(
      (n, u) => n + u.cells,
      0,
    ),
    undecryptable: [...undecryptable.values()],
  };
}

/** Extract a row's primary key for error context and the report (scalar
 * for a single column, object for a composite). Never encrypted — safe
 * to surface. */
function pkOf(
  row: Record<string, unknown>,
  pkCols: readonly string[],
): unknown {
  if (pkCols.length === 1) return row[pkCols[0]!];
  const out: Record<string, unknown> = {};
  for (const c of pkCols) out[c] = row[c];
  return out;
}
