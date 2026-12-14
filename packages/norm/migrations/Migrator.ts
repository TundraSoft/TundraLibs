/**
 * @module
 *
 * `Migrator` — snapshot-based schema migrations over the executor
 * seam. State-based, no hand-written SQL: every version is a full
 * PHYSICAL snapshot (`0001.json`, `0002.json`, …); the diff between
 * consecutive snapshots is the migration, and "down" is the reverse
 * diff.
 *
 * ```ts ignore
 * const mig = new Migrator(db, { dir: './migrations' });
 * await mig.snapshot();          // 0001.json (no-op if unchanged)
 * await mig.plan();              // inspect the DDL first
 * await mig.apply();             // execute + record in _norm_migrations
 * ```
 *
 * Operational concern by design — imported from
 * `@tundralibs/norm/migrations`, never re-exported from the package
 * root, out of the request path and app bundles.
 *
 * @since 1.0.0
 */

import type { Query } from '@tundralibs/oql/types';
import { unrefTimer } from '@tundralibs/compat/runtime';
import { runtimeOf } from '../Norm.ts';
import { readTimeOfDay, utcDay } from '../calendar.ts';
import { digestOf, type Runtime } from '../compile.ts';
import {
  EngineError,
  NormAdvisoryLockError,
  NormMigrationError,
  NormUnsupportedError,
} from '../errors/mod.ts';
import { hashSourceOf } from '../definition/mod.ts';
import { coerceCount } from '../result.ts';
import {
  buildSnapshot,
  fnv1a64,
  type MigrationSnapshot,
  type SnapEntity,
  snapshotHash,
} from './snapshot.ts';
import { readCatalog } from './catalog.ts';
import { compare, locationOf, notCheckedOn } from './verify.ts';
import type { VerifyResult } from './types/mod.ts';
import { diffSnapshots } from './diff.ts';
import {
  isRebuild,
  type MigrationAction,
  rebuildDdlPlan,
  type RebuildTable,
} from './rebuild.ts';
import {
  canonicalizePlain,
  decodePlain,
  SIBLING_HASH_ALGORITHM,
} from '../crypto.ts';
import {
  planFilename,
  renderPlan,
  SQL_DIALECTS,
  type SqlDialect,
  storedPlanHash,
} from './plans.ts';
import { DEFAULT_STALE_MS, FileLock } from './FileLock.ts';
import { TableLock } from './TableLock.ts';
import { dirSource } from './dirSource.ts';
import type { MigrationSource, WritableMigrationSource } from './source.ts';
import {
  HISTORY_TABLE_NAME,
  historyCreateQuery,
  type HistoryRow,
} from './history.ts';
import {
  checkpointUnits,
  PROGRESS_TABLE_NAME,
  progressCreateQuery,
} from './progress.ts';

type Row = Record<string, unknown>;

/** One lock name serializes every migrator against one database. */
const ADVISORY_LOCK_KEY = 'norm:migrator';

/** Rows per page/INSERT during a crypto-transforming rebuild copy. */
const REBUILD_CHUNK = 500;

/** What a rollback of the first version diffs against. */
const EMPTY_SNAPSHOT: MigrationSnapshot = {
  format: 1,
  generatedAt: '',
  hash: '',
  entities: {},
};

/** The longest delay a timer takes; past it a runtime fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The locks one apply()/rollback() holds, in the order taken, and the
 * heartbeat that re-stamps them. */
type LockHold = {
  readonly locks: MigrationLock[];
  timer: ReturnType<typeof setInterval> | undefined;
  /** Each lock's re-stamp in flight, awaited before release. */
  readonly beats: Map<MigrationLock, Promise<void>>;
  /** Set when a re-stamp found a lock lost. */
  lost: boolean;
  /** The reserved connection holding the advisory lock, if any. */
  advisoryLock?: string;
};

/** Serializes migrators against one database across processes —
 * {@link FileLock}, {@link TableLock}, or your own. */
export type MigrationLock = {
  /** Take the lock, waiting up to `timeoutMs`; throws `LOCK_TIMEOUT`. */
  acquire(timeoutMs?: number): Promise<void>;
  /** Refresh a held lock so a long step is not reclaimed as stale.
   * `txId` is the migration transaction open at the time, if any: a
   * lock stored in the database must write inside it. The Migrator also
   * calls it on a timer, about every `lockStaleMs / 3`, with no `txId`.
   * Resolve `false` when the lock is no longer held, and the Migrator
   * stops with `LOCK_LOST`; any other value counts as still held. */
  touch(txId?: string): Promise<boolean | void>;
  /** Release a held lock; idempotent. */
  release(): Promise<void>;
};

/** Where a {@link Migrator} reads snapshots from, and how it locks. */
export type MigratorSourceOptions =
  | {
    /** Migrations directory (versioned snapshots + migrator.lock),
     * locked with a {@link FileLock} in it, and on an engine with no
     * server-side advisory lock also with a {@link TableLock}. */
    dir: string;
    source?: never;
    lock?: never;
  }
  | {
    dir?: never;
    /** Snapshots from anywhere — e.g. {@link memorySource}. */
    source: MigrationSource;
    /** Process lock. Default: a {@link TableLock} on every engine with
     * no server-side advisory lock (SQLite, Turso, D1, Neon, MongoDB);
     * none on Postgres/MariaDB, which take their advisory lock. */
    lock?: MigrationLock;
  };

/** Options for {@link Migrator}. */
export type MigratorOptions = MigratorSourceOptions & {
  /** Rows per page/INSERT during crypto-transforming rebuild copies
   * (default 500). Lower = less memory per batch; NOTE each encrypted
   * cell costs a full PBKDF2 derivation either way. A non-positive
   * (finite) value is floored to 1 — a 0-row page would never advance
   * the copy loop; a non-finite value (`NaN`/`Infinity`) falls back to
   * the default 500. */
  rebuildChunkSize?: number;
  /** Write reviewable `000N.<dialect>.sql` plan artifacts alongside each
   * JSON snapshot (default `false` — JSON only). When enabled, `apply()`
   * additionally hash-verifies the stored plan before executing it (the
   * review gate). Generate the SQL from the JSON on demand at any time
   * with {@linkcode Migrator.renderPlans}. */
  renderSql?: boolean;
  /** Age at which an unstamped `migrator.lock` (or default
   * {@link TableLock} row) is treated as abandoned and reclaimed
   * (default 15 min). A live apply re-stamps its lock on a timer every
   * `lockStaleMs / 3`, or about every 24 days when that is longer than a
   * timer can wait, and at every check, so only a stopped process, or
   * one statement that blocks the process (local SQLite), has to fit in
   * it. `Infinity` disables stale reclaim and the timer. */
  lockStaleMs?: number;
  /** Per-version transaction timeout, in ms, on transactional-DDL
   * engines (Postgres/SQLite). `0` (the default — omitted or passed
   * explicitly, as is any non-positive value) DISARMS the driver's
   * auto-rollback timer so a long rebuild is not capped at the engine's
   * request-scale `transactionTimeout` (120s) — a large chunked crypto
   * REBUILD legitimately runs for many minutes and must not be
   * force-rolled-back mid-copy. Set a POSITIVE value to re-impose a
   * ceiling; it is rounded up to whole seconds and never lands below
   * 1s. */
  transactionTimeoutMs?: number;
};

/** Outcome of a {@link Migrator.snapshot} call. */
export type SnapshotResult = {
  version: number;
  path: string;
  /** false = schema identical to the head snapshot; nothing written. */
  written: boolean;
};

/** Applied-versus-disk migration state. */
export type MigratorStatus = {
  /** Highest applied version (0 = fresh database). */
  dbVersion: number;
  /** Highest snapshot on disk (0 = none yet). */
  fsVersion: number;
  /** On disk but not applied, ascending. */
  pending: ReadonlyArray<number>;
  /** Applied head snapshot's content still hashes to both its own
   * `hash` field and the hash recorded when it was applied. */
  hashOk: boolean;
  /** Pending versions whose content no longer hashes to their own
   * `hash` field, ascending: edited after `snapshot()` wrote them.
   * `apply()` refuses them with `DRIFT`. */
  editedPending: ReadonlyArray<number>;
  /** Versions a failed `apply()` or `rollback()` left partway, on an
   * engine whose DDL does not roll back, ascending. Present only when
   * there is one. The next run of that version resumes after the
   * statements already run.
   * @since 1.17.0 */
  halfApplied?: ReadonlyArray<{
    readonly version: number;
    /** Statements of the version's plan that ran. */
    readonly completed: number;
    /** Statements in that plan. Absent when the snapshots no longer
     * produce it: the next run refuses with `PLAN_CHANGED`. */
    readonly total?: number;
    /** Which run left it. Absent when `total` is. */
    readonly direction?: 'apply' | 'rollback';
  }>;
};

/** One version's planned DDL, suppressed drops, and warnings. */
export type PlannedStep = {
  version: number;
  queries: ReadonlyArray<MigrationAction>;
  /** Drops suppressed by allowDrop:false — surfaced, never silent. */
  blockedDrops: ReadonlyArray<string>;
  /** Apply-time hazards (NOT NULL adds on possibly-populated tables). */
  warnings: ReadonlyArray<string>;
};

/** Options for {@link Migrator.apply}. */
export type ApplyOptions = {
  /** Emit DROP TABLE/COLUMN (default false — data-loss guard). */
  allowDrop?: boolean;
  /** Audit column; defaults to USER/USERNAME env. */
  appliedBy?: string;
  /** Acquire timeout of each lock (default 30s). */
  lockTimeoutMs?: number;
  /** Compute + return the plan without executing anything. */
  dryRun?: boolean;
};

/** Outcome of a {@link Migrator.apply} call. */
export type ApplyResult = {
  applied: ReadonlyArray<number>;
  durationMs: number;
  /** Migration-time hazards/degradations worth reading — e.g. a FK's
   * physical constraint skipped for the target dialect (see
   * `diff.ts`'s `fkPhysicalSkipReason`). Always populated, real applies
   * included, not just `dryRun`. */
  warnings: ReadonlyArray<string>;
  /** Present only for dryRun. */
  plannedQueries?: ReadonlyArray<PlannedStep>;
};

/**
 * Snapshot-based schema migrator over the executor seam. Bind it to a
 * `norm.use(...)` handle and a migrations directory; each version is a
 * full JSON snapshot on disk, the diff between consecutive snapshots is
 * the migration, and "down" is the reverse diff.
 *
 * Operational by design — import from `@tundralibs/norm/migrations`,
 * keep it out of the request path.
 *
 * @example
 * ```ts ignore
 * const mig = new Migrator(db, { dir: './migrations' });
 * await mig.snapshot();    // 0001.json (JSON only — SQL is opt-in)
 * await mig.renderPlans(); // optional: 0001.<dialect>.sql from the JSON
 * await mig.plan();        // inspect the DDL first
 * await mig.apply();       // execute + record in _norm_migrations
 * ```
 */
export class Migrator {
  private readonly __runtime: Runtime;
  private readonly __source: MigrationSource;
  /** The locks an apply()/rollback() takes, in order. */
  private readonly __newLocks: () => MigrationLock[];
  private readonly __chunk: number;
  private readonly __renderSql: boolean;
  private readonly __lockStaleMs: number;
  /** Per-version transaction timeout in SECONDS (0 = disarmed). */
  private readonly __txTimeoutSec: number;
  /** The locks of the apply()/rollback() whose statements are running,
   * so long single steps can re-stamp them mid-run (see __touchLock). */
  private __hold: LockHold | undefined;
  private __historyEnsured = false;
  private __progressEnsured = false;
  /** Parsed snapshots by version, kept for one public call (see
   * `__fresh`), so its drift checks and its plan read the same content. */
  private readonly __snapshotCache = new Map<number, MigrationSnapshot>();
  /** The source's version scan, kept for one public call. */
  private __versionsCache: number[] | undefined;

  /**
   * Bind a migrator to a `norm.use(...)` handle and a migrations
   * directory or {@link MigrationSource}.
   *
   * @param db The handle returned by `norm.use(...)`.
   */
  constructor(db: object, options: MigratorOptions) {
    this.__runtime = runtimeOf(db);
    this.__lockStaleMs = options.lockStaleMs ?? DEFAULT_STALE_MS;
    const staleMs = this.__lockStaleMs;
    // Postgres and MariaDB keep migrators on different hosts apart with
    // their advisory lock; every other engine with a row in the database.
    const hosts = (): MigrationLock[] =>
      this.__runtime.executor.capabilities.advisoryLock
        ? []
        : [new TableLock(db, staleMs)];
    if (options.dir !== undefined) {
      const source = dirSource(options.dir);
      this.__source = source;
      this.__newLocks =
        () => [new FileLock(source.location, staleMs), ...hosts()];
    } else {
      this.__source = options.source;
      const lock = options.lock;
      this.__newLocks = () => lock !== undefined ? [lock] : hosts();
    }
    // A non-positive chunk is nonsense for the rebuild pager: `limit: 0`
    // means UNBOUNDED downstream and `offset += 0` never advances, so the
    // copy loop would re-read the same page forever. Floor at one row.
    const chunk = options.rebuildChunkSize;
    this.__chunk = chunk === undefined || !Number.isFinite(chunk)
      ? REBUILD_CHUNK
      : Math.max(1, Math.floor(chunk));
    this.__renderSql = options.renderSql ?? false;
    // 0 (the default, and any non-positive value) DISARMS the driver's
    // request-scale auto-rollback timer; a positive ms value re-imposes a
    // ceiling (rounded up to whole seconds, the driver's unit; never
    // below 1s when opted in). The `<= 0` test is load-bearing: matching
    // only `undefined` made the DOCUMENTED explicit `transactionTimeoutMs:
    // 0` fall into the clamp and arm a 1-SECOND cap — the polar opposite
    // of "disarmed", killing every version whose DDL ran past a second.
    const txMs = options.transactionTimeoutMs;
    this.__txTimeoutSec = txMs === undefined || !(txMs > 0)
      ? 0
      : Math.max(1, Math.ceil(txMs / 1000));
  }

  /** Re-stamp the in-flight apply/rollback's locks and stop when one is
   * gone. On engines with no server-side advisory lock (Mongo, SQLite)
   * they are the ONLY thing keeping two runners off the same version, so
   * this runs before every statement. No-op when no apply is in flight.
   * The same points check the advisory lock, which also keeps its
   * otherwise idle connection in use.
   *
   * @throws {NormMigrationError} `LOCK_LOST`. */
  private async __touchLock(txId?: string): Promise<void> {
    const hold = this.__hold;
    const held = await Promise.all(
      (hold?.locks ?? []).map((lock) => lock.touch(txId)),
    );
    if (hold !== undefined && held.includes(false)) hold.lost = true;
    if (hold?.lost === true) {
      throw new NormMigrationError(
        `The migration lock was lost: another migrator found it not ` +
          `re-stamped for lockStaleMs (${this.__lockStaleMs}ms), took it ` +
          `over, and may be running at the same time. This process was ` +
          `stopped or starved for that long. Check the schema before ` +
          `applying again.`,
        {
          norm: this.__runtime.name,
          dir: this.__source.location,
          code: 'LOCK_LOST',
        },
      );
    }
    await this.__assertLockHeld(txId);
  }

  /** Take `locks` in order, each re-stamped on a timer about every
   * `lockStaleMs / 3` from the moment it is held, so only a stopped
   * process looks abandoned. When one cannot be taken, release the ones
   * this call took and rethrow: a second call on this Migrator that
   * times out leaves the first one's locks alone. The hold becomes this
   * Migrator's only once the advisory lock is held too (see
   * {@link __withAdvisoryLock}). Each lock has its own
   * touch in flight: a `TableLock` touch waiting on local SQLite's one
   * connection does not hold back the file lock's. A re-stamp that finds
   * a lock lost records it for the next {@link __touchLock} to throw;
   * one that fails is left to the next.
   * @returns The hold, which {@link __unlock} releases. */
  private async __lock(
    locks: MigrationLock[],
    timeoutMs: number | undefined,
  ): Promise<LockHold> {
    const hold: LockHold = {
      locks: [],
      timer: undefined,
      beats: new Map(),
      lost: false,
    };
    const every = this.__lockStaleMs / 3;
    if (locks.length > 0 && every > 0 && Number.isFinite(every)) {
      hold.timer = setInterval(() => {
        for (const lock of hold.locks) {
          if (hold.beats.has(lock)) continue;
          hold.beats.set(
            lock,
            Promise.resolve()
              .then(() => lock.touch())
              .then((held) => {
                if (held === false) hold.lost = true;
              }, () => {})
              .finally(() => hold.beats.delete(lock)),
          );
        }
      }, Math.min(every, MAX_TIMER_MS));
      unrefTimer(hold.timer);
    }
    try {
      for (const lock of locks) {
        await lock.acquire(timeoutMs);
        hold.locks.push(lock);
      }
    } catch (error) {
      await this.__unlock(hold);
      throw error;
    }
    return hold;
  }

  /** Stop `hold`'s heartbeat, wait out its touches in flight, and
   * release its locks, the last taken first. */
  private async __unlock(hold: LockHold): Promise<void> {
    if (this.__hold === hold) this.__hold = undefined;
    clearInterval(hold.timer);
    await Promise.all(hold.beats.values());
    for (const lock of hold.locks.toReversed()) await lock.release();
  }

  /** Stop when the server-side advisory lock is gone. It dies with its
   * connection, so a server that closed that connection has let another
   * migrator in. No-op where no advisory lock is held.
   *
   * @throws {NormMigrationError} `LOCK_LOST`. */
  private async __assertLockHeld(txId?: string): Promise<void> {
    const ex = this.__runtime.executor;
    if (!ex.capabilities.advisoryLock || !ex.advisoryLockHeld) return;
    let cause: Error | undefined;
    const held = await ex.advisoryLockHeld(
      ADVISORY_LOCK_KEY,
      this.__hold?.advisoryLock ?? txId,
    ).catch(
      (error: unknown) => {
        cause = error instanceof Error ? error : new Error(String(error));
        return false;
      },
    );
    if (held) return;
    const timeouts = ex.capabilities.dialect === 'maria'
      ? '`wait_timeout`'
      : '`idle_in_transaction_session_timeout` or `idle_session_timeout`';
    throw new NormMigrationError(
      `The migration advisory lock ('${ADVISORY_LOCK_KEY}') was lost: the ` +
        `server closed the connection that held it, so another migrator ` +
        `may have run at the same time. A likely cause is ${timeouts} ` +
        `ending an idle connection. Check the schema before applying again.`,
      {
        norm: this.__runtime.name,
        dir: this.__source.location,
        code: 'LOCK_LOST',
      },
      cause,
    );
  }

  // ─── Snapshot ──────────────────────────────────────────────────────

  /** Write the next versioned snapshot — unless the schema is
   * hash-identical to the current head.
   *
   * @throws {NormMigrationError} `READ_ONLY_SOURCE` when the source
   *   cannot be written (e.g. a {@link memorySource}). */
  async snapshot(): Promise<SnapshotResult> {
    this.__fresh();
    const source = this.__writable('snapshot');
    const current = buildSnapshot(
      this.__runtime.registry,
      new Date().toISOString(),
    );
    const versions = await this.__fsVersions();
    const head = versions.at(-1);
    if (head !== undefined) {
      const headSnap = await this.__readSnapshot(head);
      if (snapshotHash(headSnap.entities) === current.hash) {
        return {
          version: head,
          path: source.snapshotPath(head),
          written: false,
        };
      }
    }
    const version = (head ?? 0) + 1;
    const path = source.snapshotPath(version);
    await source.writeSnapshot(version, current);
    this.__versionsCache = undefined; // a new version now exists
    // Reviewable `.sql` plan artifacts are opt-in (`renderSql`) — the JSON
    // snapshot is always the source of truth. When enabled they ride along
    // here and apply() hash-verifies them; otherwise generate them on demand
    // with renderPlans(), and apply() runs the freshly-computed plan.
    if (this.__renderSql) {
      const prev = head !== undefined ? await this.__readSnapshot(head) : null;
      await this.__writePlanArtifacts(source, version, prev, current);
    }
    return { version, path, written: true };
  }

  /** (Re)render the `000N.<dialect>.sql` plan artifacts for every
   * snapshot on disk — use after hand-editing definitions or when an
   * artifact went missing. Returns the files written.
   *
   * @throws {NormMigrationError} `READ_ONLY_SOURCE` when the source
   *   cannot be written. */
  async renderPlans(): Promise<
    ReadonlyArray<{ version: number; files: ReadonlyArray<string> }>
  > {
    this.__fresh();
    const source = this.__writable('renderPlans');
    const versions = await this.__fsVersions();
    const out: Array<{ version: number; files: string[] }> = [];
    for (const version of versions) {
      const prevVersion = versions.filter((v) => v < version).at(-1);
      const prev = prevVersion === undefined
        ? null
        : await this.__readSnapshot(prevVersion);
      const curr = await this.__readSnapshot(version);
      const files = await this.__writePlanArtifacts(
        source,
        version,
        prev,
        curr,
      );
      out.push({ version, files });
    }
    return out;
  }

  // ─── Status / plan ─────────────────────────────────────────────────

  /** Where the database stands relative to the snapshots on disk:
   * applied head vs. filesystem head, the pending versions between
   * them, and whether the applied head still hashes to what was
   * recorded (`hashOk: false` means the snapshot file was edited,
   * replaced or deleted after apply), and which pending snapshots were
   * edited (`editedPending`), and any version a failed run left partway
   * (`halfApplied`). Hashes are recomputed from the files' content on
   * every call. */
  async status(): Promise<MigratorStatus> {
    this.__fresh();
    const versions = await this.__fsVersions();
    const fsVersion = versions.at(-1) ?? 0;
    const dbVersion = await this.__dbHeadVersion();
    const pending = versions.filter((v) => v > dbVersion);
    const hashOk = (await this.__appliedDrift(dbVersion)) === undefined;
    const editedPending: number[] = [];
    for (const version of pending) {
      if (ownHashDrift(await this.__readSnapshot(version)) !== undefined) {
        editedPending.push(version);
      }
    }
    const halfApplied = await this.__halfApplied(versions);
    return {
      dbVersion,
      fsVersion,
      pending,
      hashOk,
      editedPending,
      ...(halfApplied.length > 0 ? { halfApplied } : {}),
    };
  }

  /** The checkpoints failed runs left, read without creating their
   * table, each with its plan's statement count when a forward or
   * reverse diff of the snapshots on disk still produces that plan. */
  private async __halfApplied(
    versions: ReadonlyArray<number>,
  ): Promise<NonNullable<MigratorStatus['halfApplied']>> {
    let rows: Row[];
    try {
      rows = (await this.__runtime.executor.execute<Row>({
        type: 'SELECT',
        table: PROGRESS_TABLE_NAME,
        columns: ['version', 'planHash', 'completed'],
        projection: { '@version': true, '@planHash': true, '@completed': true },
        orderBy: { '@version': 'ASC' },
      })).data as Row[];
    } catch (error) {
      if (error instanceof EngineError && error.code === 'TABLE_NOT_FOUND') {
        return [];
      }
      throw error;
    }
    const caps = this.__runtime.executor.capabilities;
    const opts = {
      allowDrop: true,
      inPlaceAlter: caps.alterColumns && caps.alterConstraints,
      dialect: caps.dialect,
    };
    const out: NonNullable<MigratorStatus['halfApplied']>[number][] = [];
    for (const row of rows) {
      const version = coerceCount(row.version);
      const completed = coerceCount(row.completed);
      const stored = String(row.planHash);
      const plans: Array<['apply' | 'rollback', () => MigrationAction[]]> = [];
      if (versions.includes(version)) {
        const prevVersion = versions.filter((v) => v < version).at(-1);
        const prev = prevVersion === undefined
          ? null
          : await this.__readSnapshot(prevVersion);
        const curr = await this.__readSnapshot(version);
        // The plans apply() and rollback() run for this version.
        plans.push(
          ['apply', () => diffSnapshots(prev, curr, opts).actions],
          ['rollback', () =>
            diffSnapshots(curr, prev ?? EMPTY_SNAPSHOT, {
              ...opts,
              reverse: true,
            }).actions],
        );
      }
      let found: (typeof out)[number] = { version, completed };
      for (const [direction, plan] of plans) {
        let actions: MigrationAction[];
        try {
          actions = plan();
        } catch {
          // No run of this version used a plan that fails to diff.
          continue;
        }
        const units = checkpointUnits(actions);
        if (stored === actionsHash(units)) {
          found = { version, completed, total: units.length, direction };
        } else if (stored === actionsHash(actions)) {
          // A checkpoint that counted actions, not statements.
          found = {
            version,
            completed: checkpointUnits(actions.slice(0, completed)).length,
            total: units.length,
            direction,
          };
        } else continue;
        break;
      }
      out.push(found);
    }
    return out;
  }

  /**
   * Where the live database differs from the applied head snapshot:
   * tables and views it lacks or holds as another kind, and of each
   * table the columns missing or extra, nullability, primary key,
   * foreign keys with their `ON DELETE` and `ON UPDATE` actions, and
   * indexes. Each finding says whether it is a leftover of a migration by
   * norm 1.15 or earlier. `notChecked` lists what this engine's check
   * leaves out.
   *
   * Reads the catalog and the migration history only: it runs no DDL,
   * writes nothing, takes no lock, and creates no history table where
   * none exists. A database with nothing applied reports version 0 and
   * no findings.
   *
   * @throws {NormMigrationError} `MISSING_SNAPSHOT` when the applied
   *   head's snapshot cannot be read.
   * @throws {NormUnsupportedError} On an executor that can read no
   *   catalog: a MongoDB executor without `collections`.
   * @since 1.16.0
   */
  async verify(): Promise<VerifyResult> {
    this.__fresh();
    const ex = this.__runtime.executor;
    const dialect = ex.capabilities.dialect;
    const notChecked = notCheckedOn(dialect);
    if (dialect === 'mongo' && ex.collections === undefined) {
      throw new NormUnsupportedError({ feature: 'verify', dialect });
    }
    const version = await this.__dbHeadVersion();
    if (version === 0) return { version, findings: [], notChecked };
    const head = (await this.__readSnapshot(version)).entities;
    const earlier: Record<string, SnapEntity>[] = [];
    for (const v of await this.__fsVersions()) {
      if (v < version) earlier.push((await this.__readSnapshot(v)).entities);
    }
    const locations = [
      ...Object.values(head),
      ...earlier.flatMap((s) =>
        Object.values(s).filter((e) => e.kind === 'VIEW')
      ),
    ].map(locationOf);
    if (locations.length === 0) return { version, findings: [], notChecked };
    const catalog = await readCatalog(ex, locations);
    return { version, findings: compare(catalog, head, earlier), notChecked };
  }

  /** The highest applied version, read without creating the history
   * table: a database without one has applied nothing. */
  private async __dbHeadVersion(): Promise<number> {
    try {
      const res = await this.__runtime.executor.execute<Row>({
        type: 'SELECT',
        table: HISTORY_TABLE_NAME,
        columns: ['version'],
        projection: { '@version': true },
        orderBy: { '@version': 'DESC' },
        limit: 1,
      });
      const row = (res.data as Row[])[0];
      return row === undefined ? 0 : coerceCount(row.version);
    } catch (error) {
      if (error instanceof EngineError && error.code === 'TABLE_NOT_FOUND') {
        return 0;
      }
      throw error;
    }
  }

  /** Why applied version `version`'s snapshot fails its hash check, as
   * the tail of the DRIFT message; `undefined` when it holds or the
   * version is not applied. */
  private async __appliedDrift(version: number): Promise<string | undefined> {
    if (version === 0) return undefined;
    const row = await this.__historyRow(version);
    if (row === undefined) return undefined;
    if (!(await this.__fsVersions()).includes(version)) {
      return `is missing from ${this.__source.location} — was the file ` +
        `deleted after application?`;
    }
    const snap = await this.__readSnapshot(version);
    const edited = ownHashDrift(snap);
    if (edited !== undefined) return edited;
    if (snap.hash !== row.hash) {
      return `no longer matches its recorded hash (recorded ${row.hash}, ` +
        `file ${snap.hash}) — the file and ${HISTORY_TABLE_NAME} disagree: ` +
        `was the file replaced after application?`;
    }
    return undefined;
  }

  /** The DDL each pending version would run, oldest first. Throws
   * loudly when a step needs an ALTER this dialect cannot do. */
  async plan(opts: { allowDrop?: boolean } = {}): Promise<PlannedStep[]> {
    this.__fresh();
    return await this.__plan(opts);
  }

  /** {@linkcode Migrator.plan} on the snapshots this call already read. */
  private async __plan(opts: { allowDrop?: boolean }): Promise<PlannedStep[]> {
    const versions = await this.__fsVersions();
    const dbVersion = await this.__dbHeadVersion();
    if (dbVersion > 0 && !versions.includes(dbVersion)) {
      throw new NormMigrationError(
        `Applied snapshot ${dbVersion} is missing from ${this.__source.location} — ` +
          `pending diffs would baseline against the wrong version. ` +
          `Restore the file.`,
        {
          norm: this.__runtime.name,
          dir: this.__source.location,
          version: dbVersion,
          code: 'MISSING_SNAPSHOT',
        },
      );
    }
    const pending = versions.filter((v) => v > dbVersion);
    const steps: PlannedStep[] = [];
    for (const version of pending) {
      const prevVersion = versions.filter((v) => v < version).at(-1);
      const prev = prevVersion === undefined
        ? null
        : await this.__readSnapshot(prevVersion);
      const curr = await this.__readSnapshot(version);
      const caps = this.__runtime.executor.capabilities;
      const diff = diffSnapshots(prev, curr, {
        allowDrop: opts.allowDrop,
        inPlaceAlter: caps.alterColumns && caps.alterConstraints,
        dialect: caps.dialect,
      });
      steps.push({
        version,
        queries: diff.actions,
        blockedDrops: diff.blockedDrops,
        warnings: diff.warnings,
      });
    }
    return steps;
  }

  // ─── Apply / rollback ──────────────────────────────────────────────

  /**
   * Run every pending migration under a server-side advisory lock,
   * recording each in `_norm_migrations`. Refuses to run on detected
   * drift or a plan-hash mismatch, and suppresses drops unless
   * `allowDrop` is set — data loss is never silent.
   *
   * A version's plan is atomic where the engine allows it: on Postgres
   * and SQLite the DDL **and** its `_norm_migrations` row run inside one
   * transaction, so a mid-plan failure leaves the schema untouched. On
   * MariaDB (DDL implicitly COMMITs) and Mongo it cannot be, so the
   * RETRY is made safe instead — progress is checkpointed per statement
   * in `_norm_migration_progress` and a later apply resumes from there.
   * `docs/NORM-Migrations.md` states the guarantee per dialect.
   *
   * @param opts - `dryRun` returns the plan without executing;
   *   `allowDrop` permits DROP TABLE/COLUMN; `appliedBy` sets the audit
   *   column; `lockTimeoutMs` bounds the lock wait (default 30s).
   * @returns The applied versions and elapsed time (plus the planned
   *   queries when `dryRun`).
   * @throws {NormMigrationError} `DRIFT` when the applied head's content
   *   no longer hashes to its own or its recorded hash, or a pending
   *   snapshot's content to its own, `BLOCKED_DROPS`
   *   when drops are suppressed, `LOCK_TIMEOUT` when either lock cannot
   *   be taken, `LOCK_LOST` when the server closes the advisory lock's
   *   connection mid-run or another migrator reclaims the file or table
   *   lock, or `PLAN_CHANGED` when a checkpointed
   *   version's plan has moved.
   */
  async apply(opts: ApplyOptions = {}): Promise<ApplyResult> {
    const started = Date.now();
    if (opts.dryRun === true) {
      this.__fresh();
      await this.__refuseDrift();
      const steps = await this.__plan({ allowDrop: opts.allowDrop });
      return {
        applied: [],
        durationMs: Date.now() - started,
        warnings: steps.flatMap((s) => s.warnings),
        plannedQueries: steps,
      };
    }

    // Status + plan are computed INSIDE the lock: a plan computed
    // before waiting on a concurrent apply would be stale by the time
    // it runs.
    const hold = await this.__lock(this.__newLocks(), opts.lockTimeoutMs);
    const applied: number[] = [];
    const warnings: string[] = [];
    try {
      // The advisory lock wraps the critical section INSIDE the try: it
      // throws LOCK_TIMEOUT when another host is mid-deploy, and a throw
      // outside would strand migrator.lock on this host forever. The
      // executor pins acquire+release to one connection and releases on
      // every exit path (see __withAdvisoryLock).
      await this.__withAdvisoryLock(hold, opts.lockTimeoutMs, async () => {
        // Read again once the locks are held: a call that ran while this
        // one waited may have read files edited since.
        this.__fresh();
        await this.__refuseDrift();
        const steps = await this.__plan({ allowDrop: opts.allowDrop });
        const blocked = steps.flatMap((s) =>
          s.blockedDrops.map((b) => `v${s.version}: ${b}`)
        );
        if (blocked.length > 0) {
          // Recording a version while silently skipping its drops would
          // permanently desync the database from the snapshot chain.
          throw new NormMigrationError(
            `apply refused: drops are blocked (allowDrop: false) — ` +
              `${blocked.join('; ')}. Pass allowDrop: true, or add ` +
              `renamedFrom hints if these are renames.`,
            {
              norm: this.__runtime.name,
              dir: this.__source.location,
              code: 'BLOCKED_DROPS',
            },
          );
        }
        // steps.length === 0 → the loop is a no-op and `applied` stays
        // empty, yielding the same result as the old empty-plan return.
        for (const step of steps) {
          await this.__touchLock();
          await this.__verifyPlanArtifact(step.version, step.queries);
          warnings.push(...step.warnings);
          await this.__applyStep(step, opts.appliedBy, warnings);
          applied.push(step.version);
        }
      });
    } finally {
      await this.__unlock(hold);
    }
    return { applied, durationMs: Date.now() - started, warnings };
  }

  /**
   * Execute ONE planned version and record it.
   *
   * Transactional-DDL engines (Postgres, SQLite) run the whole plan plus
   * its history row in a single transaction — a failure anywhere rolls
   * the version back completely. Everything else checkpoints per
   * statement so the retry resumes instead of re-emitting.
   */
  private async __applyStep(
    step: PlannedStep,
    appliedBy: string | undefined,
    warnings: string[],
  ): Promise<void> {
    const ex = this.__runtime.executor;
    const stepStart = Date.now();
    const snap = await this.__readSnapshot(step.version);
    const record = (txId?: string): Promise<void> =>
      this.__insertHistory({
        version: step.version,
        hash: snap.hash,
        appliedAt: new Date().toISOString(),
        appliedBy: appliedBy ?? envUser(),
        durationMs: Date.now() - stepStart,
      }, txId);
    // The history table must exist BEFORE the transaction opens — its
    // CREATE is DDL of its own and would join (and on SQLite, be rolled
    // back with) the version's transaction.
    await this.__ensureHistory();
    this.__refuseReferencedRebuilds(step.queries);

    if (ex.capabilities.transactionalDdl) {
      // CREATE_SCHEMA is deliberately left outside the transaction. It
      // never appears in a SQLite plan (no schema object to create —
      // see `diffSnapshots`), and on Postgres/MariaDB it's idempotent
      // (IF NOT EXISTS), so re-running it on a retry is safe.
      const inTx: MigrationAction[] = [];
      for (const q of step.queries) {
        if (!isRebuild(q) && q.type === 'CREATE_SCHEMA') await ex.ddl(q);
        else inTx.push(q);
      }
      const fks = await this.__suspendForeignKeys(inTx);
      try {
        await ex.transaction(async (session) => {
          for (const q of inTx) {
            await this.__touchLock(session.id);
            if (isRebuild(q)) {
              await this.__rebuild(q, inTx, session.id, warnings);
            } else await ex.ddl(q, session.id);
          }
          await fks?.verify(session.id);
          await this.__touchLock(session.id);
          await record(session.id);
        }, { timeout: this.__txTimeoutSec });
      } finally {
        await fks?.restore();
      }
      return;
    }

    await this.__runCheckpointed(step.version, step.queries, warnings);
    await this.__touchLock();
    await record();
    await this.__clearProgress(step.version);
  }

  /** Run `actions` where DDL does not roll back (MariaDB implicitly
   * COMMITs each statement; Mongo and the fetch-only engines have no
   * transactions). Atomicity is impossible, so the RETRY is made safe:
   * checkpoint after every statement and resume from there. */
  private async __runCheckpointed(
    version: number,
    actions: ReadonlyArray<MigrationAction>,
    warnings?: string[],
  ): Promise<void> {
    const units = checkpointUnits(actions);
    const planHash = actionsHash(units);
    let done = await this.__readProgress(version, planHash, actions);
    for (let i = done; i < units.length; i++) {
      const q = units[i]!;
      await this.__touchLock();
      if (isRebuild(q)) await this.__rebuild(q, units, undefined, warnings);
      else await this.__runtime.executor.ddl(q);
      await this.__writeProgress(version, planHash, i + 1, done > 0);
      done = i + 1;
    }
  }

  /**
   * Revert to `to` (default: one version back). Drops are implied —
   * rolling back a CREATE is a DROP. Each reverted version runs under
   * the same per-dialect atomicity rules as {@linkcode Migrator.apply}.
   * The applied head is read inside the locks, and every snapshot the
   * reverse diffs read is checked before any statement runs.
   *
   * @throws {NormMigrationError} `INVALID_ROLLBACK` when `to` is not
   *   below the applied head, `MISSING_SNAPSHOT` when the target's or a
   *   reverted version's snapshot file is gone, `DRIFT` when one of them no
   *   longer hashes to its own or its recorded hash, `LOCK_TIMEOUT` when
   *   either lock cannot be taken, or `LOCK_LOST` when the server closes
   *   the advisory lock's connection mid-run or another migrator
   *   reclaims the file or table lock.
   */
  async rollback(
    opts: { to?: number; lockTimeoutMs?: number } = {},
  ): Promise<{ reverted: ReadonlyArray<number>; durationMs: number }> {
    const started = Date.now();
    const hold = await this.__lock(this.__newLocks(), opts.lockTimeoutMs);
    const reverted: number[] = [];
    try {
      // Same reasoning as apply(): a LOCK_TIMEOUT from the advisory lock
      // must not strand migrator.lock on this host, and a head read
      // before the wait could revert what a concurrent apply left.
      await this.__withAdvisoryLock(hold, opts.lockTimeoutMs, async () => {
        this.__fresh();
        const dbVersion = await this.__dbHeadVersion();
        if (dbVersion === 0) return;
        const target = opts.to ?? dbVersion - 1;
        if (target < 0 || target >= dbVersion) {
          throw new NormMigrationError(
            `rollback target ${target} is not below the applied head ` +
              `${dbVersion}.`,
            {
              norm: this.__runtime.name,
              dir: this.__source.location,
              version: target,
              code: 'INVALID_ROLLBACK',
            },
          );
        }
        const versions = await this.__fsVersions();
        const steps: Array<{ version: number; prev: number | undefined }> = [];
        const checked = new Set<number>();
        // Without the target's snapshot the last reverse diff would run
        // against an earlier one, or none, and drop what the target has.
        if (target > 0 && !versions.includes(target)) {
          throw new NormMigrationError(
            `Cannot roll back to version ${target}: its snapshot file is ` +
              `missing.`,
            {
              norm: this.__runtime.name,
              dir: this.__source.location,
              version: target,
              code: 'MISSING_SNAPSHOT',
            },
          );
        }
        for (let v = dbVersion; v > target; v--) {
          if (!versions.includes(v)) {
            throw new NormMigrationError(
              `Cannot roll back version ${v}: its snapshot file is missing.`,
              {
                norm: this.__runtime.name,
                dir: this.__source.location,
                version: v,
                code: 'MISSING_SNAPSHOT',
              },
            );
          }
          const prev = versions.filter((x) => x < v).at(-1);
          for (const read of prev === undefined ? [v] : [v, prev]) {
            if (checked.has(read)) continue;
            checked.add(read);
            const drift = await this.__appliedDrift(read);
            if (drift !== undefined) {
              throw this.__driftError(
                read,
                `Applied snapshot ${read} ${drift}`,
              );
            }
          }
          steps.push({ version: v, prev });
        }
        for (const { version, prev } of steps) {
          await this.__touchLock();
          const from = await this.__readSnapshot(version);
          const to = prev === undefined
            ? EMPTY_SNAPSHOT
            : await this.__readSnapshot(prev);
          // Reverse diff; drops are the point of a rollback.
          const caps = this.__runtime.executor.capabilities;
          const diff = diffSnapshots(from, to, {
            allowDrop: true,
            inPlaceAlter: caps.alterColumns && caps.alterConstraints,
            dialect: caps.dialect,
            reverse: true,
          });
          await this.__revertStep(version, diff.actions);
          reverted.push(version);
        }
      });
    } finally {
      await this.__unlock(hold);
    }
    return { reverted, durationMs: Date.now() - started };
  }

  /**
   * Delete the checkpoint a failed `apply()` or `rollback()` left for
   * `version`, so the next run of that version starts at its first
   * statement. For a version that refuses with `PLAN_CHANGED`: reconcile
   * the schema by hand first, since the statements the checkpoint
   * counted have run. Takes the same locks as `apply()`.
   *
   * @returns `true` when a checkpoint was deleted, `false` when there
   *   was none.
   * @throws {NormMigrationError} `LOCK_TIMEOUT` when a lock cannot be
   *   taken, or `LOCK_LOST` when it is lost before the delete.
   * @since 1.17.0
   */
  async clearProgress(
    version: number,
    opts: { lockTimeoutMs?: number } = {},
  ): Promise<boolean> {
    const hold = await this.__lock(this.__newLocks(), opts.lockTimeoutMs);
    try {
      return await this.__withAdvisoryLock(
        hold,
        opts.lockTimeoutMs,
        async () => {
          const ex = this.__runtime.executor;
          try {
            const res = await ex.execute<Row>({
              type: 'SELECT',
              table: PROGRESS_TABLE_NAME,
              columns: ['version'],
              projection: { '@version': true },
              where: { '@version': version },
            });
            if (res.data.length === 0) return false;
          } catch (error) {
            if (
              error instanceof EngineError && error.code === 'TABLE_NOT_FOUND'
            ) return false;
            throw error;
          }
          await this.__touchLock();
          await ex.execute({
            type: 'DELETE',
            table: PROGRESS_TABLE_NAME,
            columns: ['version'],
            where: { '@version': version },
          });
          return true;
        },
      );
    } finally {
      await this.__unlock(hold);
    }
  }

  /** Execute ONE reverse diff and un-record the version, under the same
   * per-dialect atomicity rules as {@linkcode Migrator.apply}. */
  private async __revertStep(
    version: number,
    actions: ReadonlyArray<MigrationAction>,
  ): Promise<void> {
    const ex = this.__runtime.executor;
    await this.__ensureHistory();
    this.__refuseReferencedRebuilds(actions);
    if (ex.capabilities.transactionalDdl) {
      const fks = await this.__suspendForeignKeys(actions);
      try {
        await ex.transaction(async (session) => {
          for (const q of actions) {
            await this.__touchLock(session.id);
            if (isRebuild(q)) await this.__rebuild(q, actions, session.id);
            else await ex.ddl(q, session.id);
          }
          await fks?.verify(session.id);
          await this.__touchLock(session.id);
          await this.__deleteHistory(version, session.id);
        }, { timeout: this.__txTimeoutSec });
      } finally {
        await fks?.restore();
      }
      // A rolled-back version can have no checkpoint left to honour.
      await this.__clearProgress(version);
      return;
    }
    await this.__runCheckpointed(version, actions);
    await this.__touchLock();
    await this.__deleteHistory(version);
    await this.__clearProgress(version);
  }

  /** Applied migrations, newest first. */
  async history(): Promise<HistoryRow[]> {
    await this.__ensureHistory();
    const res = await this.__runtime.executor.execute<Row>(
      {
        type: 'SELECT',
        table: HISTORY_TABLE_NAME,
        columns: ['version', 'hash', 'appliedAt', 'appliedBy', 'durationMs'],
        projection: {
          '@version': true,
          '@hash': true,
          '@appliedAt': true,
          '@appliedBy': true,
          '@durationMs': true,
        },
        orderBy: { '@version': 'DESC' },
      },
    );
    return (res.data as Row[]).map((r) => ({
      version: coerceCount(r.version),
      hash: String(r.hash),
      appliedAt: String(r.appliedAt),
      appliedBy: r.appliedBy === null || r.appliedBy === undefined
        ? null
        : String(r.appliedBy),
      durationMs: r.durationMs === null || r.durationMs === undefined
        ? null
        : coerceCount(r.durationMs),
    }));
  }

  // ─── Internals ─────────────────────────────────────────────────────

  /** Run `fn` under the server-side advisory lock when the dialect has
   * one — the file lock only serializes THIS host; CI/CD runs apply
   * from N replicas. Where the engine has no advisory lock, `fn` runs
   * directly (the file or table lock guards it).
   *
   * The executor pins the lock's ACQUIRE and RELEASE to one physical
   * connection so the release always reaches the backend that took the
   * lock — a pooled unlock can otherwise land on a different backend
   * and leak the lock permanently. `hold` becomes this Migrator's when
   * `fn` starts, every lock then held: a second call still waiting
   * leaves the running call's hold alone. `fn`'s own errors propagate
   * unchanged; only an ACQUIRE failure is remapped to `LOCK_TIMEOUT`. */
  private __withAdvisoryLock<T>(
    hold: LockHold,
    timeoutMs: number | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const ex = this.__runtime.executor;
    const run = (lockId?: string): Promise<T> => {
      hold.advisoryLock = lockId;
      this.__hold = hold;
      return fn();
    };
    if (!ex.capabilities.advisoryLock) return run();
    return ex.withAdvisoryLock(ADVISORY_LOCK_KEY, timeoutMs ?? 30_000, run)
      .catch(
        (cause: unknown) => {
          // Only a failure to TAKE the lock becomes LOCK_TIMEOUT; an error
          // thrown by `fn` (a real migration failure) must surface as-is.
          if (cause instanceof NormAdvisoryLockError) {
            throw new NormMigrationError(
              `Another process holds the migration advisory lock ` +
                `('${ADVISORY_LOCK_KEY}') — is a deploy running elsewhere?`,
              {
                norm: this.__runtime.name,
                dir: this.__source.location,
                code: 'LOCK_TIMEOUT',
              },
              cause,
            );
          }
          throw cause;
        },
      );
  }

  /** SQLite only, and only when `actions` holds a rebuild: switch
   * foreign-key enforcement off and `legacy_alter_table` on for the
   * version's transaction. Otherwise renaming a table aside re-points
   * every other table's foreign keys at the aside table, and dropping
   * it then fires their `ON DELETE` actions and leaves them dangling.
   * `PRAGMA foreign_keys` is a no-op inside a transaction, so this runs
   * BEFORE the transaction opens; the engine's single shared handle
   * carries the setting into it.
   * @returns `null` when nothing was changed; otherwise `verify`, which
   *   refuses the version if the rebuilt data breaks a foreign key, and
   *   `restore`, which puts both settings back. */
  private async __suspendForeignKeys(
    actions: ReadonlyArray<MigrationAction>,
  ): Promise<
    null | {
      verify(txId: string): Promise<void>;
      restore(): Promise<void>;
    }
  > {
    const ex = this.__runtime.executor;
    if (ex.capabilities.dialect !== 'sqlite' || !actions.some(isRebuild)) {
      return null;
    }
    const read = async (pragma: string): Promise<number> =>
      Number((await ex.raw(`PRAGMA ${pragma}`)).data[0]?.[pragma] ?? 0);
    const enforced = await read('foreign_keys') === 1;
    const legacy = await read('legacy_alter_table');
    if (enforced) await ex.raw('PRAGMA foreign_keys = OFF');
    await ex.raw('PRAGMA legacy_alter_table = ON');
    return {
      verify: async (txId) => {
        // Enforcement was already off: a check would refuse violations
        // this migration did not cause.
        if (!enforced) return;
        const broken =
          (await ex.raw('PRAGMA foreign_key_check', undefined, txId))
            .data;
        if (broken.length === 0) return;
        const tables = [...new Set(broken.map((row) => String(row.table)))];
        throw new NormMigrationError(
          `Rebuild leaves ${broken.length} row(s) with a broken foreign ` +
            `key in: ${tables.join(', ')}. Nothing was applied.`,
          { norm: this.__runtime.name, code: 'FOREIGN_KEY_VIOLATION' },
        );
      },
      restore: async () => {
        await ex.raw(
          `PRAGMA legacy_alter_table = ${legacy === 1 ? 'ON' : 'OFF'}`,
        );
        if (enforced) await ex.raw('PRAGMA foreign_keys = ON');
      },
    };
  }

  /** Refuse a rebuild of a table other tables reference on an engine
   * that keeps no session between statements (Turso, D1): foreign-key
   * enforcement cannot be suspended there, and the rebuild would fire
   * the referencing tables' `ON DELETE` actions.
   * @throws {NormMigrationError} `REBUILD_REFERENCED`, before any
   *   statement of the version runs. */
  private __refuseReferencedRebuilds(
    actions: ReadonlyArray<MigrationAction>,
  ): void {
    if (this.__runtime.executor.capabilities.transactions) return;
    for (const r of actions) {
      if (!isRebuild(r) || r.referencedBy === undefined) continue;
      throw new NormMigrationError(
        `Rebuild of '${r.entityKey}' is refused: ` +
          `${r.referencedBy.join(', ')} hold a foreign key to it, and ` +
          `this engine cannot suspend foreign-key enforcement for the ` +
          `rebuild. Nothing was applied.`,
        {
          norm: this.__runtime.name,
          subject: r.entityKey,
          code: 'REBUILD_REFERENCED',
        },
      );
    }
  }

  /** Execute a REBUILD_TABLE as {@linkcode rebuildDdlPlan} spells it:
   * drop the table's own foreign keys that block the next steps → drop
   * old indexes → rename aside → create new shape (+ indexes) → copy
   * rows → verify counts → add the table's foreign keys to itself → drop
   * the aside table. Crypto flips stream rows through JS
   * (decrypt / re-encrypt / digest-backfill); structural rebuilds
   * copy with one INSERT…SELECT. NOT crash-safe on MariaDB (DDL
   * implicitly commits) — a failed run leaves `__pre_migrate` behind
   * and the next apply fails on it loudly; the per-statement
   * checkpoint cannot help mid-rebuild, so that case stays manual.
   * @param actions - The version's actions `r` is one of.
   * @param txId - Transaction to run inside, on engines with
   *   transactional DDL (the whole rebuild then rolls back as one).
   * @param warnings - Accumulator for FK-physical-constraint-skipped
   *   messages (see `diff.ts`'s `fkPhysicalSkipReason`) — pushed onto
   *   whatever the caller ultimately surfaces (e.g. `apply()`'s
   *   `ApplyResult.warnings`). Omit to discard (e.g. during rollback,
   *   where a skipped constraint is simply not re-dropped). */
  private async __rebuild(
    r: RebuildTable,
    actions: ReadonlyArray<MigrationAction>,
    txId?: string,
    warnings?: string[],
  ): Promise<void> {
    const ex = this.__runtime.executor;
    // ONE shared plan builder feeds this loop AND the stored plan
    // artifacts — see rebuildDdlPlan.
    const plan = rebuildDdlPlan(r, ex.capabilities.dialect, actions);
    warnings?.push(...plan.warnings);
    const aside = plan.aside;
    for (const q of plan.preCopy) await ex.ddl(q, txId);

    if (plan.structuralCopy !== null) {
      await ex.execute(plan.structuralCopy, txId);
    } else {
      await this.__copyTransformed(r, aside, txId);
    }

    // 4. Verify BEFORE dropping the source of truth.
    const count = async (
      table: string,
      dbSchema: string | undefined,
      cols: string[],
    ): Promise<number> => {
      const res = await ex.execute<Record<string, unknown>>(
        {
          type: 'COUNT',
          table,
          ...(dbSchema !== undefined ? { schema: dbSchema } : {}),
          columns: cols,
        },
        txId,
      );
      return coerceCount(
        (res.data[0] as Record<string, unknown> | undefined)?.Count ??
          res.count,
      );
    };
    const copied = await count(
      r.to.name,
      r.to.dbSchema,
      Object.keys(r.to.columns),
    );
    const original = await count(
      aside,
      r.from.dbSchema,
      Object.keys(r.from.columns),
    );
    if (copied !== original) {
      throw new NormMigrationError(
        `Rebuild of '${r.entityKey}': copied ${copied} of ${original} ` +
          `rows — the original is preserved as '${aside}'.`,
        {
          norm: this.__runtime.name,
          subject: r.entityKey,
          code: 'REBUILD_COUNT_MISMATCH',
        },
      );
    }
    for (const q of plan.postCopy) await ex.ddl(q, txId);
  }

  /** Crypto-transforming copy: decrypt what WAS encrypted, encrypt
   * what IS, backfill digest siblings from the recovered plaintext.
   * CHUNKED — pages the aside table by pk order and inserts per
   * batch, so a multi-million-row rebuild never materializes the
   * whole table in memory. A table with a foreign key to itself is
   * paged parent first on Turso and D1: see `__parentFirst`. */
  private async __copyTransformed(
    r: RebuildTable,
    aside: string,
    txId?: string,
  ): Promise<void> {
    const ex = this.__runtime.executor;
    const crypto = this.__runtime.crypto;
    const secret = crypto.secret;
    if (secret === undefined || secret.length === 0) {
      throw new NormMigrationError(
        `Rebuild of '${r.entityKey}' rewrites encrypted data — a ` +
          `'secret' must be configured on the Norm instance.`,
        {
          norm: this.__runtime.name,
          subject: r.entityKey,
          code: 'MISSING_SECRET',
        },
      );
    }
    const schema = r.from.dbSchema !== undefined
      ? { schema: r.from.dbSchema }
      : {};
    const projection: Record<string, true> = {};
    for (const [, prev] of r.pairs) projection[`@${prev}`] = true;
    // Stable paging order: LIMIT/OFFSET without ORDER BY is
    // engine-dependent. The aside table is static (locks held), but
    // pk order makes the walk deterministic everywhere.
    const orderBy: Record<string, 'ASC'> = {};
    for (const pkCol of r.from.primaryKeys ?? []) orderBy[`@${pkCol}`] = 'ASC';

    const outCols = new Set<string>(r.pairs.map(([cur]) => cur));
    // Target-side digest siblings to (re)compute from plaintext.
    const siblings: Array<[string, string]> = []; // [siblingCol, sourceCol]
    for (const col of Object.keys(r.to.columns)) {
      const source = hashSourceOf(col);
      if (source === null) continue;
      if (r.to.columns[source]?.hash === true) {
        siblings.push([col, source]);
        outCols.add(col);
      }
    }

    const pages = await this.__parentFirst(r, aside, orderBy, txId);
    const pk = r.from.primaryKeys ?? [];
    for (let page = 0, offset = 0;; page++, offset += this.__chunk) {
      if (pages !== null && page === pages.length) break;
      const keys = pages?.[page];
      const res = await ex.execute<Record<string, unknown>>(
        {
          type: 'SELECT',
          table: aside,
          ...schema,
          columns: r.pairs.map(([, prev]) => prev),
          projection,
          ...(keys !== undefined
            ? {
              where: (pk.length === 1
                ? { [`@${pk[0]}`]: { $in: keys.map(([value]) => value) } }
                : {
                  $or: keys.map((values) =>
                    Object.fromEntries(
                      pk.map((col, i) => [`@${col}`, values[i]]),
                    )
                  ),
                }) as Query<'SELECT'>['where'],
            }
            : {
              ...(Object.keys(orderBy).length > 0 ? { orderBy } : {}),
              limit: this.__chunk,
              offset,
            }),
        },
        txId,
      );
      const batch = res.data as Record<string, unknown>[];
      if (batch.length === 0) break;
      const out: Record<string, unknown>[] = [];
      for (const row of batch) {
        const target: Record<string, unknown> = {};
        const plain = new Map<string, string>(); // canonical plaintext
        for (const [cur, prev] of r.pairs) {
          // Old-side siblings are recomputed, not copied.
          if (
            hashSourceOf(cur) !== null &&
            r.to.columns[hashSourceOf(cur)!]?.hash === true
          ) continue;
          let v = row[prev];
          const was = r.from.columns[prev]!;
          const is = r.to.columns[cur]!;
          if (v !== null && v !== undefined) {
            if (was.encrypt === true && typeof v === 'string') {
              // Canonical plaintext; decode only when it LEAVES crypto.
              const canonical = await crypto.decrypt(
                v,
                secret,
                crypto.algorithm,
              );
              v = is.encrypt === true
                ? await crypto.encrypt(canonical, secret, crypto.algorithm)
                : decodePlain(canonical, is.type);
              plain.set(cur, canonical);
            } else if (was.encrypt !== true && is.encrypt === true) {
              const canonical = coerceCanonical(v, was.type);
              plain.set(cur, canonical);
              v = await crypto.encrypt(canonical, secret, crypto.algorithm);
            } else if (is.hash === true) {
              // Unchanged plaintext column gaining a sibling.
              plain.set(cur, coerceCanonical(v, was.type));
            }
          }
          target[cur] = v ?? null;
        }
        for (const [sibling, source] of siblings) {
          const canonical = plain.get(source);
          target[sibling] = canonical === undefined ? null : await digestOf(
            crypto,
            canonical,
            SIBLING_HASH_ALGORITHM,
            crypto.keyedHash !== undefined,
          );
        }
        out.push(target);
      }

      if (out.length > 0) {
        await ex.execute(
          {
            type: 'INSERT',
            table: r.to.name,
            ...(r.to.dbSchema !== undefined ? { schema: r.to.dbSchema } : {}),
            columns: [...outCols],
            data: out as Query<'INSERT'>['data'],
          },
          txId,
        );
      }
      // Re-stamp the file lock per chunk: a multi-million-row crypto
      // rebuild (a full PBKDF2 per encrypted cell) can run for many
      // minutes — far past the stale TTL — and on engines with no
      // server-side advisory lock the file lock is all that stops a
      // contender from reclaiming and running the same version.
      await this.__touchLock(txId);
      if (pages === null && batch.length < this.__chunk) break;
    }
  }

  /** Turso and D1 check a foreign key from a table to itself at the end
   * of each INSERT, and keep no session to suspend the check in. There a
   * crypto copy goes parent first: no row in a page before the page of
   * the row it references. Rows in a cycle, and the rows that reference
   * them, go in one last page, which one INSERT checks at once. This
   * reads the key columns of every row before the copy starts.
   * @returns Pages of primary-key values, or `null` to page in
   *   primary-key order. */
  private async __parentFirst(
    r: RebuildTable,
    aside: string,
    orderBy: Record<string, 'ASC'>,
    txId?: string,
  ): Promise<unknown[][][] | null> {
    const ex = this.__runtime.executor;
    const pk = r.from.primaryKeys ?? [];
    if (
      ex.capabilities.dialect !== 'sqlite' ||
      ex.capabilities.transactionalDdl || pk.length === 0
    ) return null;
    // Each key from the table to itself, as [child, parent] columns of
    // the aside table.
    const prev = new Map(r.pairs);
    const keys: [string[], string[]][] = [];
    for (const fk of Object.values(r.to.foreignKeys ?? {})) {
      if (
        fk.references.table !== r.to.name ||
        fk.references.schema !== r.to.dbSchema
      ) continue;
      const child = fk.columns.map((col) => prev.get(col));
      const parent = fk.references.columns.map((col) => prev.get(col));
      if ([...child, ...parent].every((col) => col !== undefined)) {
        keys.push([child as string[], parent as string[]]);
      }
    }
    if (keys.length === 0) return null;
    const columns = [...new Set([...pk, ...keys.flat(2)])];
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0;; offset += this.__chunk) {
      const res = await ex.execute<Record<string, unknown>>(
        {
          type: 'SELECT',
          table: aside,
          ...(r.from.dbSchema !== undefined ? { schema: r.from.dbSchema } : {}),
          columns,
          projection: Object.fromEntries(
            columns.map((col) => [`@${col}`, true]),
          ),
          orderBy,
          limit: this.__chunk,
          offset,
        },
        txId,
      );
      rows.push(...(res.data as Record<string, unknown>[]));
      if (res.data.length < this.__chunk) break;
    }
    // A key with a NULL column references nothing.
    const valueOf = (row: Record<string, unknown>, cols: string[]) =>
      cols.some((col) => row[col] === null || row[col] === undefined)
        ? undefined
        : JSON.stringify(cols.map((col) => String(row[col])));
    const children: number[][] = rows.map(() => []);
    const waiting: number[] = rows.map(() => 0);
    for (const [child, parent] of keys) {
      const byValue = new Map<string, number>();
      rows.forEach((row, i) => {
        const value = valueOf(row, parent);
        if (value !== undefined) byValue.set(value, i);
      });
      rows.forEach((row, i) => {
        const value = valueOf(row, child);
        const p = value === undefined ? undefined : byValue.get(value);
        if (p === undefined || p === i) return;
        children[p]!.push(i);
        waiting[i]!++;
      });
    }
    const order = rows.flatMap((_, i) => waiting[i] === 0 ? [i] : []);
    for (let n = 0; n < order.length; n++) {
      for (const c of children[order[n]!]!) {
        if (--waiting[c]! === 0) order.push(c);
      }
    }
    const pages: number[][] = [];
    for (let i = 0; i < order.length; i += this.__chunk) {
      pages.push(order.slice(i, i + this.__chunk));
    }
    const rest = rows.flatMap((_, i) => waiting[i]! > 0 ? [i] : []);
    if (rest.length > 0) pages.push(rest);
    return pages.map((page) => page.map((i) => pk.map((col) => rows[i]![col])));
  }

  /** Render + write `000N.<dialect>.sql` for every SQL dialect.
   * Always `allowDrop: true` — reviewers must SEE implied drops. */
  private async __writePlanArtifacts(
    source: WritableMigrationSource,
    version: number,
    prev: MigrationSnapshot | null,
    curr: MigrationSnapshot,
  ): Promise<string[]> {
    const files: string[] = [];
    for (const dialect of SQL_DIALECTS) {
      const diff = diffSnapshots(prev, curr, {
        allowDrop: true,
        inPlaceAlter: dialect !== 'sqlite',
        dialect,
      });
      const rendered = renderPlan(version, dialect, diff.actions);
      await source.writePlan(version, dialect, rendered.text);
      files.push(source.planPath(version, dialect));
    }
    return files;
  }

  /** The review contract: recompute THIS dialect's plan for the
   * version and refuse when its hash no longer matches the stored
   * artifact — production must execute exactly what was reviewed.
   * Mongo has no SQL artifacts; it skips. */
  private async __verifyPlanArtifact(
    version: number,
    actions: PlannedStep['queries'],
  ): Promise<void> {
    const caps = this.__runtime.executor.capabilities;
    if (caps.dialect === 'mongo') return;
    const dialect = caps.dialect as SqlDialect;
    const stored = await this.__source.plan?.(version, dialect);
    // SQL plans are opt-in (`renderSql` / `renderPlans()`). With no stored
    // artifact there is nothing to review against, so apply() executes the
    // freshly-computed plan directly — the review gate is active only when
    // the `.sql` artifacts exist.
    if (stored === undefined) return;
    // Render the plan apply() will ACTUALLY execute (already diffed in
    // plan() as `actions`) instead of re-reading snapshots and
    // re-diffing — same inPlaceAlter, so the same hash.
    const storedHash = storedPlanHash(stored);
    const rendered = renderPlan(version, dialect, actions);
    if (storedHash !== rendered.hash) {
      throw new NormMigrationError(
        `Plan artifact ${planFilename(version, dialect)} does not match ` +
          `the plan this apply would execute (stored ${storedHash}, ` +
          `computed ${rendered.hash}) — the snapshot or artifact changed ` +
          `after review. Re-run renderPlans(), get the diff re-reviewed, ` +
          `then apply.`,
        {
          norm: this.__runtime.name,
          dir: this.__source.location,
          version,
          code: 'PLAN_HASH_MISMATCH',
        },
      );
    }
  }

  /** Refuse an applied head that drifted, and a pending snapshot whose
   * content was edited without its `hash` field: it would be applied as
   * it is and reported only on the next run. */
  private async __refuseDrift(): Promise<void> {
    const head = await this.__dbHeadVersion();
    const drift = await this.__appliedDrift(head);
    if (drift !== undefined) {
      throw this.__driftError(head, `Applied snapshot ${head} ${drift}`);
    }
    for (const version of await this.__fsVersions()) {
      if (version <= head) continue;
      const edited = ownHashDrift(await this.__readSnapshot(version));
      if (edited !== undefined) {
        throw this.__driftError(
          version,
          `Pending snapshot ${version} ${edited}`,
        );
      }
    }
  }

  /** A `DRIFT` error about version `version`. */
  private __driftError(version: number, message: string): NormMigrationError {
    return new NormMigrationError(message, {
      norm: this.__runtime.name,
      dir: this.__source.location,
      version,
      code: 'DRIFT',
    });
  }

  /** Forget the snapshots and versions an earlier call read: a file
   * edited or added since is read again, and hashed again. */
  private __fresh(): void {
    this.__snapshotCache.clear();
    this.__versionsCache = undefined;
  }

  /** The source's snapshot versions (sorted), scanned once per call. */
  private async __fsVersions(): Promise<number[]> {
    return this.__versionsCache ??= await this.__source.versions();
  }

  /** The source as writable, for the authoring calls. */
  private __writable(call: string): WritableMigrationSource {
    const source = this.__source as Partial<WritableMigrationSource>;
    if (typeof source.writeSnapshot === 'function') {
      return source as WritableMigrationSource;
    }
    throw new NormMigrationError(
      `${call}() needs a writable migration source; ` +
        `'${this.__source.location}' is read-only.`,
      {
        norm: this.__runtime.name,
        dir: this.__source.location,
        code: 'READ_ONLY_SOURCE',
      },
    );
  }

  private async __readSnapshot(version: number): Promise<MigrationSnapshot> {
    const cached = this.__snapshotCache.get(version);
    if (cached !== undefined) return cached;
    try {
      const snap = await this.__source.snapshot(version);
      this.__snapshotCache.set(version, snap);
      return snap;
    } catch (cause) {
      throw new NormMigrationError(
        `Cannot read snapshot ${version} from ${this.__source.location}.`,
        {
          norm: this.__runtime.name,
          dir: this.__source.location,
          version,
          code: 'MISSING_SNAPSHOT',
        },
        cause instanceof Error ? cause : new Error(String(cause)),
      );
    }
  }

  private async __ensureHistory(): Promise<void> {
    if (this.__historyEnsured) return;
    await this.__runtime.executor.ddl(historyCreateQuery());
    this.__historyEnsured = true;
  }

  /** The recorded hash for an applied version — the ONLY field
   * status()'s drift check reads. */
  private async __historyRow(
    version: number,
  ): Promise<{ version: number; hash: string } | undefined> {
    await this.__ensureHistory();
    const res = await this.__runtime.executor.execute<Row>(
      {
        type: 'SELECT',
        table: HISTORY_TABLE_NAME,
        columns: ['version', 'hash'],
        projection: { '@version': true, '@hash': true },
        where: { '@version': version },
      },
    );
    const r = (res.data as Row[])[0];
    if (r === undefined) return undefined;
    return { version, hash: String(r.hash) };
  }

  private async __insertHistory(row: HistoryRow, txId?: string): Promise<void> {
    await this.__ensureHistory();
    await this.__runtime.executor.execute(
      {
        type: 'INSERT',
        table: HISTORY_TABLE_NAME,
        columns: ['version', 'hash', 'appliedAt', 'appliedBy', 'durationMs'],
        data: {
          version: row.version,
          hash: row.hash,
          appliedAt: row.appliedAt,
          appliedBy: row.appliedBy,
          durationMs: row.durationMs,
        },
      },
      txId,
    );
  }

  private async __deleteHistory(version: number, txId?: string): Promise<void> {
    await this.__runtime.executor.execute(
      {
        type: 'DELETE',
        table: HISTORY_TABLE_NAME,
        columns: ['version'],
        where: { '@version': version },
      },
      txId,
    );
  }

  // ─── Resume checkpoints (non-transactional DDL only) ───────────────

  /** Create `_norm_migration_progress` on first use. Only the
   * non-transactional path ever calls this, so Postgres/SQLite
   * databases never grow the table. */
  private async __ensureProgress(): Promise<void> {
    if (this.__progressEnsured) return;
    await this.__runtime.executor.ddl(progressCreateQuery());
    this.__progressEnsured = true;
  }

  /**
   * How many leading {@linkcode checkpointUnits} of `version` already
   * landed. A checkpoint written before checkpoints counted statements
   * carries the hash of `actions` and a count of whole actions; it is
   * read as the units of those actions, so the resume starts at the
   * first statement of the action that was interrupted.
   *
   * @throws {NormMigrationError} `PLAN_CHANGED` when a checkpoint exists
   *   for a DIFFERENT plan — resuming would skip the wrong statements.
   */
  private async __readProgress(
    version: number,
    planHash: string,
    actions: ReadonlyArray<MigrationAction>,
  ): Promise<number> {
    await this.__ensureProgress();
    const res = await this.__runtime.executor.execute<Row>(
      {
        type: 'SELECT',
        table: PROGRESS_TABLE_NAME,
        columns: ['version', 'planHash', 'completed'],
        projection: { '@version': true, '@planHash': true, '@completed': true },
        where: { '@version': version },
      },
    );
    const row = (res.data as Row[])[0];
    if (row === undefined) return 0;
    const stored = String(row.planHash);
    if (stored !== planHash && stored === actionsHash(actions)) {
      return checkpointUnits(actions.slice(0, coerceCount(row.completed)))
        .length;
    }
    if (stored !== planHash) {
      throw new NormMigrationError(
        `Version ${version} has a partial-apply checkpoint from a ` +
          `DIFFERENT plan (recorded ${stored}, computed ${planHash}) — ` +
          `the snapshots changed since it failed. Reconcile the schema ` +
          `by hand, then call clearProgress(${version}).`,
        {
          norm: this.__runtime.name,
          dir: this.__source.location,
          version,
          code: 'PLAN_CHANGED',
        },
      );
    }
    return coerceCount(row.completed);
  }

  /** Record that `completed` units of `version` have landed. */
  private async __writeProgress(
    version: number,
    planHash: string,
    completed: number,
    exists: boolean,
  ): Promise<void> {
    await this.__ensureProgress();
    const updatedAt = new Date().toISOString();
    if (exists) {
      await this.__runtime.executor.execute({
        type: 'UPDATE',
        table: PROGRESS_TABLE_NAME,
        columns: ['version', 'planHash', 'completed', 'updatedAt'],
        data: { planHash, completed, updatedAt },
        where: { '@version': version },
      });
      return;
    }
    await this.__runtime.executor.execute({
      type: 'INSERT',
      table: PROGRESS_TABLE_NAME,
      columns: ['version', 'planHash', 'completed', 'updatedAt'],
      data: { version, planHash, completed, updatedAt },
    });
  }

  /** Drop the checkpoint — the version is fully applied (or reverted). */
  private async __clearProgress(version: number): Promise<void> {
    if (!this.__progressEnsured) return;
    await this.__runtime.executor.execute({
      type: 'DELETE',
      table: PROGRESS_TABLE_NAME,
      columns: ['version'],
      where: { '@version': version },
    });
  }
}

/** Why a snapshot's content fails its own `hash` field, as the tail of
 * the DRIFT message; `undefined` when it holds. */
function ownHashDrift(snap: MigrationSnapshot): string | undefined {
  const computed = snapshotHash(snap.entities);
  if (computed === snap.hash) return undefined;
  return `no longer matches its own hash (file says ${snap.hash}, ` +
    `content hashes to ${computed}) — was the file edited? A snapshot ` +
    `from norm 1.15 or earlier whose view query holds a Date needs ` +
    `the one-time repair in NORM-Upgrading.md.`;
}

/** Stable fingerprint of a version's action list. Two runs that produce
 * the same actions produce the same hash, which is what makes resuming
 * from a checkpoint safe. */
function actionsHash(actions: ReadonlyArray<MigrationAction>): string {
  return fnv1a64(JSON.stringify(actions));
}

/** Types whose canonical form is a full ISO timestamp string. */
const DATE_ISH = new Set([
  'DATE',
  'DATETIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
]);
const JSON_ISH = new Set(['JSON', 'JSONB']);

/** Driver values are already storage-shaped; normalize them into the
 * SAME canonical string form the write path produces
 * (canonicalizePlain) — recomputed digest siblings must byte-match
 * digests written by the repo. Dates arrive as ISO-ish strings from
 * SQL drivers (→ re-normalized through toISOString), JSON as text
 * (→ key-sorted via canonicalizePlain), booleans as 0/1 on SQLite. */
function coerceCanonical(v: unknown, logicalType: string): string {
  if (logicalType === 'BOOLEAN') {
    return v === true || v === 1 || v === '1' || v === 'true'
      ? 'true'
      : 'false';
  }
  if (logicalType === 'TIME') return String(readTimeOfDay(v));
  if (
    DATE_ISH.has(logicalType) && (v instanceof Date || typeof v === 'string')
  ) {
    const d = new Date(v);
    // Unparseable → keep the raw string (loud digest mismatch beats
    // silently digesting 'Invalid Date').
    if (Number.isNaN(d.getTime())) return String(v);
    return (logicalType === 'DATE' ? utcDay(d) : d).toISOString();
  }
  if (v instanceof Date) return v.toISOString();
  if (JSON_ISH.has(logicalType)) {
    if (typeof v === 'string') {
      try {
        return canonicalizePlain(JSON.parse(v), logicalType);
      } catch {
        return v;
      }
    }
    if (typeof v === 'object' && v !== null) {
      return canonicalizePlain(v, logicalType);
    }
  }
  if (typeof v === 'bigint' || typeof v === 'number') return String(v);
  if (typeof v === 'string') return v;
  return canonicalizePlain(v, logicalType);
}

/** Audit fallback: OS user from the environment, if visible. */
function envUser(): string | null {
  try {
    // deno-lint-ignore no-explicit-any
    const env = (globalThis as any).Deno?.env?.toObject?.() ??
      // deno-lint-ignore no-explicit-any
      (globalThis as any).process?.env ?? {};
    return env.USER ?? env.USERNAME ?? null;
  } catch {
    return null;
  }
}
