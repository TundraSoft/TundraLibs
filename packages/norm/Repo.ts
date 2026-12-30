/**
 * @module
 *
 * `ReadRepo` / `Repo` / `QueryAccessor` — ALL of norm's runtime
 * behavior, in one file, linear: every public method reads
 * top-to-bottom with the built-in features as visible inline steps.
 *
 * ```
 * find():    filterable guard → plan → SELECT IR → execute
 *            → parse join JSON → decrypt → unwrap relations
 *            → afterRead column transforms → afterRead row hook
 * insert():  beforeInsert row hook → declared JS defaults
 *            → beforeWrite column transforms
 *            → GENERATED-GUARDIAN validation (rejects out-of-scope
 *            columns) → post-validation defaults (DB expressions +
 *            scope-excluded system columns) → encrypt + hash
 *            → INSERT IR → execute → decrypt RETURNING → hidden strip
 *            → afterRead transforms → afterRead row hook
 * ```
 *
 * Extension points are the TYPED per-entity hooks declared on the
 * definition (`hooks.beforeInsert` receives the insert-payload shape;
 * `hooks.afterRead` the default-read row shape). Battle-tested
 * algorithm bodies (join planning, row crypto, IR literals) are
 * carried from the v3/v4 reference implementation.
 *
 * @since 1.0.0
 */

import { assertSelect } from '@tundralibs/oql/asserts';
import type { Query, QueryFilter } from '@tundralibs/oql/types';
import type {
  ColumnSpec,
  DefaultRowOf,
  EmittedForeignKey,
  ExpressionDefault,
  InsertOf,
  PrimaryKeyOf,
  ProjectedRowOf,
  ProjectionInput,
  QueryDefinition,
  ReadRowOf,
  RowOf,
  RuntimeProjection,
  ScopedInsertOf,
  TableDefinition,
  UpdateInputOf,
  UpdateOf,
  ValidOwnProjection,
  ValidProjection,
} from './definition/mod.ts';
import type { _MaskedKeysOf } from './definition/projected.ts';
import type { FilterOf, OwnFilterOf } from './definition/filter.ts';
import type { CacheSlot } from './cache.ts';
import {
  type CompiledEntity,
  decryptCell,
  digestOf,
  nullableFkColumns,
  type Runtime,
} from './compile.ts';
import { coerceCount, makeResult, type NormResult, ulid } from './result.ts';
import type { NormScope } from './scope.ts';
import {
  bindTx,
  type Executor,
  type ExecutorQuery,
  type NormDMLQuery,
} from './executor.ts';
import {
  DATE_TYPES,
  isExpressionValue,
  parseDefault,
  validateRows,
} from './guardians.ts';
import {
  asUtc,
  isDateText,
  readTimeOfDay,
  rollsOver,
  toTimeOfDay,
  utcDay,
} from './calendar.ts';
import type { ObjectGuardian } from '@tundralibs/guardian';
import {
  canonicalizePlain,
  type HashAlgorithm,
  isStampedWith,
  SIBLING_HASH_ALGORITHM,
} from './crypto.ts';
import {
  NormCryptoError,
  type NormErrorCode,
  NormHookError,
  NormQueryError,
  NormUnsupportedError,
  NormValidationError,
  type ValidationIssue,
} from './errors/mod.ts';

/** Erased row shape used internally. Typed generics apply at the
 * public method boundaries only. */
type Row = Record<string, unknown>;

/**
 * Strictly-monotonic wall-clock for temporal cutovers. `Date.now()` has
 * millisecond resolution, so several supersedes of the same key inside one
 * millisecond would otherwise share an `EffectiveFrom` — producing
 * zero-length periods and a non-deterministic version order. Flooring each
 * cutover at `previous + 1ms` guarantees strictly-increasing, orderable
 * periods within a process. (Cross-process same-millisecond contention is
 * caught by the `UNIQUE(key…, EffectiveTo)` constraint — the loser errors
 * and the caller retries at a later instant.)
 */
let __temporalClockMs = 0;
function nextTemporalCutover(): string {
  __temporalClockMs = Math.max(Date.now(), __temporalClockMs + 1);
  return new Date(__temporalClockMs).toISOString();
}

/** Clock-skew tolerance for a caller-supplied `EffectiveFrom`: a value up
 * to this far in the "past" is accepted as "now" (covers app↔DB skew and
 * the moment between building a payload and executing it). */
const TEMPORAL_SKEW_MS = 1000;

/** SQLite's own `datetime()` text: UTC with no zone marker. Rows written
 * by a `NOW` default before oql rendered ISO 8601 hold this form, and
 * `new Date()` would read it as local time. */
const SQLITE_ZONELESS_DATETIME =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

/** Whether a value is a string that oql would read as a column: one
 * that spells `@column`. */
function spellsColumn(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('@');
}

/** A key or scope value as an operator's operand. Such a value is data:
 * a string that spells `@column` must not read that column, so it goes
 * in oql's `LITERAL`. oql takes no `LITERAL` in a `$in` list. */
function dataOperand(value: unknown): unknown {
  return spellsColumn(value)
    ? { $$_expression: 'LITERAL', args: value }
    : value;
}

/** A key or scope value as a filter condition, read as data as
 * {@link dataOperand} reads it. */
function asData(value: unknown): unknown {
  return spellsColumn(value) ? { $eq: dataOperand(value) } : value;
}

/** A filter value already in its stored form, such as the digest a row
 * about to be written holds for a `Column.hash()` column. The filter
 * compares it as it is, where a plain value would be digested first. */
class Stored {
  constructor(
    public readonly value: unknown,
    /** The plain digest of the same value, which a version written before
     * the pepper holds. Set only in the `legacyHashes` window. */
    public readonly legacy?: unknown,
  ) {}
}

/** Per row out of `__encryptRow`: the plain digest of each keyed digest
 * column, kept only in the `legacyHashes` window. */
const LEGACY_DIGESTS = new WeakMap<Row, Row>();

/** Clauses `_prepareWhere` ANDs beside one column's condition, each still
 * a condition on that column: a list of JSON values, or a keyed digest
 * in its `legacyHashes` window. Lifted into an EXISTS, such a clause
 * stays in its relation's subquery, so one related row meets it and the
 * column's other conditions together. */
const COLUMN_CLAUSES = new WeakSet<object>();

/** Expressions whose result is a number. */
const NUMERIC_EXPRESSIONS: ReadonlySet<string> = new Set([
  'ADD',
  'SUBTRACT',
  'MULTIPLY',
  'DIVIDE',
  'MODULO',
  'ABS',
  'CEIL',
  'FLOOR',
  'ROUND',
  'POWER',
  'SQRT',
  'LENGTH',
  'DATE_DIFF',
]);

/** Column types that store text. */
const TEXT_TYPES: ReadonlySet<string> = new Set([
  'CHAR',
  'VARCHAR',
  'TEXT',
  'CLOB',
]);

/** The table, and schema when set, an entity's statements name. */
function irBaseOf(e: CompiledEntity): { table: string; schema?: string } {
  const def = e.def as { name: string; dbSchema?: string };
  return {
    table: def.name,
    ...(def.dbSchema !== undefined ? { schema: def.dbSchema } : {}),
  };
}

/** Primary-key columns of a TABLE entity. */
function pkColsOf(e: CompiledEntity): readonly string[] {
  return (e.def as { primaryKeys: readonly string[] }).primaryKeys;
}

/** An ordering by primary key, the same on every read of the entity. */
function pkOrderOf(e: CompiledEntity): Record<string, 'ASC'> {
  return Object.fromEntries(pkColsOf(e).map((col) => [`@${col}`, 'ASC']));
}

/** An UPDATE that takes SQLite's write lock, which covers the whole
 * database, and changes no row: none has a key both NULL and not NULL. */
function lockDatabaseQuery(e: CompiledEntity): Query<'UPDATE'> {
  const col = pkColsOf(e)[0]!;
  return {
    type: 'UPDATE',
    ...irBaseOf(e),
    columns: e.columnNames,
    data: { [col]: null },
    where: {
      $and: [{ [`@${col}`]: { $null: true } }, {
        [`@${col}`]: { $null: false },
      }],
    },
  } as Query<'UPDATE'>;
}

/** The options {@link Repo.findAndLock} takes. */
const LOCK_OPTIONS: readonly string[] = [
  'project',
  'orderBy',
  'limit',
  'decrypt',
];

/** Bytes as lowercase hex. */
function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** One string per primary-key value of `row`, to index rows by key. A
 * `Date` counts to the millisecond, which `String()` drops, and bytes
 * and objects by their content. */
function pkIdOf(e: CompiledEntity, row: Row): string {
  return pkColsOf(e).map((col) => {
    const v = row[col];
    if (v instanceof Date) return String(v.getTime());
    if (v instanceof Uint8Array) return hexOf(v);
    return v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v);
  }).join('\u0000');
}

/** Whether two stored cell values are the same value. */
function sameCell(a: unknown, b: unknown): boolean {
  if (a === b || (a == null && b == null)) return true;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

/** Whether a prepared filter names any of `cols`, as a key or as a
 * column reference in a value. A longer column name that starts with
 * one of them also counts: a spare `true` only costs a slower path. */
function filterNames(filter: unknown, cols: readonly string[]): boolean {
  const hit = (text: string) => cols.some((c) => text.includes(`@${c}`));
  if (typeof filter === 'string') return hit(filter);
  if (typeof filter !== 'object' || filter === null) return false;
  if (Array.isArray(filter)) return filter.some((f) => filterNames(f, cols));
  return Object.entries(filter).some(([k, v]) =>
    hit(k) || filterNames(v, cols)
  );
}

/** Rows of an audited table read before a write, to compare after it. */
type AuditSnapshot = { e: CompiledEntity; rows: Row[] };

/** How many keys one dependent-row read carries. */
const AUDIT_KEY_CHUNK = 200;

/** How many rows one read of a do-nothing upsert's conflicts matches,
 * with a `CASE` column for each. */
const CONFLICT_ROW_CHUNK = 200;

/** Clock expressions that hold an instant. */
const CLOCKS: ReadonlySet<string> = new Set([
  'NOW',
  'CURRENT_TIMESTAMP',
  'CURRENT_TIMESTAMPTZ',
]);

/** Expressions oql's `DATE_TRUNC` takes as its `date`. */
const DAY_SOURCES: ReadonlySet<string> = new Set([...CLOCKS, 'DATE_ADD']);

/** Milliseconds in each `DATE_ADD` unit of a fixed length. */
const UNIT_MS: ReadonlyMap<unknown, number> = new Map([
  ['DAYS', 86_400_000],
  ['HOURS', 3_600_000],
  ['MINUTES', 60_000],
  ['SECONDS', 1000],
]);

/** A `DATE_ADD` of a whole amount to a `Date` or to a clock read as
 * `now`, computed in UTC as Postgres, MariaDB and MongoDB compute it: a day the
 * target month lacks is that month's last day, so 31 January plus one
 * month is 28 February. `undefined` for any other `DATE_ADD`. */
function addedDate(args: unknown, now: Date): Date | undefined {
  const { amount, unit, ...rest } = (args ?? {}) as Record<string, unknown>;
  const date = CLOCKS.has((rest.date as ExpressionDefault)?.$$_expression)
    ? now
    : rest.date;
  if (!(date instanceof Date) || !Number.isInteger(amount)) return undefined;
  const by = amount as number;
  const out = new Date(date);
  const ms = UNIT_MS.get(unit);
  if (ms !== undefined) {
    out.setTime(date.getTime() + by * ms);
  } else if (unit === 'MONTHS' || unit === 'YEARS') {
    const months = date.getUTCMonth() + (unit === 'YEARS' ? by * 12 : by);
    out.setUTCFullYear(date.getUTCFullYear(), months, 1);
    const month = out.getUTCMonth();
    out.setUTCDate(date.getUTCDate());
    if (out.getUTCMonth() !== month) out.setUTCDate(0);
  } else {
    return undefined;
  }
  return Number.isNaN(out.getTime()) ? undefined : out;
}

/** The UTC day of a clock or `DATE_ADD` expression, reduced by the engine
 * that computes it. `CURRENT_DATE` is written as the day of `NOW`, the
 * same day in the form a stored day has. Any other expression is returned
 * as given.
 *
 * A Mongo insert document (`insertDocument`) cannot evaluate `DATE_TRUNC`
 * or `DATE_ADD`. oql computes `CURRENT_DATE` as the UTC day when it builds
 * the document, so a clock is written as that, and a `DATE_ADD` is
 * computed here, its clock read as `now`. */
function dayOf(
  expr: ExpressionDefault,
  insertDocument: boolean,
  now: Date,
): ExpressionDefault | Date {
  if (insertDocument) {
    if (CLOCKS.has(expr.$$_expression)) {
      return { $$_expression: 'CURRENT_DATE' };
    }
    const added = expr.$$_expression === 'DATE_ADD'
      ? addedDate(expr.args, now)
      : undefined;
    return added === undefined ? expr : utcDay(added);
  }
  const date = expr.$$_expression === 'CURRENT_DATE'
    ? { $$_expression: 'NOW' }
    : expr;
  if (!DAY_SOURCES.has(date.$$_expression)) return expr;
  return { $$_expression: 'DATE_TRUNC', args: { date, unit: 'DAYS' } };
}

/** A BIGINT value a driver returned as something else, as `bigint`: a
 * safe `number` (SQLite, Mongo, JSON), a digit string (a `TO_STRING`
 * relation value), or a BSON `Long` (Mongo past 2^53). */
function toBigint(v: unknown): unknown {
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  if (typeof (v as { toBigInt?: unknown } | null)?.toBigInt === 'function') {
    return (v as { toBigInt(): bigint }).toBigInt();
  }
  return v;
}

/** A DECIMAL / NUMERIC value Postgres returned as its exact decimal
 * text, as a `number`. Digits past what a double holds are rounded:
 * 15 significant digits always read back as stored. */
function toNumber(v: unknown): unknown {
  return typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v;
}

/** The column types whose values are fixed-point numbers. */
const DECIMAL_TYPES = new Set(['DECIMAL', 'NUMERIC']);

/** A binary column's value as a plain `Uint8Array`: MongoDB returns a
 * BSON `Binary` and the MariaDB connector a Node `Buffer`, whose
 * `toString()` and JSON differ from a `Uint8Array`'s. */
function toBytes(v: unknown): unknown {
  if ((v as { _bsontype?: unknown } | null)?._bsontype === 'Binary') {
    return new Uint8Array((v as { value(): Uint8Array }).value());
  }
  return v instanceof Uint8Array &&
      Object.getPrototypeOf(v) !== Uint8Array.prototype
    ? new Uint8Array(v)
    : v;
}

/** The column types whose values are bytes. */
const BINARY_TYPES = new Set(['BLOB', 'BINARY', 'VARBINARY']);

/** Bytes as relation JSON holds them on the SQL engines: hex digits,
 * after `\x` on Postgres and SQLite. */
const JSON_HEX_BYTES = /^(?:\\x)?(?:[0-9a-f]{2})*$/i;

/** A binary column's value inside relation JSON, as a `Uint8Array`: its
 * hex digits on the SQL engines, a BSON `Binary` on MongoDB. Anything
 * else as it came. */
function jsonBytes(v: unknown): unknown {
  if (typeof v !== 'string' || !JSON_HEX_BYTES.test(v)) return toBytes(v);
  const hex = v.startsWith('\\x') ? v.slice(2) : v;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** A BOOLEAN value a driver returned as its storage integer — SQLite
 * (INTEGER 0/1) and MariaDB (TINYINT(1)), top-level and in relation
 * JSON — as `boolean`. */
function toBoolean(v: unknown): unknown {
  if (v === 0 || v === 0n) return false;
  if (v === 1 || v === 1n) return true;
  return v;
}

/** A BIT value MariaDB returned as a `boolean`, which its connector reads
 * `BIT(1)` as, as the `number` the column declares. */
function bitNumber(v: unknown): unknown {
  return typeof v === 'boolean' ? Number(v) : v;
}

/** A date inside relation JSON — always a string there. A zone-less
 * one is read as UTC: every engine renders it in UTC (the MariaDB
 * driver runs its session in UTC). */
function jsonDate(v: unknown): unknown {
  return typeof v === 'string' ? new Date(asUtc(v) as string) : v;
}

/** Filter operators that compare the column with one value. */
const VALUE_OPERATORS = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte']);

/** Filter operators that compare the column with a list of values. */
const LIST_OPERATORS = new Set(['$in', '$nin', '$between']);

/** Filter operators that match the column against a pattern or text. */
const PATTERN_OPERATORS = new Set([
  '$like',
  '$nlike',
  '$ilike',
  '$nilike',
  '$startsWith',
  '$endsWith',
  '$contains',
]);

/** The temporal column a filter value is compared with. */
type TemporalRef = { entityKey: string; col: string; plainType: string };

/**
 * One filter value for a temporal column, in the form a write stores:
 * the canonical time of day for `TIME`, a `Date` for the date types, its
 * UTC day for `DATE`. Anything else a write would not read as one
 * (`null`, a column reference, an expression) comes back as it came.
 *
 * @throws {@link NormQueryError} `INVALID_DATE` when a string on a date
 *   column is not ISO 8601 or names a day or time no calendar has, which
 *   a write refuses too.
 */
function temporalValue(ref: TemporalRef, v: unknown): unknown {
  if (ref.plainType === 'TIME') return toTimeOfDay(v) ?? v;
  let d = v;
  if (typeof v === 'string' && !v.startsWith('@')) {
    d = new Date(asUtc(v));
    const why = !isDateText(v)
      ? 'it is not an ISO 8601 date or date-time'
      : rollsOver(v) || Number.isNaN((d as Date).getTime())
      ? 'no calendar has that day or time'
      : undefined;
    if (why !== undefined) {
      throw new NormQueryError(
        `Column '${ref.col}' on entity '${ref.entityKey}' cannot be ` +
          `filtered by '${v}': ${why}.`,
        { entity: ref.entityKey, subject: ref.col, code: 'INVALID_DATE' },
      );
    }
  }
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return v;
  return ref.plainType === 'DATE' ? utcDay(d) : d;
}

/** {@linkcode temporalValue} over a filter condition: a bare value, the
 * array shorthand, or the comparison operators of an operator bag.
 * `cond` is the filter walk's own copy, so a bag is rewritten in place. */
function temporalCondition(ref: TemporalRef, cond: unknown): unknown {
  if (Array.isArray(cond)) return cond.map((v) => temporalValue(ref, v));
  if (typeof cond !== 'object' || cond === null || cond instanceof Date) {
    return temporalValue(ref, cond);
  }
  const bag = cond as Row;
  for (const [op, v] of Object.entries(bag)) {
    if (VALUE_OPERATORS.has(op)) bag[op] = temporalValue(ref, v);
    else if (LIST_OPERATORS.has(op) && Array.isArray(v)) {
      bag[op] = v.map((item) => temporalValue(ref, item));
    }
  }
  return bag;
}

/** A JSON column's stored TEXT, parsed; anything else as it came. */
function jsonText(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return v; // not JSON text (written outside norm)
  }
}

/** Loose structural bound shared by the repo generics. */
type AnyDef = { readonly columns: Record<string, ColumnSpec> };
type AnyTableDef = AnyDef & { readonly primaryKeys: readonly string[] };

/** Aggregate functions exposed on the typed find() surface. */
export type AggregateFn = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';

/** One aggregate request: `{ fn: 'SUM', column: '@clicks' }`. */
export type AggregateInput = Record<
  string,
  { readonly fn: AggregateFn; readonly column: `@${string}` }
>;

/** Aggregate outputs land as the driver returns them — numbers on
 * SQLite, BIGINT/NUMERIC strings on Postgres/Maria. Coerce at the
 * call site when you know the column. */
export type AggRowOf<A extends AggregateInput> = {
  [K in keyof A]: number | string | bigint | null;
};

/**
 * What {@link ReadRepo.filterOn} and {@link ReadRepo.projectOn} return:
 * a union of single-key objects, one per key in `K`, each holding `V`.
 * A filter or projection checks each member of the union, so `V` must
 * suit every column `K` names.
 *
 * @since 1.17.0
 */
export type ColumnFragment<K extends string, V> = {
  [P in K]: { [Q in P]: V };
}[K];

/** Options for {@link ReadRepo.find} — the filter is the FIRST
 * positional argument, not an option. Joins are declared through
 * `project` (relation aliases) and derived from filter references;
 * raw OQL joins live behind `db.query()`. */
export type FindOptions = {
  orderBy?: Record<string, 'ASC' | 'DESC'>;
  project?: ProjectionInput;
  /** Grouped report queries on the typed surface: named aggregates
   * over LOCAL plain columns. The projection keys become the GROUP
   * BY (OQL auto-groups every non-aggregated projection key). Cannot
   * combine with relation projections or `total: true`. */
  aggregates?: AggregateInput;
  limit?: number;
  offset?: number;
  /** `false` = leave ciphertext in place (no secret touched). */
  decrypt?: boolean;
  /** `true` = also run a COUNT with the same filter (+ its joins) and
   * surface it as `result.total` — the answer to "how many match in
   * TOTAL" when limit/offset paginate `data`. */
  total?: boolean;
  /** `true` = bypass the read cache for THIS call entirely: do not read
   * a cached value and do not populate one (the query still runs against
   * the database). No effect when caching is not configured. */
  noCache?: boolean;
  /** Match NULL to NULL on relation keys for THIS read, overriding each
   * foreign key's own `nullSafe`: a boolean for every relation the read
   * touches, or a map of relation alias → flag (aliases left out keep
   * their foreign key's setting). Only `on` pairs nullable on both
   * sides are affected. */
  nullSafe?: boolean | Record<string, boolean>;
};

/** Options for {@link Repo.findAndLock}: what {@link FindOptions} offers,
 * less everything that reads more than the locked rows of one table.
 *
 * @since 1.19.0 */
export type FindAndLockOptions<D extends AnyDef> = {
  /** Own columns only. Left out, the rows come by primary key. */
  orderBy?: {
    readonly [
      K in `@${Exclude<keyof RowOf<D>, _MaskedKeysOf<D>> & string}`
    ]?: 'ASC' | 'DESC';
  };
  /** Own columns and masks only. */
  project?: ProjectionInput;
  /** Left out, or `0`, every matching row is locked and returned: there
   * is no default page. */
  limit?: number;
  /** `false` = leave ciphertext in place (no secret touched). */
  decrypt?: boolean;
};

/** Resolved projection plan (join planner output). */
type ProjectionPlan = {
  oqlJoins: Record<string, {
    table: string;
    schema?: string;
    columns: string[];
    type: 'LEFT';
    on: Record<string, string>;
    nullSafe?: string[];
  }>;
  oqlProjection: Record<string, true | string>;
  oqlAggregates: Record<string, unknown>;
  /** The filter to EXECUTE — the caller's rewritten `where`, with
   * refs to unprojected to-many relations lifted into `$exists`
   * subqueries (identical reference when nothing needed lifting). */
  where: Row | undefined;
  /** Aliases of unprojected to-many or NULL-safe relations whose
   * filters were lifted into `$exists` correlated subqueries. Empty for
   * a plain read. A lifted `$exists` is a cross-table dependency that never surfaces in
   * `oqlJoins`, so — like a join — it makes the read non-cacheable
   * (per-table pruning cannot invalidate it when the related table is
   * written). */
  existsAliases: readonly string[];
  /** Aliases joined for a filter or ordering, not projected, that can
   * match several rows: the read groups by the base row so each comes
   * back once, and a count counts distinct primary keys. */
  fanOut: readonly string[];
  /** Output key → `<registryKey>.<col>` provenance. */
  aliasMap: Map<string, string>;
  relations: Array<{
    outputKey: string;
    targetKey: string;
    /** Whole-relation expansion (default target shape) — the only
     * form that carries computed masks. */
    whole: boolean;
    cardinality: 'belongsTo' | 'hasOne' | 'hasMany';
    columnFqns: Record<string, string>;
    /** Keys fetched only for the read itself and dropped before the row
     * is returned. Never NULL on a matched row, which is what tells one
     * whose projected columns are all NULL from the LEFT JOIN
     * placeholder. */
    strip: readonly string[];
    /** To-one only, when several target rows can match: the keys the
     * target's primary key sits under in each candidate, to pick by. */
    pickBy?: readonly string[];
  }>;
  /** Hidden GROUP-BY anchors added by eager synthesis (all-hidden
   * entities): fetched for the aggregate, stripped from results. */
  anchorStrips: string[];
  /** Virtual masks to compute post-read: output key ← fn(sourceOut).
   * `strip` = the fetched source was NOT itself requested. */
  masks: Array<{
    outputKey: string;
    sourceOut: string;
    strip: boolean;
    /** Source is an encrypted column — skip compute on decrypt:false
     * reads (the fn must never see ciphertext). */
    sourceEncrypted: boolean;
    fn: (v: unknown) => unknown;
  }>;
};

/**
 * Pick the accessor type for an entity by its `type` discriminator —
 * what `db.repo(key)` returns. The registry `R` and the entity's own
 * key thread through so projected returns can resolve relation
 * TARGET types (and reverse relations) across the registry.
 */
export type RepoFor<
  R,
  K extends keyof R & string,
  Scope extends string = never,
> = R[K] extends { readonly type: 'TABLE' }
  ? Repo<R, K, Extract<R[K], AnyTableDef>, Scope>
  : R[K] extends { readonly type: 'VIEW' } ? ReadRepo<R, K>
  : R[K] extends { readonly type: 'QUERY' }
    ? QueryAccessor<Extract<R[K], AnyDef>>
  : R[K] extends { readonly type: 'AUDIT' } ? ReadRepo<R, K>
  : never;

// =============================================================================
// ReadRepo — the read surface (VIEW entities; base of Repo)
// =============================================================================

/**
 * Read accessor for a VIEW (and the base of {@link Repo}). Exposes
 * `find` / `findOne` / `count` with typed filters and projections;
 * writes live on {@link Repo}. Obtained from `db.repo(key)` — not
 * constructed directly.
 */
export class ReadRepo<
  R,
  Self extends keyof R & string,
  D extends AnyDef = Extract<R[Self], AnyDef>,
> {
  /** The compiled registry — shared by every repo from the same handle. */
  protected readonly _runtime: Runtime;
  /** This entity's compiled plan: columns, masks, filterability, hooks. */
  protected readonly _compiled: CompiledEntity;
  /** The engine seam queries are issued against. */
  protected readonly _executor: Executor;
  /** Transaction this repo is pinned to; undefined = autocommit. */
  protected readonly _txId: string | undefined;
  /** Effective scope, inherited from the `db.scope(...)` handle this
   * repo was reached through, and not yet narrowed — _scopeForOp
   * filters it to THIS entity's columns. undefined = unscoped. */
  protected readonly _scope: NormScope | undefined;
  /** The enclosing transaction's written-entity accumulator (TABLE
   * repos only), or undefined outside a transaction. A write records
   * its entity key here and the prune fires at commit. */
  protected readonly _txDirty: Set<string> | undefined;
  /** Subset of `_txDirty` that also needs CASCADE-dependent pruning at
   * commit (delete/truncate only — see {@link _invalidateCache}). */
  protected readonly _txCascadeDirty: Set<string> | undefined;

  /**
   * Internal — constructed by the runtime, not by user code; reach a
   * repo through `db.repo(key)`.
   * @param runtime - The compiled registry (shared).
   * @param compiled - The entity plan this repo is bound to.
   * @param executor - The engine seam it issues queries against.
   * @param txId - Set when the repo runs inside a transaction.
   * @param scope - The active `db.scope(...)` filter, if any.
   * @param txDirty - The transaction's dirty-entity set (writes only).
   * @param txCascadeDirty - The transaction's cascade-dirty subset (see
   *   {@link _txCascadeDirty}).
   */
  public constructor(
    runtime: Runtime,
    compiled: CompiledEntity,
    executor: Executor,
    txId?: string,
    scope?: NormScope,
    txDirty?: Set<string>,
    txCascadeDirty?: Set<string>,
  ) {
    this._runtime = runtime;
    this._compiled = compiled;
    this._executor = executor;
    this._txId = txId;
    this._scope = scope;
    this._txDirty = txDirty;
    this._txCascadeDirty = txCascadeDirty;
  }

  /**
   * Cache-read helper for the read methods: returns the cached value for
   * `q` (already-built query IR) or `undefined` when caching is off for
   * this entity, the read is transaction-scoped, `noCache` was passed,
   * or the query joins / aggregates (which are never cached — a
   * `cache-skip` warning is emitted so the miss is diagnosable). On a
   * miss when caching WOULD apply, returns the cache slot so the caller
   * can populate it; otherwise the key is undefined. Call it before the
   * read queries the database (see `QueryCache.slot`).
   */
  protected async _cacheLookup(
    op: string,
    q: unknown,
    opts: { noCache?: boolean; decrypt?: boolean; joined: boolean },
  ): Promise<
    { hit: true; value: unknown } | { hit: false; key?: CacheSlot }
  > {
    const cache = this._runtime.cache;
    if (
      cache === undefined || !cache.enabledFor(this._compiled.key) ||
      this._txId !== undefined || opts.noCache === true
    ) {
      return { hit: false };
    }
    if (opts.joined) {
      this._runtime.emit(
        'warning',
        this._compiled.key,
        op,
        'cache-skip',
        `${this._compiled.key}.${op.toLowerCase()}() not cached — the query ` +
          `joins another table. Model a cached multi-table read as a VIEW.`,
      );
      return { hit: false };
    }
    const key = await cache.keyFor(
      this._compiled.key,
      q,
      opts.decrypt !== false,
    );
    const value = await cache.get<unknown>(this._compiled.key, key);
    return value === undefined
      ? { hit: false, key: await cache.slot(this._compiled.key, key) }
      : { hit: true, value };
  }

  /** Store a read result under the key from a prior {@link _cacheLookup}
   * miss. No-op when `key` is undefined (caching did not apply). */
  protected async _cacheStore(
    key: CacheSlot | undefined,
    value: unknown,
  ): Promise<void> {
    if (key === undefined) return;
    await this._runtime.cache!.set(this._compiled.key, key, value);
  }

  /**
   * Prune the cache after a write to THIS entity: outside a transaction,
   * clear its namespace (and any dependent VIEW/QUERY) immediately;
   * inside one, defer to the commit-time prune by recording the key.
   * Always runs (independent of whether THIS entity is itself cacheable)
   * so a write to a table still invalidates views built over it.
   *
   * @param cascading - The database changes rows of OTHER tables with
   *   this write, through foreign-key actions, and norm never calls their
   *   write methods: `true` from `delete()`/`truncate()`, the columns set
   *   from `update()`/`upsert()`. Their caches are pruned too.
   * @param key - The written entity, when it is not this one.
   */
  protected async _invalidateCache(
    cascading: boolean | readonly string[] = false,
    key: string = this._compiled.key,
  ): Promise<void> {
    const cache = this._runtime.cache;
    if (cache === undefined) return;
    if (this._txId !== undefined && this._txDirty !== undefined) {
      this._txDirty.add(key);
      if (cascading === true) this._txCascadeDirty?.add(key);
      else if (cascading !== false) {
        for (const k of cache.dependents(key, cascading)) this._txDirty.add(k);
      }
      return;
    }
    if (cascading === false) await cache.invalidate(key);
    else {
      await cache.invalidateCascading(
        key,
        cascading === true ? undefined : cascading,
      );
    }
  }

  /**
   * Manually drop this entity's cached reads — the same invalidation a
   * write performs: this entity's namespace plus any VIEW / QUERY whose
   * stored query reads from it. No-op when the `Norm` has no `cache`
   * configured. Use {@link NormDb.clearCache} to drop every entity.
   */
  public clearCache(): Promise<void> {
    return this._runtime.cache?.invalidate(this._compiled.key) ??
      Promise.resolve();
  }

  /** The subset of the scope whose columns EXIST on this entity —
   * graceful: keys the entity lacks are silently skipped, so one
   * scope handle spans a mixed registry. Returns null when nothing
   * applies (unscoped for this entity). */
  protected _scopeForOp(): Map<string, unknown> | null {
    if (this._scope === undefined) return null;
    const cols = this._compiled.def.columns as Record<string, unknown>;
    const out = new Map<string, unknown>();
    for (const [col, value] of this._scope) {
      if (col in cols) out.set(col, value);
    }
    return out.size > 0 ? out : null;
  }

  /** `@column` → value form of the applied scope, for the envelope's
   * `scoped` field (null when nothing applied). */
  protected _scopedEnvelope(
    applied: Map<string, unknown> | null,
  ): Record<string, unknown> | undefined {
    if (applied === null) return undefined;
    const out: Record<string, unknown> = {};
    for (const [col, v] of applied) out[`@${col}`] = v;
    return out;
  }

  /** AND the applied scope into a caller's (already prepared) WHERE.
   *
   * Scope conditions run through the SAME `_prepareWhere` path as a
   * caller filter, so a scope on an `.encrypt().hash()` column rewrites
   * to digest equality on its `<col>_hash` sibling (comparing against
   * the stored digest, not the IV-randomised ciphertext) and a scope
   * on an unfilterable / encrypt-without-hash column throws instead of
   * silently matching nothing. */
  protected async _mergeScopeWhere(
    where: QueryFilter | undefined,
    applied: Map<string, unknown> | null,
  ): Promise<QueryFilter | undefined> {
    if (applied === null) return where;
    const scopeInput: Row = {};
    for (const [col, v] of applied) scopeInput[`@${col}`] = asData(v);
    const scopeWhere = await this._prepareWhere(scopeInput);
    if (where === undefined || Object.keys(where).length === 0) {
      return scopeWhere;
    }
    return { $and: [scopeWhere, where] } as unknown as QueryFilter;
  }

  /** The definition this accessor is bound to. */
  public get definition(): D {
    return this._compiled.def as unknown as D;
  }

  /**
   * A filter on a column chosen at run time, to spread into a filter or
   * list under `$or` / `$and`. A computed key such as
   * `` { [`@${col}`]: ops } `` is not type-checked, because TypeScript
   * widens it to an index signature. Here `key` must name a filterable
   * column, and the filter checks `ops` against every column `key` can
   * name, so the operators must suit all of them.
   *
   * @param key - An `@column` or `@Alias.@column` key, usually a union.
   * @param ops - What a literal filter takes for the column: a value, a
   *   list, or an operator object.
   * @example
   * ```ts
   * import { Column, Entity, type Norm, Schema } from '@tundralibs/norm';
   *
   * const Visits = Entity('visits', {
   *   id: Column.integer(),
   *   source: Column.text(),
   *   medium: Column.text(),
   * }, { pk: ['id'] });
   * declare const norm: Norm;
   * const visits = norm.use(Schema('App', { Visits })).repo('Visits');
   * const col = 'medium' as 'source' | 'medium';
   * await visits.find(visits.filterOn(`@${col}`, { $in: ['email', 'cpc'] }));
   * ```
   * @since 1.17.0
   */
  public filterOn<
    const K extends Extract<keyof FilterOf<R, Self>, `@${string}`>,
    const O extends Exclude<FilterOf<R, Self>[K], undefined>,
  >(key: K, ops: O): ColumnFragment<K, O> {
    return { [key]: ops } as ColumnFragment<K, O>;
  }

  /**
   * A projection entry for a column chosen at run time, to spread into
   * `project`. `key` must name a column of this entity. Pass `as` to
   * rename it: the rows then hold the value under that name whichever
   * column was picked.
   *
   * @param key - An `@column` key, usually a union.
   * @param as - The output name. Leave it out to keep the column's name.
   * @example
   * ```ts
   * import { Column, Entity, type Norm, Schema } from '@tundralibs/norm';
   *
   * const Visits = Entity('visits', {
   *   id: Column.integer(),
   *   source: Column.text(),
   *   medium: Column.text(),
   * }, { pk: ['id'] });
   * declare const norm: Norm;
   * const visits = norm.use(Schema('App', { Visits })).repo('Visits');
   * const col = 'medium' as 'source' | 'medium';
   * const rows = await visits.find(undefined, {
   *   project: { ...visits.projectOn(`@${col}`, 'channel'), '@id': true },
   * });
   * rows.data[0]?.channel; // string
   * ```
   * @since 1.17.0
   */
  public projectOn<
    const K extends `@${keyof RowOf<D> & string}`,
    const V extends true | string = true,
  >(key: K, as?: V): ColumnFragment<K, V> {
    return { [key]: as ?? true } as ColumnFragment<K, V>;
  }

  /** Default-read rows. Projected calls get exact literal-derived
   * types ({@linkcode ProjectedRowOf}): locals + renames, belongsTo
   * as `object | null`, reverse relations as arrays (or `| null`
   * under `reverseCardinality: 'hasOne'`). Filters may reference
   * `.encrypt().hash()` columns — equality rewrites to digest
   * equality on the sibling transparently. */
  public find(
    filter?: FilterOf<R, Self>,
  ): Promise<NormResult<DefaultRowOf<R, Self>[]>>;
  /** Grouped report: the projection becomes the GROUP BY, and each row
   * carries both the grouped columns and the aggregates. `total` is
   * unavailable here — a COUNT over groups answers a different
   * question. */
  public find<
    const P extends ProjectionInput & ValidProjection<R, Self, P>,
    const A extends AggregateInput,
  >(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'project' | 'aggregates' | 'total'> & {
      project: P;
      aggregates: A;
    },
  ): Promise<NormResult<(ProjectedRowOf<R, Self, P> & AggRowOf<A>)[]>>;
  /** Aggregates with no projection — one ungrouped row of totals. */
  public find<const A extends AggregateInput>(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'project' | 'aggregates' | 'total'> & {
      project?: never;
      aggregates: A;
    },
  ): Promise<NormResult<AggRowOf<A>[]>>;
  /** Explicit projection — the row type is derived from the literal,
   * so renames and relation expansions type exactly. */
  public find<const P extends ProjectionInput & ValidProjection<R, Self, P>>(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'project' | 'aggregates'> & { project: P },
  ): Promise<NormResult<ProjectedRowOf<R, Self, P>[]>>;
  /** A projection whose keys are only known at run time (a
   * `Record<string, true>` built from a column list). The rows are
   * typed loosely, and an unknown key throws `NormQueryError` when the
   * query is built. */
  public find<P extends ProjectionInput & RuntimeProjection<P>>(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'project' | 'aggregates'> & { project: P },
  ): Promise<NormResult<Record<string, unknown>[]>>;
  /** Default shape with paging / `total` / `decrypt` options. */
  public find(
    filter?: FilterOf<R, Self>,
    options?: FindOptions & { project?: never; aggregates?: never },
  ): Promise<NormResult<DefaultRowOf<R, Self>[]>>;
  /**
   * @throws {@link NormQueryError} When the filter, ordering, or projection
   *   misuses a hashed/encrypted column, names an unknown relation alias
   *   (`@Alias.@col`) or projection target, passes an empty list of
   *   values (`INVALID_FILTER`) or a `limit` / `offset` that is not a
   *   whole number, zero or more (`INVALID_PAGING`), or a scoped handle's
   *   guard is violated (`SCOPE_VIOLATION`).
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when the
   *   filter or ordering names a local column the entity does not have —
   *   rejected before any SQL is sent, but not as a norm error.
   */
  public async find(
    filter?: FilterOf<R, Self>,
    options: FindOptions = {},
  ): Promise<NormResult<Row[]>> {
    return await this._read(filter, options);
  }

  /**
   * The read behind {@link find} and {@link Repo.findAndLock}.
   *
   * @param lock - Lock the rows it returns, for a caller that has checked
   *   the read is of this table alone and inside a transaction, which
   *   also keeps it out of the cache. Such a read adds no eager relation
   *   and no default page, and comes by primary key unless told otherwise.
   */
  protected async _read(
    filter: FilterOf<R, Self> | undefined,
    options: FindOptions,
    lock = false,
  ): Promise<NormResult<Row[]>> {
    const id = ulid();
    const c = this._compiled;
    const decrypt = options.decrypt !== false;
    assertPaging(
      `${c.key}.${lock ? 'findAndLock' : 'find'}()`,
      c.key,
      options.limit,
      options.offset,
    );

    // 1. WHERE: guard + transparent hashed rewrite. An EMPTY filter
    //    ({}) means "all rows" — the translator rejects where:{}, so
    //    normalize it away. orderBy: guard only — ordering by digest
    //    is meaningless, so hashed columns stay rejected there.
    let where = filter !== undefined &&
        Object.keys(filter as Row).length > 0
      ? await this._prepareWhere(filter as Row)
      : undefined;
    // Scope: AND the applicable equality partition into the WHERE.
    const scopeApplied = this._scopeForOp();
    where = await this._mergeScopeWhere(where, scopeApplied);
    if (options.orderBy !== undefined) {
      const aggAliases = options.aggregates !== undefined
        ? new Set(Object.keys(options.aggregates).map((a) => `@${a}`))
        : undefined;
      const orderable = aggAliases === undefined
        ? options.orderBy
        : Object.fromEntries(
          Object.entries(options.orderBy).filter(([k]) => !aggAliases.has(k)),
        );
      this._assertFilterable(orderable as Row);
    }

    // 2. Resolve projection + smart joins. Filter-only joins are
    //    planned but NEVER projected — a relation appears in result
    //    rows only when `project` names it. Projection-LESS reads on
    //    entities with EAGER relations synthesize the equivalent
    //    projection (locals + masks + eager aliases) and ride the
    //    same machinery — depth-1 by construction, since whole-
    //    relation targets expand to their LOCAL default shape.
    let effProject = options.project as ProjectionInput | undefined;
    if (effProject === undefined && options.aggregates !== undefined) {
      // Aggregate-only query: no implicit default/eager projection —
      // projection keys are the GROUP BY, so only explicit ones count.
      effProject = {};
    }
    if (effProject === undefined && !lock) {
      const eagerKeys = this._runtime.eager.get(c.key);
      if (eagerKeys !== undefined && eagerKeys.length > 0) {
        const synth: Record<string, true> = {};
        for (const col of c.projectedColumns) synth[`@${col}`] = true;
        for (const m of c.maskedProjected) synth[`@${m}`] = true;
        for (const e of eagerKeys) synth[`@${e}`] = true;
        if (
          c.projectedColumns.length === 0 && c.maskedProjected.length === 0
        ) {
          // All locals hidden (pure-junction pattern): the JSON
          // aggregates still need a GROUP-BY anchor — fetch the pk
          // columns and strip them from the results.
          const pk =
            (c.def as { primaryKeys?: readonly string[] }).primaryKeys ?? [];
          for (const col of pk) synth[`@${col}`] = true;
        }
        effProject = synth;
      }
    }
    const plan = this._resolveProjection(
      effProject,
      where as Row | undefined,
      options.orderBy as Row | undefined,
      options.nullSafe,
    );
    if (options.aggregates !== undefined) {
      this._mergeAggregates(plan, options.aggregates, options);
    } else {
      this.__groupByBaseRow(plan);
    }
    if (
      effProject !== undefined && options.project === undefined &&
      c.projectedColumns.length === 0 && c.maskedProjected.length === 0
    ) {
      // The pk anchors were synthesis-internal — strip them post-read.
      const pk = (c.def as { primaryKeys?: readonly string[] }).primaryKeys ??
        [];
      plan.anchorStrips.push(...pk);
    }

    // 2b. total:true pre-validates its COUNT plan BEFORE anything
    //     executes: the count re-plans the filter WITHOUT projection —
    //     a filter on a PROJECTED to-many relation joins for the
    //     SELECT but lifts to `$exists` for the COUNT (no fan-out,
    //     no DISTINCT needed).
    let countPlan: ProjectionPlan | undefined;
    if (options.total === true && where !== undefined) {
      try {
        countPlan = this._resolveProjection(
          undefined,
          where as Row,
          undefined,
          options.nullSafe,
        );
      } catch (cause) {
        throw new NormQueryError(
          `total: true cannot COUNT this filter — drop total or ` +
            `filter another way.`,
          { entity: c.key, code: 'INVALID_PROJECTION' },
          cause instanceof Error ? cause : new Error(String(cause)),
        );
      }
    }

    // 3. Build the SELECT IR. Limit-less reads page at the entity's
    //    defaultPageSize (10 unless declared); 0 — declared OR passed
    //    — means UNBOUNDED, and every such read emits a warning event.
    const effLimit = options.limit ??
      (lock
        ? 0
        : (c.def as { defaultPageSize?: number }).defaultPageSize ?? 10);
    if (effLimit === 0 && !lock) {
      this._runtime.emit(
        'warning',
        c.key,
        'SELECT',
        'unbounded-read',
        `${c.key}.find() running UNBOUNDED (defaultPageSize/limit 0) — ` +
          `fetches every row.`,
      );
    }
    const orderBy = options.orderBy ?? (lock ? pkOrderOf(c) : undefined);
    const wholeDatabase = this._executor.capabilities.dialect === 'sqlite';
    const q = {
      type: 'SELECT',
      ...this._irBase(),
      columns: c.columnNames,
      projection: plan.oqlProjection,
      ...(Object.keys(plan.oqlJoins).length > 0
        ? { joins: plan.oqlJoins }
        : {}),
      ...(Object.keys(plan.oqlAggregates).length > 0
        ? { aggregates: plan.oqlAggregates }
        : {}),
      ...(plan.where ? { where: plan.where } : {}),
      ...(orderBy ? { orderBy } : {}),
      ...(effLimit !== 0 ? { limit: effLimit } : {}),
      ...(typeof options.offset === 'number' ? { offset: options.offset } : {}),
      ...(lock && !wholeDatabase ? { forUpdate: true } : {}),
    } as NormDMLQuery;

    // 3b. Read cache: JOINED reads are never cached (a joined entry
    //     would depend on more than one table, breaking per-table
    //     pruning) — model those as a VIEW. A single-table aggregate is
    //     fine: it still depends on exactly one table. A joined aggregate
    //     is caught by the join check. A filter on an unprojected to-many
    //     relation lifts to an `$exists` subquery (never a join), so it
    //     too depends on the related table — exclude it the same way.
    //     (`total: true` rides the key so a paginated read and its total
    //     stay distinct.)
    const joined = Object.keys(plan.oqlJoins).length > 0 ||
      plan.existsAliases.length > 0;
    const lookup = await this._cacheLookup(
      'SELECT',
      { q, total: options.total === true },
      { noCache: options.noCache, decrypt: options.decrypt, joined },
    );
    if (lookup.hit) {
      const cached = lookup.value as {
        data: Row[];
        count: number;
        total?: number;
      };
      this._runtime.emit('cacheHit', c.key, 'SELECT', id);
      await this.__finishRead(cached.data, plan, decrypt);
      return makeResult<Row[]>({
        id,
        op: 'SELECT',
        txId: this._txId,
        count: cached.count,
        time: 0,
        isSlow: false,
        total: cached.total,
        scoped: this._scopedEnvelope(scopeApplied),
        data: cached.data,
      });
    }
    const cacheKey = lookup.key;

    // 4. Execute (tx-bound when this repo is tx-scoped). SQLite has no
    //    row locks: the transaction takes the database's write lock first,
    //    so the read sees what no other connection can change. Validate
    //    the SELECT before taking that lock so an invalid query fails
    //    without upgrading the transaction to a database-wide write lock.
    if (lock && wholeDatabase) assertSelect(q);
    const held = lock && wholeDatabase
      ? await this._executor.execute(lockDatabaseQuery(c))
      : undefined;
    const res = await this._executor.execute<Row>(q);
    if (held !== undefined) {
      res.time += held.time;
      res.isSlow ||= held.isSlow;
    }
    this._emitCall('SELECT', res.time, res.isSlow, id);
    const rows = res.data;

    // 4b. A grouped report that came back EXACTLY full on a limit the
    //     caller never asked for is almost certainly truncated — and a
    //     truncated report reads as a complete one. The page cap still
    //     applies (an unbounded GROUP BY over a large table is its own
    //     hazard); it just stops being silent.
    if (
      options.aggregates !== undefined && options.limit === undefined &&
      effLimit !== 0 && rows.length === effLimit
    ) {
      this._runtime.emit(
        'warning',
        c.key,
        'SELECT',
        'grouped-page-cap',
        `${c.key}.find() returned ${rows.length} groups — exactly the ` +
          `default page size. Grouped aggregates are NOT exempt from ` +
          `paging: pass an explicit limit (or limit: 0 for every group) ` +
          `or the report is silently truncated.`,
      );
    }

    // 4c. A MongoDB document holds only the fields written: read each
    //     projected column it lacks as the `null` SQL returns.
    this._shapeMongoRows(rows, plan);

    // 5. JSON-parse relation values (SQLite returns aggregates as text),
    //    then decode the BIGINT / date / JSON columns inside them.
    this._parseJoinJson(rows, plan);
    this._decodeRelationColumns(rows, plan);

    // 5b. Decode raw DATE_TYPES columns SQLite returned as ISO strings
    //     back to `Date` (Postgres/MariaDB/Mongo already return one), and
    //     JSON columns it returned as their stored TEXT, and BIGINT / BOOLEAN
    //     columns a driver returned as an integer.
    this._decodeDateColumns(rows, plan);
    this._decodeJsonColumns(rows, plan);
    this._decodeScalarColumns(rows, plan);

    // 6. Decrypt encrypted result columns — top-level and inside
    //    relation values.
    if (decrypt) await this._decryptRead(rows, plan);

    // 7. Drop all-null LEFT-JOIN placeholders; unwrap belongsTo /
    //    hasOne to object-or-null, keep hasMany as arrays.
    this._unwrapRelations(rows, plan);

    // 8. Opt-in TOTAL: a second COUNT sharing the same rewritten
    //     filter — to-many refs run as `$exists` in ITS plan (never
    //     the projection's aggregates/joins, which would fan out).
    let total: number | undefined;
    if (options.total === true) {
      const counted = this.__countQuery(
        countPlan,
        (countPlan?.where ?? where) as QueryFilter | undefined,
      );
      const cres = await this._executor.execute<Row>(counted.q);
      this._emitCall('COUNT', cres.time, cres.isSlow, id);
      total = counted.read(cres.data);
    }

    // 9. Populate the cache on a miss (no-op when caching did not apply
    //    to this read). The rows go in BEFORE masks: a masked and an
    //    unmasked projection of one column send the same query and share
    //    this entry, so the entry must not carry either one's shape.
    await this._cacheStore(cacheKey, { data: rows, count: rows.length, total });

    // 10. Masks, afterRead transforms and the afterRead hook.
    await this.__finishRead(rows, plan, decrypt);

    return makeResult<Row[]>({
      id,
      op: 'SELECT',
      txId: this._txId,
      count: rows.length,
      time: res.time,
      isSlow: res.isSlow,
      total,
      scoped: this._scopedEnvelope(scopeApplied),
      data: rows,
    });
  }

  /** First matching row (even when several match), or null. */
  public findOne(
    filter?: FilterOf<R, Self>,
  ): Promise<NormResult<DefaultRowOf<R, Self> | null>>;
  /** First matching row under an explicit projection, or null. */
  public findOne<
    const P extends ProjectionInput & ValidProjection<R, Self, P>,
  >(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'limit' | 'project'> & { project: P },
  ): Promise<NormResult<ProjectedRowOf<R, Self, P> | null>>;
  /** First matching row under a projection whose keys are only known
   * at run time, typed loosely, or null. */
  public findOne<P extends ProjectionInput & RuntimeProjection<P>>(
    filter: FilterOf<R, Self> | undefined,
    options: Omit<FindOptions, 'limit' | 'project'> & { project: P },
  ): Promise<NormResult<Record<string, unknown> | null>>;
  /** First matching row in the default shape, or null. `limit` is not
   * accepted — it is pinned to 1. */
  public findOne(
    filter?: FilterOf<R, Self>,
    options?: Omit<FindOptions, 'limit'> & { project?: never },
  ): Promise<NormResult<DefaultRowOf<R, Self> | null>>;
  /**
   * @throws {@link NormQueryError} Propagated from the underlying {@link find}
   *   — an illegal filter/order/projection or a scope violation.
   */
  public async findOne(
    filter?: FilterOf<R, Self>,
    options: Omit<FindOptions, 'limit'> = {},
    // deno-lint-ignore no-explicit-any
  ): Promise<NormResult<any>> {
    const r = await (this.find as (
      f?: FilterOf<R, Self>,
      o?: FindOptions,
    ) => Promise<NormResult<Row[]>>)(filter, { ...options, limit: 1 });
    const row = r.data[0] ?? null;
    // Same envelope (and id) as the underlying SELECT. NormResult<any>
    // resolves to the no-data branch, so annotate before returning.
    const out: NormResult<Row | null> = {
      ...r,
      data: row,
      count: row === null ? 0 : 1,
    };
    // deno-lint-ignore no-explicit-any
    return out as any;
  }

  /**
   * The envelope's `count` carries the answer; there is no `data`.
   *
   * @throws {@link NormQueryError} When `filter` misuses a hashed/encrypted
   *   column or passes an empty list of values (`INVALID_FILTER`), or a
   *   scoped handle's guard is violated.
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when `filter`
   *   names a local column the entity does not have.
   */
  public async count(
    filter?: FilterOf<R, Self>,
    options: { noCache?: boolean; nullSafe?: FindOptions['nullSafe'] } = {},
  ): Promise<NormResult> {
    const id = ulid();
    const c = this._compiled;
    // Same guard + hashed rewrite as find(); joined refs plan their
    // filter-driven joins (a COUNT IR referencing an alias with no
    // joins block fails translator validation). Empty {} = all rows.
    const where = filter !== undefined &&
        Object.keys(filter as Row).length > 0
      ? await this._prepareWhere(filter as Row)
      : undefined;
    const plan = where !== undefined
      ? this._resolveProjection(
        undefined,
        where as Row,
        undefined,
        options.nullSafe,
      )
      : undefined;
    const scopeApplied = this._scopeForOp();
    const effWhere = await this._mergeScopeWhere(
      (plan?.where ?? where) as QueryFilter | undefined,
      scopeApplied,
    );
    // Two DISTINCT signals, deliberately not merged: `hasJoins` controls
    // whether the query IR carries a (non-empty) `joins` block — an
    // unprojected to-many lifts to `$exists` in `plan.where` instead, so
    // it must NOT attach an empty `joins: {}` (the translator rejects
    // that). `cacheIneligible` is the broader one for the cache guard
    // below: an `$exists` subquery is still a cross-table dependency
    // that per-table pruning can't invalidate, even though it carries no
    // join.
    const hasJoins = plan !== undefined &&
      Object.keys(plan.oqlJoins).length > 0;
    const cacheIneligible = plan !== undefined &&
      (hasJoins || plan.existsAliases.length > 0);
    const counted = this.__countQuery(plan, effWhere);
    const q = counted.q;

    const lookup = await this._cacheLookup('COUNT', q, {
      noCache: options.noCache,
      joined: cacheIneligible,
    });
    if (lookup.hit) {
      this._runtime.emit('cacheHit', c.key, 'COUNT', id);
      return makeResult({
        id,
        op: 'COUNT',
        txId: this._txId,
        count: lookup.value as number,
        time: 0,
        isSlow: false,
        scoped: this._scopedEnvelope(scopeApplied),
      });
    }

    const res = await this._executor.execute<Row>(q);
    this._emitCall('COUNT', res.time, res.isSlow, id);
    // Postgres/MariaDB return COUNT() as BIGINT-string; coerce.
    const count = counted.read(res.data);
    await this._cacheStore(lookup.key, count);
    return makeResult({
      id,
      op: 'COUNT',
      txId: this._txId,
      count,
      time: res.time,
      isSlow: res.isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
    });
  }

  // ───────────────────────────────────────────────────────────────────
  // Read helpers
  // ───────────────────────────────────────────────────────────────────

  /** The table/schema pair every IR this repo builds starts from.
   * @internal */
  protected _irBase(): { table: string; schema?: string } {
    return irBaseOf(this._compiled);
  }

  /** Reject references to non-filterable columns in where / orderBy.
   * Joined `@Alias.@col` refs resolve the alias (FK first, then
   * reverse relation) and check the TARGET entity's columns via the
   * registry-key-keyed FQN set. Recurses through `$and`/`$or`/`$not`. */
  protected _assertFilterable(filterOrOrder: Row): void {
    if (
      this._compiled.nonFilterable.size === 0 &&
      this._runtime.nonFilterableFqn.size === 0
    ) {
      return;
    }
    this.__walkFilterableRefs(filterOrOrder);
  }

  /** Recursive worker behind {@linkcode _assertFilterable} — every
   * value is visited, since column refs appear in key AND value
   * position.
   * @internal */
  private __walkFilterableRefs(obj: unknown): void {
    if (obj === null || obj === undefined) return;
    if (typeof obj === 'string') {
      // VALUE-position column references (`'@col'`, `'@Alias.@col'`
      // as an operator RHS / $in element / expression arg) resolve to
      // real columns in the translator — guard them like keys.
      if (obj.startsWith('@')) this.__checkFilterRef(obj.slice(1));
      return;
    }
    if (Array.isArray(obj)) {
      for (const item of obj) this.__walkFilterableRefs(item);
      return;
    }
    if (typeof obj !== 'object') return;
    for (const [key, value] of Object.entries(obj as Row)) {
      if (key.startsWith('@')) this.__checkFilterRef(key.slice(1));
      // Recurse into EVERY value — operator bags, arrays, and string
      // values may all carry column references.
      this.__walkFilterableRefs(value);
    }
  }

  /** Check one stripped reference (`col` or `Alias.@col`). */
  private __checkFilterRef(stripped: string): void {
    const c = this._compiled;
    const dotIdx = stripped.indexOf('.@');
    if (dotIdx !== -1) {
      // Joined reference. Unknown aliases fall through — the
      // projection resolver throws its own, more specific error.
      const alias = stripped.slice(0, dotIdx);
      const col = stripped.slice(dotIdx + 2);
      const target = c.joinTargets.get(alias) ??
        this._runtime.reverseMap.get(c.key)?.get(alias)?.sourceKey;
      if (target === undefined) return;
      if (this._runtime.nonFilterableFqn.has(`${target}.${col}`)) {
        throw new NormQueryError(
          `Column '${col}' on relation '${alias}' (entity '${target}') ` +
            `is not filterable (unfilterable() or implied by encrypt()).`,
          {
            entity: c.key,
            subject: `${alias}.${col}`,
            code: 'NON_FILTERABLE_COLUMN',
          },
        );
      }
      return;
    }
    if (c.nonFilterable.has(stripped)) {
      throw new NormQueryError(
        `Column '${stripped}' on entity '${c.key}' is not filterable ` +
          `(unfilterable() or implied by encrypt()).`,
        { entity: c.key, subject: stripped, code: 'NON_FILTERABLE_COLUMN' },
      );
    }
  }

  /**
   * Guard + rewrite a WHERE tree. `.encrypt().hash()` column refs
   * rewrite to digest equality on their `<col>_hash` sibling
   * (equality-class operators only); explicit `unfilterable()` and
   * encrypted-WITHOUT-hash refs throw; value-position refs are
   * guarded like keys.
   */
  protected async _prepareWhere(node: Row): Promise<QueryFilter> {
    return await this.__rewriteWhereNode(node) as QueryFilter;
  }

  /** Recursive worker behind {@linkcode _prepareWhere}. Async because
   * rewriting a hashed ref has to digest the comparand. A hand-written
   * `$exists` names another table's columns and is left as written;
   * only the outer side of its `on` is this entity's, and guarded.
   * @internal */
  private async __rewriteWhereNode(node: unknown): Promise<unknown> {
    if (node === null || node === undefined) return node;
    // A Date has no enumerable keys and a Uint8Array one per byte: the
    // object walk below would turn either into a plain object.
    if (node instanceof Date || node instanceof Uint8Array) return node;
    // Data, never a reference: nothing inside it is read as a key.
    if (isExpressionValue(node) && node.$$_expression === 'LITERAL') {
      return node;
    }
    if (typeof node === 'string') {
      // Value-position column reference — hashed columns throw here
      // too (a digest can never be compared against another column).
      if (node.startsWith('@')) this.__checkFilterRef(node.slice(1));
      return node;
    }
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      for (const item of node) {
        out.push(await this.__rewriteWhereNode(item));
      }
      return out;
    }
    if (typeof node !== 'object') return node;
    const out: Row = {};
    // Migration-window clauses for keyed digests (`legacyHashes`) and
    // lists of JSON values, AND-ed onto this level after the walk so a
    // user `$and` key cannot overwrite them.
    const legacy: Row[] = [];
    for (const [key, value] of Object.entries(node as Row)) {
      if (key === '$exists' || key === '$nexists') {
        const on = (value as { on?: unknown } | null)?.on;
        for (const outer of Object.values(on ?? {})) {
          if (typeof outer === 'string' && outer.startsWith('@')) {
            this.__checkFilterRef(outer.slice(1));
          }
        }
        out[key] = value;
        continue;
      }
      if (!key.startsWith('@')) {
        out[key] = await this.__rewriteWhereNode(value);
        continue;
      }
      // Virtual temporal point-in-time key: `@AsOf: T` → the version in
      // force at T, i.e. `EffectiveFrom <= T AND EffectiveTo > T`.
      const temporal = this._compiled.temporal;
      if (temporal !== undefined && key.slice(1) === temporal.asOf) {
        const range = await this.__rewriteWhereNode({
          [`@${temporal.from}`]: { $lte: value },
          [`@${temporal.to}`]: { $gt: value },
        }) as Row;
        Object.assign(out, range);
        continue;
      }
      if (value instanceof Stored) {
        out[key] = value.legacy === undefined
          ? value.value
          : { $in: [value.value, value.legacy] };
        continue;
      }
      const lists = Array.isArray(value)
        ? { 'A list of values': value }
        : value !== null && typeof value === 'object'
        ? { $in: (value as Row).$in, $nin: (value as Row).$nin }
        : {};
      for (const [what, list] of Object.entries(lists)) {
        if (Array.isArray(list) && list.length === 0) {
          throw new NormQueryError(
            `${what} for '${key}' on '${this._compiled.key}' is empty: ` +
              `pass at least one value, or leave the condition out.`,
            {
              entity: this._compiled.key,
              subject: key.slice(1),
              code: 'INVALID_FILTER',
            },
          );
        }
      }
      const ref = this.__resolveWhereRef(key.slice(1));
      if (ref.siblingKey !== undefined) {
        // `$null` alone compares no digest, so it has no unkeyed form, and
        // on a related key it still asks whether a related row exists.
        const nullOnly = value !== null && typeof value === 'object' &&
          Object.keys(value).length === 1 && '$null' in value;
        if (ref.keyed && this._runtime.crypto.legacyHashes && !nullOnly) {
          legacy.push(...await this.__legacyHashClauses(value, ref));
          continue;
        }
        out[ref.siblingKey] = await this.__hashCondition(
          value,
          ref,
          ref.keyed,
        );
        continue;
      }
      if (ref.plainType === 'JSON' || ref.plainType === 'JSONB') {
        const json = jsonCondition(key, value);
        for (const clause of json.and) {
          legacy.push(await this.__rewriteWhereNode(clause) as Row);
        }
        if (json.cond !== undefined) {
          out[key] = await this.__rewriteWhereNode(json.cond);
        }
        continue;
      }
      const cond = await this.__rewriteWhereNode(value);
      out[key] = ref.plainType === 'TIME' || DATE_TYPES.has(ref.plainType)
        ? temporalCondition(ref, cond)
        : cond;
    }
    if (legacy.length > 0) {
      for (const clause of legacy) COLUMN_CLAUSES.add(clause);
      const existing = out.$and;
      out.$and = [...(Array.isArray(existing) ? existing : []), ...legacy];
    }
    return out;
  }

  /**
   * `legacyHashes`: a keyed digest lookup during the migration window
   * matches rows written before the pepper (plain digest) too. Positive
   * conditions (equality, IN, `$null`) match EITHER form; negative ones
   * (`$ne`, `$nin`) must exclude BOTH, so they AND.
   */
  private async __legacyHashClauses(
    value: unknown,
    ref: {
      entityKey: string;
      col: string;
      siblingKey: string | undefined;
      beforeWrite: ((v: unknown) => unknown) | undefined;
      algorithm: HashAlgorithm;
      plainType: string;
    },
  ): Promise<Row[]> {
    const key = ref.siblingKey!;
    const isBag = value !== null && typeof value === 'object' &&
      !(value instanceof Date) && !Array.isArray(value) &&
      !isExpressionValue(value) &&
      Object.keys(value as Row).length > 0 &&
      Object.keys(value as Row).every((k) =>
        ['$eq', '$ne', '$in', '$nin', '$null'].includes(k)
      );
    let positive: unknown = value;
    let negative: Row | undefined;
    if (isBag) {
      const bag = value as Row;
      const pos: Row = {};
      const neg: Row = {};
      for (const [op, v] of Object.entries(bag)) {
        (op === '$ne' || op === '$nin' ? neg : pos)[op] = v;
      }
      positive = Object.keys(pos).length > 0 ? pos : undefined;
      negative = Object.keys(neg).length > 0 ? neg : undefined;
    }
    const clauses: Row[] = [];
    if (positive !== undefined) {
      clauses.push({
        $or: [
          { [key]: await this.__hashCondition(positive, ref, true) },
          { [key]: await this.__hashCondition(positive, ref, false) },
        ],
      });
    }
    if (negative !== undefined) {
      clauses.push(
        { [key]: await this.__hashCondition(negative, ref, true) },
        { [key]: await this.__hashCondition(negative, ref, false) },
      );
    }
    return clauses;
  }

  /** Resolve one WHERE key ref (`col` / `Alias.@col`): plain columns
   * pass through; hashed ones return their digest target (the
   * `<col>_hash` sibling for encrypt().hash(), the column ITSELF for
   * `Column.hash(algo)` digests) + normalizer + algorithm; blocked
   * ones throw. */
  private __resolveWhereRef(stripped: string): {
    entityKey: string;
    col: string;
    siblingKey: string | undefined;
    beforeWrite: ((v: unknown) => unknown) | undefined;
    algorithm: HashAlgorithm;
    plainType: string;
    /** The stored digest is keyed (HMAC under the pepper). */
    keyed: boolean;
  } {
    const c = this._compiled;
    const dotIdx = stripped.indexOf('.@');
    const [alias, col, target] = dotIdx === -1 ? [undefined, stripped, c] : [
      stripped.slice(0, dotIdx),
      stripped.slice(dotIdx + 2),
      (() => {
        const a = stripped.slice(0, dotIdx);
        const targetKey = c.joinTargets.get(a) ??
          this._runtime.reverseMap.get(c.key)?.get(a)?.sourceKey;
        return targetKey !== undefined
          ? this._runtime.compiled.get(targetKey)
          : undefined;
      })(),
    ];
    if (target === undefined) {
      // Unknown alias — the join planner throws its own, more
      // specific error.
      return {
        entityKey: c.key,
        col,
        siblingKey: undefined,
        beforeWrite: undefined,
        keyed: false,
        algorithm: SIBLING_HASH_ALGORITHM,
        plainType: 'VARCHAR',
      };
    }
    const spec = (target.def.columns as Record<string, ColumnSpec>)[col];
    if (spec === undefined) {
      return {
        entityKey: target.key,
        col,
        siblingKey: undefined,
        beforeWrite: undefined,
        keyed: false,
        algorithm: SIBLING_HASH_ALGORITHM,
        plainType: 'VARCHAR',
      };
    }
    const sibling = spec.filterable === false
      ? undefined
      : target.hashSiblings.get(col);
    if (sibling !== undefined) {
      return {
        entityKey: target.key,
        col,
        siblingKey: alias === undefined
          ? `@${sibling}`
          : `@${alias}.@${sibling}`,
        beforeWrite: target.beforeWrite.get(col),
        keyed: this._runtime.crypto.keyedHash !== undefined,
        algorithm: SIBLING_HASH_ALGORITHM,
        plainType: spec.type,
      };
    }
    const digestAlgo = spec.filterable === false
      ? undefined
      : target.digestColumns.get(col);
    // A salted PBKDF2 digest is non-deterministic → never filter-rewritten
    // (it is filterable:false above); `!== 'PBKDF2'` narrows to a
    // deterministic hash algorithm.
    if (digestAlgo !== undefined && digestAlgo !== 'PBKDF2') {
      // Digest columns store their own digest — the filter key stays,
      // only the VALUE rewrites.
      return {
        entityKey: target.key,
        col,
        siblingKey: alias === undefined ? `@${col}` : `@${alias}.@${col}`,
        beforeWrite: target.beforeWrite.get(col),
        keyed: target.keyedDigests.has(col),
        algorithm: digestAlgo,
        plainType: spec.type,
      };
    }
    if (spec.filterable === false || spec.encrypt === true) {
      const hint = spec.encrypt === true && spec.hash !== true
        ? ` — declare .hash() to enable equality filtering`
        : spec.filterable === false
        ? ` (unfilterable())`
        // Hashed, yet no sibling: a VIEW that leaves `<col>_hash` out.
        : ` — it is encrypted and '${target.key}' does not select its ` +
          `'${col}_hash' digest; add that column to the view ` +
          `and its query to filter by value`;
      throw new NormQueryError(
        `Column '${col}' on entity '${target.key}' is not filterable` +
          `${hint}.`,
        { entity: target.key, subject: col, code: 'NON_FILTERABLE_COLUMN' },
      );
    }
    return {
      entityKey: target.key,
      col,
      siblingKey: undefined,
      beforeWrite: undefined,
      keyed: false,
      algorithm: SIBLING_HASH_ALGORITHM,
      plainType: spec.type,
    };
  }

  /** Rewrite one condition value for a hashed column: plaintext →
   * digest (through the column's beforeWrite, like the write path).
   * Equality-class operators only. `keyed` picks the HMAC (pepper) or the
   * plain digest — the migration-window lookup calls this once for each. */
  private async __hashCondition(
    value: unknown,
    ref: {
      entityKey: string;
      col: string;
      beforeWrite: ((v: unknown) => unknown) | undefined;
      algorithm: HashAlgorithm;
      plainType: string;
    },
    keyed: boolean,
  ): Promise<unknown> {
    const digest = async (given: unknown): Promise<unknown> => {
      // A LITERAL is plaintext whatever it spells: digest what it holds.
      const literal = isExpressionValue(given) &&
        given.$$_expression === 'LITERAL';
      const v = literal ? (given as unknown as { args: unknown }).args : given;
      if (v === null) return null;
      if (isExpressionValue(v)) {
        throw new NormQueryError(
          `Hashed column '${ref.col}' on entity '${ref.entityKey}' ` +
            `${plaintextPhrase(ref.plainType)} (or null) filter values.`,
          {
            entity: ref.entityKey,
            subject: ref.col,
            code: 'NON_FILTERABLE_COLUMN',
          },
        );
      }
      if (!literal && typeof v === 'string' && v.startsWith('@')) {
        throw new NormQueryError(
          `Hashed column '${ref.col}' on entity '${ref.entityKey}' cannot ` +
            `be compared against another column — digests support ` +
            `plaintext equality only.`,
          {
            entity: ref.entityKey,
            subject: ref.col,
            code: 'NON_FILTERABLE_COLUMN',
          },
        );
      }
      // Type-gate BEFORE beforeWrite (which assumes the logical
      // type), so a mistyped operand gets the clean rejection instead
      // of exploding inside the transform.
      try {
        canonicalizePlain(v, ref.plainType);
      } catch {
        throw new NormQueryError(
          `Hashed column '${ref.col}' on entity '${ref.entityKey}' ` +
            `${plaintextPhrase(ref.plainType)} (or null) filter values.`,
          {
            entity: ref.entityKey,
            subject: ref.col,
            code: 'NON_FILTERABLE_COLUMN',
          },
        );
      }
      const plain = ref.beforeWrite === undefined ? v : ref.beforeWrite(v);
      // Non-string plaintext (encrypted Date/bigint/… columns)
      // canonicalizes exactly like the write path, so digests line up.
      return await digestOf(
        this._runtime.crypto,
        canonicalizePlain(plain, ref.plainType),
        ref.algorithm,
        keyed,
      );
    };

    if (
      value === null || typeof value !== 'object' || value instanceof Date
    ) {
      return await digest(value);
    }
    if (Array.isArray(value)) {
      // Shorthand IN-list.
      return await Promise.all(value.map(digest));
    }
    if (!isExpressionValue(value)) {
      // Operator bags contain ONLY known hashed-column operators.
      // Encrypted+hashed JSON plaintext may legitimately carry
      // $-prefixed DATA keys ({$ref: 'x'}) — anything else digests as
      // the value. Residual ambiguity (a plaintext object shaped
      // exactly like {$eq: …}) resolves to the operator; wrap it in
      // {$eq: {...}} to force value semantics.
      const HASH_OPS = new Set(['$eq', '$ne', '$in', '$nin', '$null']);
      const bagKeys = Object.keys(value as Row);
      const isOpBag = bagKeys.length > 0 &&
        bagKeys.every((k) => HASH_OPS.has(k));
      if (
        (ref.plainType === 'JSON' || ref.plainType === 'JSONB') && !isOpBag
      ) {
        return await digest(value);
      }
      const out: Row = {};
      for (const [op, v] of Object.entries(value as Row)) {
        switch (op) {
          case '$eq':
          case '$ne':
            out[op] = await digest(v);
            break;
          case '$in':
          case '$nin':
            out[op] = await Promise.all((v as unknown[]).map(digest));
            break;
          case '$null':
            out[op] = v;
            break;
          default:
            throw new NormQueryError(
              `Operator '${op}' is not supported on hashed column ` +
                `'${ref.col}' (entity '${ref.entityKey}') — digests ` +
                `support equality only ($eq/$ne/$in/$nin/$null).`,
              {
                entity: ref.entityKey,
                subject: ref.col,
                code: 'NON_FILTERABLE_COLUMN',
              },
            );
        }
      }
      if (Object.keys(out).length === 0) {
        // Object.create(null) or a literal empty operator bag: zero
        // enumerable keys would otherwise slip through as `{}`.
        throw new NormQueryError(
          `Hashed column '${ref.col}' on entity '${ref.entityKey}' ` +
            `${plaintextPhrase(ref.plainType)} (or null) filter values.`,
          {
            entity: ref.entityKey,
            subject: ref.col,
            code: 'NON_FILTERABLE_COLUMN',
          },
        );
      }
      return out;
    }
    return await digest(value); // throws with the clear message
  }

  /** Validate + merge typed aggregate requests into a resolved plan:
   * each becomes an OQL aggregate projected under its alias; the
   * remaining (non-aggregated) projection keys are the GROUP BY. */
  protected _mergeAggregates(
    plan: ProjectionPlan,
    aggregates: AggregateInput,
    options: FindOptions,
  ): void {
    const c = this._compiled;
    if (options.total === true) {
      throw new NormQueryError(
        `total: true cannot combine with aggregates — the total of a ` +
          `grouped query is its row count.`,
        { entity: c.key, code: 'AGGREGATE_MISUSE' },
      );
    }
    if (plan.fanOut.length > 0) {
      throw new NormQueryError(
        `aggregates cannot combine with a filter or orderBy through ` +
          `relation '${plan.fanOut[0]}' on '${c.key}', which can match ` +
          `several rows: each match would be aggregated as a row. Filter ` +
          `through it in key position, which runs as an EXISTS subquery.`,
        { entity: c.key, subject: plan.fanOut[0], code: 'AGGREGATE_MISUSE' },
      );
    }
    if (plan.relations.length > 0) {
      throw new NormQueryError(
        `aggregates cannot combine with relation projections on ` +
          `'${c.key}' — group over local columns (relation reads are ` +
          `separate queries).`,
        { entity: c.key, code: 'AGGREGATE_MISUSE' },
      );
    }
    if (plan.masks.length > 0) {
      throw new NormQueryError(
        `aggregates cannot combine with mask columns on '${c.key}' — ` +
          `masks compute per row, not per group.`,
        { entity: c.key, code: 'AGGREGATE_MISUSE' },
      );
    }
    for (const out of plan.aliasMap.values()) {
      const col = out.slice(out.indexOf('.') + 1);
      if (c.localEncrypted.has(col)) {
        throw new NormQueryError(
          `'${c.key}.${col}' is encrypted — IV-randomized ciphertext ` +
            `never groups; aggregate over plain columns.`,
          { entity: c.key, subject: col, code: 'AGGREGATE_MISUSE' },
        );
      }
    }
    const FNS = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);
    for (const [alias, agg] of Object.entries(aggregates)) {
      if (!FNS.has(agg.fn)) {
        throw new NormQueryError(
          `Unknown aggregate fn '${agg.fn}' for '${alias}' on ` +
            `'${c.key}' — use COUNT/SUM/AVG/MIN/MAX.`,
          { entity: c.key, subject: alias, code: 'AGGREGATE_MISUSE' },
        );
      }
      if (typeof agg.column !== 'string' || !agg.column.startsWith('@')) {
        throw new NormQueryError(
          `Aggregate '${alias}' on '${c.key}': column must be a local ` +
            `'@column' reference.`,
          { entity: c.key, subject: alias, code: 'AGGREGATE_MISUSE' },
        );
      }
      const col = agg.column.slice(1);
      const columns = c.def.columns as Record<string, ColumnSpec>;
      if (!(col in columns) || c.masks.has(col)) {
        throw new NormQueryError(
          `Aggregate '${alias}' on '${c.key}': '${col}' is not a ` +
            `physical local column.`,
          { entity: c.key, subject: alias, code: 'AGGREGATE_MISUSE' },
        );
      }
      if (c.nonFilterable.has(col)) {
        throw new NormQueryError(
          `Aggregate '${alias}' on '${c.key}': '${col}' is encrypted/` +
            `unfilterable — aggregating it is meaningless.`,
          { entity: c.key, subject: alias, code: 'AGGREGATE_MISUSE' },
        );
      }
      if (
        plan.oqlProjection[`@${alias}`] !== undefined ||
        plan.aliasMap.has(alias)
      ) {
        throw new NormQueryError(
          `Aggregate alias '${alias}' collides with a projected key on ` +
            `'${c.key}'.`,
          { entity: c.key, subject: alias, code: 'AGGREGATE_MISUSE' },
        );
      }
      plan.oqlAggregates[alias] = { $$_aggregate: agg.fn, column: `@${col}` };
      plan.oqlProjection[`@${alias}`] = true;
    }
  }

  /** A read that projects a relation is grouped, one row per group:
   * group by the primary key too, so two rows whose projected columns
   * are equal stay two rows. A read that joins a relation only to filter
   * or order by it, and that relation can match several rows, is grouped
   * the same way, behind a hidden row count. The key and the count are
   * fetched under hidden names and stripped. An entity with no primary
   * key, a view, groups by its projected columns, and has nothing to
   * group by when it projects no relation.
   *
   * @throws {@link NormQueryError} `INVALID_PROJECTION` for such a join
   *   on an entity with no primary key, or beside a projected to-many,
   *   whose list would hold each row once per match. */
  private __groupByBaseRow(plan: ProjectionPlan): void {
    if (plan.relations.length === 0 && plan.fanOut.length === 0) return;
    const list = plan.relations.find((r) => r.cardinality === 'hasMany');
    if (plan.fanOut.length > 0 && list !== undefined) {
      const c = this._compiled;
      throw new NormQueryError(
        `'${c.key}' projects to-many relation '${list.outputKey}' and ` +
          `joins relation '${plan.fanOut[0]}', which can match several ` +
          `rows, for a filter or orderBy: the list would hold each row ` +
          `once per match. Filter through '${plan.fanOut[0]}' in key ` +
          `position, or read the list in a separate query.`,
        { entity: c.key, subject: plan.fanOut[0], code: 'INVALID_PROJECTION' },
      );
    }
    const pk = this.__rowKey(plan);
    const taken = new Set(
      Object.entries(plan.oqlProjection).map(([k, v]) =>
        v === true ? k.slice(1) : v
      ),
    );
    for (const col of pk) {
      if (plan.oqlProjection[`@${col}`] !== undefined) continue;
      let key = `__pk_${col}`;
      while (taken.has(key)) key = `_${key}`;
      taken.add(key);
      plan.oqlProjection[`@${col}`] = key;
      plan.anchorStrips.push(key);
    }
    if (plan.relations.length > 0) return;
    let rows = '__rows';
    while (taken.has(rows) || rows in plan.oqlAggregates) rows = `_${rows}`;
    plan.oqlAggregates[rows] = { $$_aggregate: 'COUNT' };
    plan.oqlProjection[`@${rows}`] = true;
    plan.anchorStrips.push(rows);
    // MongoDB returns the group key as `_id`, as a read that projects a
    // relation does not.
    if (this._executor.capabilities.dialect === 'mongo' && !taken.has('_id')) {
      plan.anchorStrips.push('_id');
    }
  }

  /** The base entity's primary key, which tells its rows apart when a
   * join repeats them.
   *
   * @throws {@link NormQueryError} `INVALID_PROJECTION` when the plan
   *   joins a relation that can match several rows, projects none, and
   *   the entity has no primary key. */
  private __rowKey(plan: ProjectionPlan): readonly string[] {
    const c = this._compiled;
    const pk = (c.def as { primaryKeys?: readonly string[] }).primaryKeys ??
      [];
    if (pk.length > 0 || plan.relations.length > 0) return pk;
    const alias = plan.fanOut[0]!;
    throw new NormQueryError(
      `'${c.key}' has no primary key, so a read that joins relation ` +
        `'${alias}', which can match several rows, cannot return or ` +
        `count each of its rows once. Filter through '${alias}' in key ` +
        `position, which runs as an EXISTS subquery.`,
      { entity: c.key, subject: alias, code: 'INVALID_PROJECTION' },
    );
  }

  /** The COUNT IR for a filter, and how to read its answer. A plan that
   * joins a relation which can match several rows repeats a row once
   * per match, so it counts distinct primary keys: in one aggregate for
   * a single-column key, as grouped rows for a composite one, which the
   * read then counts here: one row per matching key crosses the wire,
   * since no portable SQL counts distinct column pairs. */
  private __countQuery(
    plan: ProjectionPlan | undefined,
    where: QueryFilter | undefined,
  ): { q: NormDMLQuery; read: (rows: Row[]) => number } {
    const base = {
      ...this._irBase(),
      columns: this._compiled.columnNames,
      ...(plan !== undefined && Object.keys(plan.oqlJoins).length > 0
        ? { joins: plan.oqlJoins }
        : {}),
      ...(where !== undefined ? { where } : {}),
    };
    if (plan === undefined || plan.fanOut.length === 0) {
      return {
        q: { type: 'COUNT', ...base } as NormDMLQuery,
        read: (rows) => coerceCount(rows[0]?.Count),
      };
    }
    const pk = this.__rowKey(plan);
    const single = pk.length === 1;
    const q = {
      type: 'SELECT',
      ...base,
      aggregates: {
        __rows: single
          ? { $$_aggregate: 'COUNT', column: `@${pk[0]}`, distinct: true }
          : { $$_aggregate: 'COUNT' },
      },
      projection: {
        ...(single ? {} : Object.fromEntries(pk.map((k) => [`@${k}`, true]))),
        '@__rows': true,
      },
    } as NormDMLQuery;
    return {
      q,
      read: (rows) => single ? coerceCount(rows[0]?.__rows) : rows.length,
    };
  }

  /** Resolve the caller-supplied projection (plus filter / orderBy
   * references) into an OQL-ready join + projection + aggregate plan.
   * Carried from the reference implementation (battle-tested). */
  protected _resolveProjection(
    project: ProjectionInput | undefined,
    where: Row | undefined,
    orderBy: Row | undefined,
    nullSafe?: FindOptions['nullSafe'],
  ): ProjectionPlan {
    const runtime = this._runtime;
    const compiled = this._compiled;
    const oqlJoins: ProjectionPlan['oqlJoins'] = {};
    const oqlProjection: Record<string, true | string> = {};
    const oqlAggregates: Record<string, unknown> = {};
    const aliasMap = new Map<string, string>();
    const relations: ProjectionPlan['relations'] = [];
    const masks: ProjectionPlan['masks'] = [];
    const anchorStrips: string[] = [];
    // Local projections by SOURCE column name → their output key, so
    // a mask can read its source under whatever key it landed on.
    const localOut = new Map<string, string>();
    const maskReqs: Array<{ outputKey: string; name: string }> = [];

    const myFqn = (col: string): string => `${compiled.key}.${col}`;
    const columns = compiled.def.columns as Record<string, ColumnSpec>;
    // A relation value is JSON the SQL engine builds, and a BIGINT in it
    // is a JSON number the client parse rounds past 2^53 — read those as
    // text (decoded back to bigint on read). Mongo's $lookup keeps BSON.
    const textBigints = this._executor.capabilities.dialect !== 'mongo';
    // MariaDB's JSON_OBJECT writes a BIT value as its raw bits, which is
    // not JSON, and bytes as text, which loses every byte that is not
    // UTF-8: `+ 0` reads the bits as a number, TO_HEX the bytes as hex.
    const mariaJson = this._executor.capabilities.dialect === 'maria';
    const relCol = (
      alias: string,
      target: CompiledEntity,
      col: string,
    ): string | Row => {
      const ref = `@${alias}.@${col}`;
      const spec = (target.def.columns as Record<string, ColumnSpec>)[col];
      if (target.localEncrypted.has(col)) return ref;
      if (textBigints && spec?.type === 'BIGINT') {
        return { $$_expression: 'TO_STRING', args: ref };
      }
      if (mariaJson && spec?.type === 'BIT') {
        return { $$_expression: 'ADD', args: [ref, 0] };
      }
      if (mariaJson && spec !== undefined && BINARY_TYPES.has(spec.type)) {
        return { $$_expression: 'TO_HEX', args: ref };
      }
      return ref;
    };

    const fks = (compiled.def as { foreignKeys?: Record<string, unknown> })
      .foreignKeys as Record<string, EmittedForeignKey> | undefined ?? {};
    const reverseEntries = runtime.reverseMap.get(compiled.key);

    // A relation's NULL-safe candidates: the FK holder's columns of the
    // `on` pairs nullable on both sides, and the FK's own flag.
    const nullSafeSpec = (
      alias: string,
    ): { declared: boolean; cols: readonly string[] } | undefined => {
      if (alias in fks) {
        const fk = fks[alias]!;
        return {
          declared: fk.nullSafe === true,
          cols: nullableFkColumns(
            compiled.def,
            fk,
            runtime.compiled.get(fk.model)!.def,
          ),
        };
      }
      const rel = reverseEntries?.get(alias);
      return rel === undefined
        ? undefined
        : { declared: rel.nullSafe === true, cols: rel.nullableCols };
    };
    if (typeof nullSafe === 'object') {
      for (const [alias, flag] of Object.entries(nullSafe)) {
        const spec = nullSafeSpec(alias);
        if (spec === undefined) {
          throw new NormQueryError(
            `Unknown relation alias '${alias}' in nullSafe on ` +
              `'${compiled.key}': not a foreign key or reverse relation.`,
            { entity: compiled.key, subject: alias, code: 'UNKNOWN_RELATION' },
          );
        }
        if (flag && spec.cols.length === 0) {
          throw new NormQueryError(
            `nullSafe cannot apply to relation '${alias}' on ` +
              `'${compiled.key}': none of its key pairs is nullable on ` +
              `both sides.`,
            {
              entity: compiled.key,
              subject: alias,
              code: 'INVALID_PROJECTION',
            },
          );
        }
      }
    }
    // The query option wins over the FK's flag.
    const nullSafeCols = (alias: string): readonly string[] => {
      const spec = nullSafeSpec(alias)!;
      const wanted = typeof nullSafe === 'object'
        ? nullSafe[alias] ?? spec.declared
        : nullSafe ?? spec.declared;
      return wanted ? spec.cols : [];
    };

    const addCols = (alias: string, cols: ReadonlyArray<string>): void => {
      const entry = oqlJoins[alias]!;
      for (const col of cols) {
        if (!entry.columns.includes(col)) entry.columns.push(col);
      }
    };

    const ensureBtJoin = (
      alias: string,
    ): { targetKey: string; target: CompiledEntity } => {
      const fk = fks[alias]!;
      const target = runtime.compiled.get(fk.model)!;
      if (!(alias in oqlJoins)) {
        const on: Record<string, string> = {};
        for (const [localCol, remoteCol] of Object.entries(fk.on)) {
          on[`@${alias}.@${remoteCol}`] = `@${localCol}`;
        }
        const safe = nullSafeCols(alias).map((localCol) =>
          `@${alias}.@${fk.on[localCol]}`
        );
        const tDef = target.def as { name: string; dbSchema?: string };
        oqlJoins[alias] = {
          table: tDef.name,
          ...(tDef.dbSchema !== undefined ? { schema: tDef.dbSchema } : {}),
          columns: [],
          type: 'LEFT',
          on,
          ...(safe.length > 0 ? { nullSafe: safe } : {}),
        };
      }
      return { targetKey: fk.model, target };
    };

    const ensureRevJoin = (
      name: string,
    ): { targetKey: string; target: CompiledEntity } => {
      const rel = reverseEntries!.get(name)!;
      const target = runtime.compiled.get(rel.sourceKey)!;
      if (!(name in oqlJoins)) {
        const on: Record<string, string> = {};
        for (const [targetCol, sourceCol] of Object.entries(rel.on)) {
          on[`@${name}.@${sourceCol}`] = `@${targetCol}`;
        }
        const safe = nullSafeCols(name).map((sourceCol) =>
          `@${name}.@${sourceCol}`
        );
        oqlJoins[name] = {
          table: rel.sourceTableName,
          ...(rel.sourceDbSchema !== undefined
            ? { schema: rel.sourceDbSchema }
            : {}),
          columns: [],
          type: 'LEFT',
          on,
          ...(safe.length > 0 ? { nullSafe: safe } : {}),
        };
      }
      return { targetKey: rel.sourceKey, target };
    };

    const expandRelation = (
      name: string,
      value: ProjectionInput[string],
      resolved: { targetKey: string; target: CompiledEntity },
      cardinality: 'belongsTo' | 'hasOne' | 'hasMany',
    ): void => {
      const { targetKey, target } = resolved;
      const subProj = (typeof value === 'object' && value !== null)
        ? (value as Record<string, true | string>)
        : undefined;
      const outputKey = typeof value === 'string' ? value : name;
      const colFqns: Record<string, string> = {};
      const aggCols: Record<string, string | Row> = {};

      if (subProj === undefined) {
        // Whole-relation expansion PINS the TARGET's default
        // projection via an explicit JSON aggregate — bare join-alias
        // auto-expand would serialize the join's whole shared
        // `columns` array, leaking hidden() columns whenever a
        // filter/orderBy adds one to the same join.
        addCols(name, target.projectedColumns);
        for (const col of target.projectedColumns) {
          aggCols[col] = relCol(name, target, col);
          colFqns[col] = `${targetKey}.${col}`;
        }
        // Mask SOURCES ride along (hidden ones included) so relation
        // rows can carry computed masks; extras strip post-compute.
        for (const m of target.maskedProjected) {
          const src = target.masks.get(m)!.source;
          if (aggCols[src] !== undefined) continue;
          addCols(name, [src]);
          aggCols[src] = relCol(name, target, src);
          colFqns[src] = `${targetKey}.${src}`;
        }
        oqlAggregates[name] = { $$_aggregate: 'JSON_ROW', columns: aggCols };
        oqlProjection[`@${name}`] = value === true ? true : (value as string);
      } else {
        const need: string[] = [];
        const targetColumns = target.def.columns as Record<string, unknown>;
        for (const [subKey, subVal] of Object.entries(subProj)) {
          if (!subKey.startsWith('@')) {
            throw new NormQueryError(
              `Invalid sub-projection key '${subKey}' under '@${name}' on ` +
                `'${compiled.key}': must start with '@'`,
              {
                entity: compiled.key,
                subject: `${name}.${subKey}`,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          const subCol = subKey.slice(1);
          if (!(subCol in targetColumns)) {
            throw new NormQueryError(
              `Column '${subCol}' is not declared on entity ` +
                `'${targetKey}' (relation '${name}')`,
              {
                entity: compiled.key,
                subject: `${name}.${subCol}`,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          if (target.masks.has(subCol)) {
            throw new NormQueryError(
              `Column '${subCol}' on '${targetKey}' is a virtual mask — ` +
                `masks in relation SUB-projections are not supported ` +
                `yet; project the whole relation ('@${name}': true).`,
              {
                entity: compiled.key,
                subject: `${name}.${subCol}`,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          const outName = typeof subVal === 'string' ? subVal : subCol;
          if (outName in aggCols) {
            throw new NormQueryError(
              `Sub-projection under '@${name}' on '${compiled.key}' ` +
                `returns two columns as '${outName}': give each its own ` +
                `output key.`,
              {
                entity: compiled.key,
                subject: `${name}.${outName}`,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          aggCols[outName] = relCol(name, target, subCol);
          colFqns[outName] = `${targetKey}.${subCol}`;
          need.push(subCol);
        }
        addCols(name, need);
        oqlAggregates[name] = { $$_aggregate: 'JSON_ROW', columns: aggCols };
        oqlProjection[`@${name}`] = true;
      }

      // The target's primary key rides along: never NULL on a matched
      // row, it tells one whose projected columns are all NULL from the
      // LEFT JOIN placeholder, and a to-one relation that can match
      // several rows (a NULL-safe key, a hasOne with more than one
      // child) picks by it so every engine returns the same one. A join
      // on the whole key matches one row at most and a to-many keeps
      // them all, so those carry the first key column only. A target
      // with no primary key (a view) carries its join columns instead,
      // plus its first NOT NULL column when every pair is NULL-safe,
      // since a match on NULL leaves those all NULL. A to-one there
      // carries the row the engine returns first.
      const pk = (target.def as { primaryKeys?: readonly string[] })
        .primaryKeys ?? [];
      const onCols = Object.keys(oqlJoins[name]!.on).map((ref) =>
        ref.slice(name.length + 3)
      );
      const picks = cardinality !== 'hasMany' && pk.length > 0 &&
        !pk.every((col) => onCols.includes(col));
      const specs = target.def.columns as Record<string, ColumnSpec>;
      const safeRefs = oqlJoins[name]!.nullSafe ?? [];
      const notNull = Object.keys(specs).find((col) =>
        specs[col]!.nullable !== true && !target.masks.has(col)
      );
      const carried = pk.length > 0
        ? picks ? pk : pk.slice(0, 1)
        : notNull !== undefined &&
            onCols.every((col) => safeRefs.includes(`@${name}.@${col}`))
        ? [...onCols, notNull]
        : onCols;
      const keys: string[] = [];
      const strip: string[] = [];
      for (const col of carried) {
        const fqn = `${targetKey}.${col}`;
        let key = Object.keys(colFqns).find((k) => colFqns[k] === fqn);
        if (key === undefined) {
          key = `__pk_${col}`;
          while (key in aggCols) key = `_${key}`;
          addCols(name, [col]);
          aggCols[key] = relCol(name, target, col);
          colFqns[key] = fqn;
          strip.push(key);
        }
        keys.push(key);
      }

      relations.push({
        outputKey,
        targetKey,
        whole: subProj === undefined,
        cardinality,
        columnFqns: colFqns,
        strip,
        ...(picks ? { pickBy: keys } : {}),
      });
    };

    // Pass 1: projection-driven joins + output shape.
    if (project === undefined) {
      for (const col of compiled.projectedColumns) {
        oqlProjection[`@${col}`] = true;
        aliasMap.set(col, myFqn(col));
      }
      for (const m of compiled.maskedProjected) {
        const { source, fn } = compiled.masks.get(m)!;
        const already = oqlProjection[`@${source}`] !== undefined;
        if (!already) {
          // Hidden source: fetch for the compute, strip after.
          oqlProjection[`@${source}`] = true;
          aliasMap.set(source, myFqn(source));
        }
        masks.push({
          outputKey: m,
          sourceOut: source,
          strip: !already,
          sourceEncrypted: compiled.localEncrypted.has(source),
          fn,
        });
      }
    } else {
      // Every key the rows will carry: two values under one would drop
      // one of them, or fail in the engine.
      const outputs = new Set<string>();
      for (const [key, value] of Object.entries(project)) {
        if (!key.startsWith('@')) {
          throw new NormQueryError(
            `Invalid projection key '${key}' on entity '${compiled.key}': ` +
              `must start with '@'`,
            { entity: compiled.key, subject: key, code: 'INVALID_PROJECTION' },
          );
        }
        const name = key.slice(1);
        const out = typeof value === 'string' ? value : name;
        if (outputs.has(out)) {
          throw new NormQueryError(
            `Projection on '${compiled.key}' returns two values as ` +
              `'${out}': give each its own output key.`,
            { entity: compiled.key, subject: out, code: 'INVALID_PROJECTION' },
          );
        }
        outputs.add(out);

        if (compiled.masks.has(name)) {
          if (value !== true && typeof value !== 'string') {
            throw new NormQueryError(
              `Invalid projection for column '${name}' on ` +
                `'${compiled.key}': sub-projection is only valid for relations`,
              {
                entity: compiled.key,
                subject: name,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          maskReqs.push({
            outputKey: typeof value === 'string' ? value : name,
            name,
          });
          continue;
        }
        if (name in columns) {
          if (value !== true && typeof value !== 'string') {
            throw new NormQueryError(
              `Invalid projection for column '${name}' on ` +
                `'${compiled.key}': sub-projection is only valid for relations`,
              {
                entity: compiled.key,
                subject: name,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          const outputKey = typeof value === 'string' ? value : name;
          oqlProjection[`@${name}`] = value;
          aliasMap.set(outputKey, myFqn(name));
          localOut.set(name, outputKey);
          continue;
        }

        if (name in fks) {
          expandRelation(name, value, ensureBtJoin(name), 'belongsTo');
          continue;
        }

        const revRel = reverseEntries?.get(name);
        if (revRel !== undefined) {
          expandRelation(
            name,
            value,
            ensureRevJoin(name),
            revRel.cardinality,
          );
          continue;
        }

        throw new NormQueryError(
          `Unknown projection target '${key}' on entity '${compiled.key}': ` +
            `not a column, foreign-key alias, or reverse relation.`,
          { entity: compiled.key, subject: key, code: 'INVALID_PROJECTION' },
        );
      }

      for (const req of maskReqs) {
        const { source, fn } = compiled.masks.get(req.name)!;
        let sourceOut = localOut.get(source);
        let strip = false;
        if (sourceOut === undefined) {
          const fetched = oqlProjection[`@${source}`];
          if (fetched === undefined) {
            // A source fetched only for the compute goes under a key no
            // column or relation is returned as. A mask may take its own
            // source's key: it replaces the value.
            let free = source;
            while (
              aliasMap.has(free) || relations.some((r) => r.outputKey === free)
            ) free = `_${free}`;
            oqlProjection[`@${source}`] = free === source ? true : free;
            aliasMap.set(free, myFqn(source));
            sourceOut = free;
          } else {
            sourceOut = fetched === true ? source : fetched;
          }
          strip = true;
        }
        masks.push({
          outputKey: req.outputKey,
          sourceOut,
          strip,
          sourceEncrypted: compiled.localEncrypted.has(source),
          fn,
        });
      }

      // A relation-only projection has no grouping anchor — the
      // JSON-aggregate SELECT would collapse every base row into one.
      if (relations.length > 0 && aliasMap.size === 0) {
        throw new NormQueryError(
          `Projection on '${compiled.key}' selects only relations — ` +
            `include at least one local column.`,
          { entity: compiled.key, code: 'INVALID_PROJECTION' },
        );
      }
    }

    // Pass 2: filter/orderBy refs may need filter-only joins.
    // Lifted alias → its NULL-safe columns on the related table.
    const existsAliases = new Map<string, readonly string[]>();
    // A to-one relation can match several rows when its key is NULL-safe
    // or its join columns on the related entity cover neither that
    // entity's primary key nor one of its declared unique groups.
    const coversKey = (target: CompiledEntity, cols: readonly string[]) => {
      const def = target.def as {
        primaryKeys?: readonly string[];
        uniques?: Record<string, readonly string[]>;
      };
      return [def.primaryKeys ?? [], ...Object.values(def.uniques ?? {})]
        .some((set) => set.length > 0 && set.every((c) => cols.includes(c)));
    };
    const matchesMany = (alias: string): boolean => {
      if (nullSafeCols(alias).length > 0) return true;
      if (alias in fks) {
        const fk = fks[alias]!;
        return !coversKey(
          runtime.compiled.get(fk.model)!,
          Object.values(fk.on),
        );
      }
      const rel = reverseEntries!.get(alias)!;
      return rel.cardinality === 'hasMany' ||
        !coversKey(runtime.compiled.get(rel.sourceKey)!, Object.values(rel.on));
    };
    const walkWhereRefs = (
      visit: (alias: string, col: string, pos: 'key' | 'value') => void,
    ): void =>
      walkJoinRefs(where, (a, c, pos, op) => {
        if (
          pos === 'value' && PATTERN_OPERATORS.has(op ?? '') &&
          !this._namesRelationColumn(a, c)
        ) return;
        visit(a, c, pos);
      });
    // A filter-only ref to such a relation is lifted like a to-many one,
    // so each base row comes back once: the FK-holder columns matched
    // NULL-safe, or undefined when the ref joins. A value-position ref
    // cannot be lifted: its relation joins, for its key refs too, so one
    // related row meets them all.
    const valueAliases = new Set<string>();
    walkWhereRefs((a, _c, pos) => {
      if (pos === 'value') valueAliases.add(a);
    });
    const lifted = (
      alias: string,
      mode: 'where' | 'orderBy',
      position: 'key' | 'value',
    ): readonly string[] | undefined =>
      !(alias in oqlJoins) && mode === 'where' && position === 'key' &&
        !valueAliases.has(alias) && matchesMany(alias)
        ? nullSafeCols(alias)
        : undefined;
    // A join no projection asked for, to a relation that can match
    // several rows, repeats the base row once per match: the read groups
    // by the base row instead.
    const projectedAliases = new Set(Object.keys(oqlJoins));
    const fanOut = new Set<string>();
    const joinsMany = (alias: string): void => {
      if (!projectedAliases.has(alias) && matchesMany(alias)) {
        fanOut.add(alias);
      }
    };
    const visitAliasRef = (
      alias: string,
      col: string,
      mode: 'where' | 'orderBy',
      position: 'key' | 'value',
    ): void => {
      // Column existence is validated whether or not the relation is
      // already joined via the projection — an unknown column must
      // never reach the IR just because its relation was projected.
      const joined = alias in oqlJoins;
      if (alias in fks) {
        const target = runtime.compiled.get(fks[alias]!.model)!;
        if (!(col in (target.def.columns as Record<string, unknown>))) {
          throw new NormQueryError(
            `Column '${col}' is not declared on entity ` +
              `'${fks[alias]!.model}' (FK '${alias}')`,
            {
              entity: compiled.key,
              subject: `${alias}.${col}`,
              code: 'INVALID_PROJECTION',
            },
          );
        }
        const safe = lifted(alias, mode, position);
        if (safe !== undefined) {
          existsAliases.set(alias, safe.map((c) => fks[alias]!.on[c]!));
          return;
        }
        joinsMany(alias);
        if (!joined) ensureBtJoin(alias);
        addCols(alias, [col]);
        return;
      }
      const revRel = reverseEntries?.get(alias);
      if (revRel !== undefined) {
        const target = runtime.compiled.get(revRel.sourceKey)!;
        if (!(col in (target.def.columns as Record<string, unknown>))) {
          throw new NormQueryError(
            `Column '${col}' is not declared on entity ` +
              `'${revRel.sourceKey}' (reverse '${alias}')`,
            {
              entity: compiled.key,
              subject: `${alias}.${col}`,
              code: 'INVALID_PROJECTION',
            },
          );
        }
        // FILTER-ONLY to-many ref: a bare LEFT JOIN would fan out (a
        // base row matching N related rows comes back N times, and
        // count() over-counts), so the filter is LIFTED into a
        // correlated `$exists` subquery instead of joining. Projected
        // to-many relations keep the join: their JSON aggregate
        // auto-GROUP-BYs AND the filter shapes the returned rows.
        if (!joined && revRel.cardinality === 'hasMany') {
          if (mode === 'orderBy') {
            throw new NormQueryError(
              `Ordering by to-many relation '${alias}' on ` +
                `'${compiled.key}' requires projecting it — an ` +
                `unprojected to-many runs as an EXISTS subquery, ` +
                `which has no ordering scope.`,
              {
                entity: compiled.key,
                subject: alias,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          // VALUE-position ref to the same unprojected to-many: only
          // KEY-position refs can be lifted into the correlated
          // `$exists` (__liftToExists rewrites keys — a value under a
          // LOCAL key would have to compare an OUTER column against a
          // subquery column, which the EXISTS form cannot express).
          // Left alone it reached the translator as an out-of-scope
          // `@`-string, i.e. bound as DATA — silently-wrong rows. Refuse
          // the same way orderBy does, and point at the two spellings
          // that do work.
          if (position === 'value') {
            throw new NormQueryError(
              `Filter value '@${alias}.@${col}' references to-many ` +
                `relation '${alias}' on '${compiled.key}', which is not ` +
                `projected — an unprojected to-many runs as an EXISTS ` +
                `subquery and cannot supply a comparison VALUE. Project ` +
                `'${alias}' (it then joins), or write the condition ` +
                `key-position ('@${alias}.@${col}': { … }).`,
              {
                entity: compiled.key,
                subject: `${alias}.${col}`,
                code: 'INVALID_PROJECTION',
              },
            );
          }
          existsAliases.set(alias, nullSafeCols(alias));
          return;
        }
        const safe = lifted(alias, mode, position);
        if (safe !== undefined) {
          existsAliases.set(alias, safe);
          return;
        }
        joinsMany(alias);
        if (!joined) ensureRevJoin(alias);
        addCols(alias, [col]);
        return;
      }
      throw unknownRelation(compiled.key, alias);
    };
    walkWhereRefs((a, c, pos) => visitAliasRef(a, c, 'where', pos));
    walkJoinRefs(orderBy, (a, c, pos) => visitAliasRef(a, c, 'orderBy', pos));

    // Pass 3: ON-clause columns must be in each join's `columns`.
    for (const joinEntry of Object.values(oqlJoins)) {
      for (const onKey of Object.keys(joinEntry.on)) {
        const stripped = onKey.slice(1);
        const dotIdx = stripped.indexOf('.@');
        if (dotIdx === -1) continue;
        const col = stripped.slice(dotIdx + 2);
        if (!joinEntry.columns.includes(col)) joinEntry.columns.push(col);
      }
    }

    return {
      oqlJoins,
      oqlProjection,
      oqlAggregates,
      where: existsAliases.size > 0
        ? this.__liftToExists(where, existsAliases) as Row
        : where,
      existsAliases: [...existsAliases.keys()],
      fanOut: [...fanOut],
      aliasMap,
      relations,
      masks,
      anchorStrips,
    };
  }

  /** Rewrite refs to UNPROJECTED to-many or NULL-safe relations into
   * correlated `$exists` subqueries — the fan-out-free form of "base
   * rows with at least one matching related row". Same-alias refs within one
   * AND-node share ONE subquery (a single related row must satisfy
   * all of them); refs inside `$or` branches become branch-local
   * EXISTS. Pure: shares unchanged subtrees, never mutates — the
   * caller's original tree stays valid for join-based plans.
   *
   * `{ $null: true }` on a primary-key column of the related entity
   * asks for base rows with NO related row, as it does on a joined
   * to-one: it becomes `$nexists` on the relation. A value that is a
   * column of the base row, compared by equality, joins the
   * correlation: inside the subquery's own filter it would be read as
   * text.
   *
   * @throws {@link NormQueryError} `INVALID_PROJECTION` when a value
   *   reads a column of the base row other than by equality, or against
   *   a column the relation already joins on: EXISTS cannot express it. */
  private __liftToExists(
    node: unknown,
    aliases: ReadonlyMap<string, readonly string[]>,
  ): unknown {
    if (node === null || node === undefined || node instanceof Date) {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map((n) => this.__liftToExists(n, aliases));
    }
    if (typeof node !== 'object') return node;
    const reverseEntries = this._runtime.reverseMap.get(this._compiled.key);
    const fks =
      (this._compiled.def as { foreignKeys?: Record<string, unknown> })
        .foreignKeys as Record<string, EmittedForeignKey> | undefined ?? {};
    const out: Row = {};
    const perAlias = new Map<
      string,
      { where: Row; outer: Record<string, string>; absent: boolean }
    >();
    const refuse = (alias: string, col: string): never => {
      throw new NormQueryError(
        `Filter '@${alias}.@${col}' on '${this._compiled.key}' compares ` +
          `a column of relation '${alias}' with a column of this row. ` +
          `The relation is not projected, so it runs as an EXISTS ` +
          `subquery, which can match a column of this row by equality ` +
          `only ('@${alias}.@${col}': '@column'), and once per related ` +
          `column. Project '${alias}' (it then joins).`,
        {
          entity: this._compiled.key,
          subject: `${alias}.${col}`,
          code: 'INVALID_PROJECTION',
        },
      );
    };
    for (const [key, value] of Object.entries(node as Row)) {
      if (key.startsWith('@')) {
        const stripped = key.slice(1);
        const dotIdx = stripped.indexOf('.@');
        if (dotIdx !== -1) {
          const alias = stripped.slice(0, dotIdx);
          if (aliases.has(alias)) {
            // `_prepareWhere` already digest-rewrote the key/value —
            // only the alias prefix is stripped for the sub-scope.
            const col = stripped.slice(dotIdx + 2);
            const lift = perAlias.get(alias) ??
              { where: {}, outer: {}, absent: false };
            perAlias.set(alias, lift);
            // A bare null is `$null: true`, as on a joined relation.
            const ops = value === null
              ? [['$null', true] as const]
              : typeof value === 'object' && !Array.isArray(value) &&
                  !(value instanceof Date)
              ? Object.entries(value as Row)
              : [];
            const [op, operand] = ops.length === 1 ? ops[0]! : [];
            const target = this._runtime.compiled.get(
              fks[alias]?.model ?? reverseEntries!.get(alias)!.sourceKey,
            )!;
            if (
              op === '$null' && operand === true &&
              (target.def as { primaryKeys?: readonly string[] }).primaryKeys
                ?.includes(col)
            ) {
              lift.absent = true;
              continue;
            }
            const equals = op === '$eq' ? operand : value;
            if (typeof equals === 'string' && this.__readsBaseRow(equals)) {
              lift.outer[`@${col}`] = equals;
            } else if (this.__readsBaseRow(value)) {
              refuse(alias, col);
            } else {
              lift.where[`@${col}`] = value;
            }
            continue;
          }
        }
        out[key] = value; // local/joined refs: values are leaves
        continue;
      }
      if (key === '$and' && Array.isArray(value)) {
        const rest: unknown[] = [];
        for (const clause of value) {
          const alias = COLUMN_CLAUSES.has(clause)
            ? clauseAlias(clause)
            : undefined;
          if (
            alias === undefined || !aliases.has(alias) ||
            this.__readsBaseRow(clause)
          ) {
            rest.push(clause);
            continue;
          }
          const lift = perAlias.get(alias) ??
            { where: {}, outer: {}, absent: false };
          perAlias.set(alias, lift);
          const and = (lift.where.$and as unknown[] | undefined) ?? [];
          lift.where.$and = [...and, withoutAlias(clause, alias)];
        }
        if (rest.length > 0) out[key] = this.__liftToExists(rest, aliases);
        continue;
      }
      out[key] = this.__liftToExists(value, aliases); // $and/$or/$not…
    }
    if (perAlias.size === 0) return out;
    const existsNodes: Row[] = [];
    for (const [alias, lift] of perAlias) {
      const on: Record<string, string> = {};
      let table: string;
      let schema: string | undefined;
      const fk = fks[alias];
      if (fk !== undefined) {
        const tDef = this._runtime.compiled.get(fk.model)!.def as {
          name: string;
          dbSchema?: string;
        };
        table = tDef.name;
        schema = tDef.dbSchema;
        for (const [localCol, remoteCol] of Object.entries(fk.on)) {
          on[`@${remoteCol}`] = `@${localCol}`;
        }
      } else {
        const rel = reverseEntries!.get(alias)!;
        table = rel.sourceTableName;
        schema = rel.sourceDbSchema;
        for (const [targetCol, sourceCol] of Object.entries(rel.on)) {
          on[`@${sourceCol}`] = `@${targetCol}`;
        }
      }
      const safe = aliases.get(alias)!.map((col) => `@${col}`);
      const related = {
        table,
        ...(schema !== undefined ? { schema } : {}),
        on,
        ...(safe.length > 0 ? { nullSafe: safe } : {}),
      };
      if (lift.absent) existsNodes.push({ $nexists: related });
      const outer = Object.keys(lift.outer);
      const taken = outer.find((ref) =>
        ref in on && on[ref] !== lift.outer[ref]
      );
      if (taken !== undefined) refuse(alias, taken.slice(1));
      const conditions = Object.keys(lift.where).length > 0;
      if (!lift.absent || conditions || outer.length > 0) {
        existsNodes.push({
          $exists: {
            ...related,
            on: { ...on, ...lift.outer },
            ...(conditions ? { where: lift.where } : {}),
          },
        });
      }
    }
    const [[kind, only]] = Object.entries(existsNodes[0]!) as [[string, Row]];
    if (existsNodes.length === 1 && out[kind] === undefined) {
      out[kind] = only;
    } else {
      const and = Array.isArray(out['$and']) ? out['$and'] as unknown[] : [];
      out['$and'] = [...and, ...existsNodes];
    }
    return out;
  }

  /** Whether a filter value reads a column of the base row: an `@name`
   * string naming one of its columns or a column through a relation,
   * alone or inside an operator bag, a list or an expression. A
   * `LITERAL` is data whatever it spells, and so is a string that names
   * no such column. */
  private __readsBaseRow(value: unknown): boolean {
    if (typeof value === 'string') {
      if (!value.startsWith('@')) return false;
      const dot = value.indexOf('.@');
      return dot === -1
        ? this._compiled.columnNames.includes(value.slice(1))
        : this._namesRelationColumn(value.slice(1, dot), value.slice(dot + 2));
    }
    if (value === null || typeof value !== 'object' || value instanceof Date) {
      return false;
    }
    if (isExpressionValue(value) && value.$$_expression === 'LITERAL') {
      return false;
    }
    return Object.values(value).some((v) => this.__readsBaseRow(v));
  }

  /** Whether `alias` is a relation of this entity and `col` a column of
   * it. A pattern operand `'@alias.@col'` that names none is text, as
   * oql reads a string that names no column. */
  protected _namesRelationColumn(alias: string, col: string): boolean {
    const fks = (this._compiled.def as {
      foreignKeys?: Record<string, EmittedForeignKey>;
    }).foreignKeys;
    const target = fks?.[alias]?.model ??
      this._runtime.reverseMap.get(this._compiled.key)?.get(alias)?.sourceKey;
    return target !== undefined &&
      col in this._runtime.compiled.get(target)!.def.columns;
  }

  /** On MongoDB, give each row the keys the read asked for: `null` for a
   * projected column the document does not carry, top-level and inside
   * relation rows, as SQL returns a NULL, and no `_id` unless the read
   * names it, since a document carries one the entity never declared.
   * Runs before the all-null placeholder drop, so a relation row with
   * none of its projected fields is still dropped as on SQL. */
  protected _shapeMongoRows(rows: Row[], plan: ProjectionPlan): void {
    if (this._executor.capabilities.dialect !== 'mongo') return;
    const keepId = plan.aliasMap.has('_id') || '_id' in plan.oqlAggregates ||
      plan.relations.some((rel) => rel.outputKey === '_id');
    for (const row of rows) {
      if (!keepId) delete row._id;
      for (const key of plan.aliasMap.keys()) row[key] ??= null;
      for (const rel of plan.relations) {
        const val = row[rel.outputKey];
        for (const item of Array.isArray(val) ? val : [val]) {
          if (item === null || typeof item !== 'object') continue;
          for (const key in rel.columnFqns) (item as Row)[key] ??= null;
        }
      }
    }
  }

  /** JSON-parse relation values that came back as strings. */
  protected _parseJoinJson(rows: Row[], plan: ProjectionPlan): void {
    for (const row of rows) {
      for (const rel of plan.relations) {
        const raw = row[rel.outputKey];
        if (typeof raw === 'string') {
          try {
            row[rel.outputKey] = JSON.parse(raw);
          } catch {
            // Leave the raw string in place — caller can decode it.
          }
        }
      }
    }
  }

  /** Decode the BIGINT, date and JSON columns inside relation values by
   * the target column's type. The engine built each value as JSON, so a
   * date is a string there on every SQL dialect, a BIGINT is the digit
   * string `TO_STRING` rendered (a number on Mongo), a BOOLEAN is `0`/`1`
   * on SQLite and MariaDB, a binary column its hex digits (a BSON
   * `Binary` on Mongo), and on SQLite a JSON column is its stored TEXT.
   * Encrypted columns are skipped — `decryptCell` restores them. */
  protected _decodeRelationColumns(rows: Row[], plan: ProjectionPlan): void {
    if (rows.length === 0) return;
    const dialect = this._executor.capabilities.dialect;
    const day = (v: unknown): unknown => {
      const d = jsonDate(v);
      return d instanceof Date && !Number.isNaN(d.getTime()) ? utcDay(d) : d;
    };
    const storesDays = dialect === 'sqlite' || dialect === 'mongo';
    for (const rel of plan.relations) {
      const target = this._runtime.compiled.get(rel.targetKey)!;
      const specs = target.def.columns as Record<string, ColumnSpec>;
      const prefix = `${rel.targetKey}.`;
      const decoders: Array<[string, (v: unknown) => unknown]> = [];
      for (const [key, fqn] of Object.entries(rel.columnFqns)) {
        const col = fqn.slice(prefix.length);
        const type = specs[col]?.type;
        if (type === undefined || target.localEncrypted.has(col)) continue;
        if (type === 'BIGINT') decoders.push([key, toBigint]);
        else if (type === 'BOOLEAN') decoders.push([key, toBoolean]);
        else if (BINARY_TYPES.has(type)) decoders.push([key, jsonBytes]);
        else if (type === 'TIME') decoders.push([key, readTimeOfDay]);
        else if (type === 'DATE' && storesDays) decoders.push([key, day]);
        else if (DATE_TYPES.has(type)) decoders.push([key, jsonDate]);
        else if (
          dialect === 'sqlite' && (type === 'JSON' || type === 'JSONB')
        ) {
          decoders.push([key, jsonText]);
        }
      }
      if (decoders.length === 0) continue;
      for (const row of rows) {
        const val = row[rel.outputKey];
        for (const item of Array.isArray(val) ? val : [val]) {
          if (item === null || typeof item !== 'object') continue;
          const obj = item as Row;
          for (const [key, decode] of decoders) {
            if (obj[key] !== null && obj[key] !== undefined) {
              obj[key] = decode(obj[key]);
            }
          }
        }
      }
    }
  }

  /** The top-level row keys to decode, each with the column whose type
   * it holds. Without a plan, a RETURNING row: every column under its
   * own name. With one: each projected column under its output key,
   * then every column name the projection returned no column under,
   * which keeps the by-name decode of an aggregate aliased to its
   * column. */
  private __decodeKeys(plan?: ProjectionPlan): Array<[string, string]> {
    const names = Object.keys(this._compiled.def.columns);
    if (plan === undefined) return names.map((name) => [name, name]);
    const at = this._compiled.key.length + 1;
    const keys = [...plan.aliasMap].map(([key, fqn]): [string, string] => [
      key,
      fqn.slice(at),
    ]);
    for (const name of names) {
      if (!plan.aliasMap.has(name)) keys.push([name, name]);
    }
    return keys;
  }

  /** Decode a raw driver value back to `Date` for every top-level
   * DATE_TYPES column that came back as a string — SQLite has no
   * native date/time storage class, so it returns the ISO string norm
   * wrote on `.encrypt()`-less columns, unlike Postgres/MariaDB/Mongo
   * (already real `Date` objects; this is a no-op there) and unlike an
   * `.encrypt()`ed date column (its type is restored by `decryptCell`
   * in crypto.ts, which is why encrypted columns are skipped here —
   * running this first would try to parse ciphertext as a date, and
   * with `decrypt: false` the ciphertext must survive untouched). Only
   * top-level row columns; relation values are decoded by
   * {@linkcode _decodeRelationColumns}. On SQLite, a zone-less
   * `YYYY-MM-DD HH:MM:SS` value is read as UTC, which is what SQLite's
   * date functions produce. Where norm stores the day itself (SQLite,
   * Mongo), a `DATE` value is reduced to UTC midnight — rows written
   * before that rule kept the full instant. A `TIME` value becomes its
   * `HH:MM:SS` string on every engine. With a read's `plan`, a column
   * is decoded under the key the projection returned it as. */
  protected _decodeDateColumns(rows: Row[], plan?: ProjectionPlan): void {
    if (rows.length === 0) return;
    const c = this._compiled;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    const dialect = this._executor.capabilities.dialect;
    const sqlite = dialect === 'sqlite';
    const storesDays = sqlite || dialect === 'mongo';
    for (const [key, col] of this.__decodeKeys(plan)) {
      const spec = specs[col]!;
      if (c.localEncrypted.has(col)) continue;
      if (spec.type === 'TIME') {
        for (const row of rows) {
          if (row[key] != null) row[key] = readTimeOfDay(row[key]);
        }
        continue;
      }
      if (!DATE_TYPES.has(spec.type)) continue;
      const day = storesDays && spec.type === 'DATE';
      for (const row of rows) {
        let v = row[key];
        if (typeof v === 'string') {
          v = new Date(
            sqlite && SQLITE_ZONELESS_DATETIME.test(v)
              ? `${v.replace(' ', 'T')}Z`
              : v,
          );
        }
        if (day && v instanceof Date && !Number.isNaN(v.getTime())) {
          v = utcDay(v);
        }
        if (v !== row[key]) row[key] = v;
      }
    }
  }

  /** `DATE` columns norm stores as the UTC day itself — every
   * non-encrypted one on SQLite and Mongo, which have no day type.
   * Postgres and MariaDB reduce the value to a day themselves; an
   * encrypted column's day is reduced by `canonicalizePlain`. */
  protected _storedDayColumns(): string[] {
    const dialect = this._executor.capabilities.dialect;
    if (dialect !== 'sqlite' && dialect !== 'mongo') return [];
    const c = this._compiled;
    return Object.entries(c.def.columns as Record<string, ColumnSpec>)
      .filter(([key, spec]) =>
        spec.type === 'DATE' && !c.localEncrypted.has(key)
      )
      .map(([key]) => key);
  }

  /** Parse every top-level `JSON` / `JSONB` column that came back as its
   * stored TEXT — SQLite (and its wire-compatible aliases, Turso and D1)
   * has no JSON storage class and returns what norm wrote, while
   * Postgres/Mongo return the parsed value. Gated on the sqlite dialect:
   * elsewhere a string IS the value (a JSON column holding `"abc"` comes
   * back as `abc` from Postgres), and parsing it again would be wrong.
   * Encrypted columns are skipped for the same reason as dates — their
   * type is restored by `decryptCell`. A value that does not parse is left
   * as stored rather than failing the read. With a read's `plan`, a
   * column is decoded under the key the projection returned it as. */
  protected _decodeJsonColumns(rows: Row[], plan?: ProjectionPlan): void {
    if (rows.length === 0) return;
    if (this._executor.capabilities.dialect !== 'sqlite') return;
    const c = this._compiled;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    for (const [key, col] of this.__decodeKeys(plan)) {
      const spec = specs[col]!;
      if (
        (spec.type !== 'JSON' && spec.type !== 'JSONB') ||
        c.localEncrypted.has(col)
      ) continue;
      for (const row of rows) {
        const v = row[key];
        if (typeof v !== 'string') continue;
        try {
          row[key] = JSON.parse(v);
        } catch {
          // Not JSON text (written outside norm) — keep the stored value.
        }
      }
    }
  }

  /** Restore the declared JS type of every top-level `BIGINT`,
   * `BOOLEAN`, `BIT`, `DECIMAL` / `NUMERIC` and binary column the driver
   * returned as something else. A binary column: MongoDB returns a BSON
   * `Binary`. DECIMAL / NUMERIC: Postgres returns the decimal text. BIGINT
   * (incl. `simpleId` / bigint enums): SQLite reads integers within
   * ±(2^53 − 1) as `number`, Mongo promotes int64 to `number` when safe
   * and hands back a BSON `Long` beyond, and a string of digits is a
   * BIGINT from a driver without native bigint. BOOLEAN: SQLite and
   * MariaDB store it as an integer and return `0`/`1`. BIT: MariaDB
   * returns `true`/`false`. Postgres and Mongo already return the
   * declared BIGINT and BOOLEAN (no-op). Encrypted columns
   * are skipped — `decryptCell` restores them. With a read's `plan`, a
   * column is decoded under the key the projection returned it as. */
  protected _decodeScalarColumns(rows: Row[], plan?: ProjectionPlan): void {
    if (rows.length === 0) return;
    const c = this._compiled;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    for (const [key, col] of this.__decodeKeys(plan)) {
      const spec = specs[col]!;
      if (c.localEncrypted.has(col)) continue;
      const decode = spec.type === 'BIGINT'
        ? toBigint
        : spec.type === 'BOOLEAN'
        ? toBoolean
        : spec.type === 'BIT'
        ? bitNumber
        : BINARY_TYPES.has(spec.type)
        ? toBytes
        : DECIMAL_TYPES.has(spec.type)
        ? toNumber
        : undefined;
      if (decode === undefined) continue;
      // Only keys the row carries — a projection that left the column out
      // must not grow a `key: undefined` entry.
      for (const row of rows) {
        if (Object.hasOwn(row, key)) row[key] = decode(row[key]);
      }
    }
  }

  /** Best-effort primary key of a read row, for a `decryptError` event /
   * `NormCryptoError`. A projection may omit the pk (→ `undefined`); the
   * pk is never encrypted, so it is safe to surface. */
  private __rowPk(row: Row): unknown {
    const pks = (this._compiled.def as { primaryKeys?: readonly string[] })
      .primaryKeys ?? [];
    if (pks.length === 0) return undefined;
    if (pks.length === 1) return row[pks[0]!];
    const out: Record<string, unknown> = {};
    for (const k of pks) out[k] = row[k];
    return out;
  }

  /** Decrypt + decode ONE cell, honouring `onDecryptFailure` — delegates
   * to the shared {@link decryptCell} kernel (same policy path as
   * `Norm.query()`). */
  private async __decryptCell(
    value: string,
    logicalType: string,
    column: string,
    pk: unknown,
  ): Promise<unknown> {
    return await decryptCell(
      this._runtime,
      this._compiled.key,
      this._requireSecret(),
      value,
      logicalType,
      column,
      pk,
    );
  }

  /** Decrypt every encrypted cell in a read, local and joined, in
   * place. Failures follow the instance's `onDecryptFailure` policy.
   * @internal */
  protected async _decryptRead(
    rows: Row[],
    plan: ProjectionPlan,
  ): Promise<void> {
    const runtime = this._runtime;
    if (runtime.encryptedFqn.size === 0) return;
    // Precompute the ENCRYPTED subset ONCE (mirrors the target-hoist in
    // _applyAfterReadTransforms): the full aliasMap / columnFqns are
    // walked per row otherwise, with an encryptedFqn lookup per column.
    const localTargets: Array<[string, string]> = []; // [outputKey, type]
    for (const [outputKey, fqn] of plan.aliasMap) {
      const logicalType = runtime.encryptedFqn.get(fqn);
      if (logicalType !== undefined) {
        localTargets.push([outputKey, logicalType]);
      }
    }
    const relTargets: Array<
      { outputKey: string; cols: Array<[string, string]> }
    > = [];
    for (const rel of plan.relations) {
      const cols: Array<[string, string]> = []; // [innerKey, type]
      for (const [innerKey, innerFqn] of Object.entries(rel.columnFqns)) {
        const innerType = runtime.encryptedFqn.get(innerFqn);
        if (innerType !== undefined) cols.push([innerKey, innerType]);
      }
      if (cols.length > 0) relTargets.push({ outputKey: rel.outputKey, cols });
    }
    if (localTargets.length === 0 && relTargets.length === 0) return;
    for (const row of rows) {
      const pk = this.__rowPk(row);
      for (const [outputKey, logicalType] of localTargets) {
        const value = row[outputKey];
        if (value === null || value === undefined) continue;
        if (typeof value !== 'string') continue;
        row[outputKey] = await this.__decryptCell(
          value,
          logicalType,
          outputKey,
          pk,
        );
      }
      for (const rt of relTargets) {
        const val = row[rt.outputKey];
        if (val === null || val === undefined) continue;
        const arr = Array.isArray(val) ? val : [val];
        for (const item of arr) {
          if (item === null || typeof item !== 'object') continue;
          const obj = item as Row;
          for (const [innerKey, innerType] of rt.cols) {
            const v = obj[innerKey];
            if (v === null || v === undefined) continue;
            if (typeof v !== 'string') continue;
            obj[innerKey] = await this.__decryptCell(
              v,
              innerType,
              `${rt.outputKey}.${innerKey}`,
              pk,
            );
          }
        }
      }
    }
  }

  /** Drop all-null LEFT-JOIN placeholders; unwrap belongsTo/hasOne to
   * object-or-null, the candidate lowest by primary key when several
   * matched; keep hasMany as arrays. A matched row is never all-null:
   * it carries a key the plan fetched for this, stripped here. */
  protected _unwrapRelations(rows: Row[], plan: ProjectionPlan): void {
    for (const row of rows) {
      for (const rel of plan.relations) {
        const val = row[rel.outputKey];
        if (val === null || val === undefined) {
          row[rel.outputKey] = rel.cardinality === 'hasMany' ? [] : null;
          continue;
        }
        const arr = Array.isArray(val) ? val : [val];
        const by = rel.pickBy;
        const filtered: Row[] = [];
        for (const item of arr) {
          if (item === null || item === undefined) continue;
          if (typeof item !== 'object') {
            filtered.push(item as unknown as Row);
            continue;
          }
          const obj = item as Row;
          const keys = Object.keys(obj);
          if (keys.length === 0) continue;
          if (keys.every((k) => obj[k] === null)) continue;
          filtered.push(obj);
        }
        if (by !== undefined && filtered.length > 1) {
          filtered.sort((a, b) => {
            for (const key of by) {
              const order = comparePick(a[key], b[key]);
              if (order !== 0) return order;
            }
            return 0;
          });
        }
        const kept = rel.cardinality === 'hasMany'
          ? filtered
          : filtered.slice(0, 1);
        for (const item of kept) {
          if (typeof item !== 'object') continue;
          for (const key of rel.strip) delete item[key];
        }
        row[rel.outputKey] = rel.cardinality === 'hasMany'
          ? kept
          : kept[0] ?? null;
      }
    }
  }

  /** afterRead COLUMN transforms on result rows, honoring projection
   * renames. Encrypted columns skipped when decryption was opted out. */
  protected _applyAfterReadTransforms(
    rows: Row[],
    plan: ProjectionPlan,
    decrypted: boolean,
  ): void {
    const c = this._compiled;
    if (c.afterRead.size === 0) return;
    const prefix = `${c.key}.`;
    const targets: Array<[string, (v: unknown) => unknown]> = [];
    for (const [outputKey, fqn] of plan.aliasMap) {
      if (!fqn.startsWith(prefix)) continue;
      const col = fqn.slice(prefix.length);
      if (!decrypted && c.localEncrypted.has(col)) continue;
      const fn = c.afterRead.get(col);
      if (fn !== undefined) targets.push([outputKey, fn]);
    }
    if (targets.length === 0) return;
    for (const row of rows) {
      for (const [key, fn] of targets) {
        const v = row[key];
        if (v === null || v === undefined) continue;
        row[key] = fn(v);
      }
    }
  }

  /** Apply a compiled entity's DEFAULT-shape masks to plain row
   * objects — the ONE kernel behind relation rows and RETURNING rows
   * (base rows go through the rename-capable plan.masks path in
   * {@linkcode _applyMasks}, which adds two-phase read protection).
   * Encrypted sources are skipped when the read is undecrypted; null
   * and undefined sources propagate as null. */
  protected _applyEntityMasks(
    c: CompiledEntity,
    rows: Row[],
    decrypted: boolean,
  ): void {
    if (c.maskedProjected.length === 0) return;
    for (const row of rows) {
      for (const m of c.maskedProjected) {
        const { source, fn } = c.masks.get(m)!;
        if (c.localEncrypted.has(source) && !decrypted) continue;
        const v = row[source];
        row[m] = v === null || v === undefined ? null : fn(v);
      }
    }
  }

  /** The last steps of a read, run on fresh rows and on cached rows
   * alike: virtual masks (then the strip of sources fetched only to feed
   * one), afterRead column transforms, the afterRead row hook. */
  private async __finishRead(
    rows: Row[],
    plan: ProjectionPlan,
    decrypt: boolean,
  ): Promise<void> {
    this._applyMasks(rows, plan, decrypt);
    this._applyAfterReadTransforms(rows, plan, decrypt);
    await this._runAfterReadHook(rows);
  }

  /** Compute the plan's virtual masks onto base rows and drop sources
   * that were fetched only to feed one. Two-phase (read all sources,
   * then assign) so a mask renamed onto a source key cannot feed later
   * masks its own output.
   * @internal */
  protected _applyMasks(
    rows: Row[],
    plan: ProjectionPlan,
    decrypted: boolean,
  ): void {
    if (plan.masks.length > 0) {
      const outputs = new Set(plan.masks.map((m) => m.outputKey));
      const strips = new Set<string>();
      for (const row of rows) {
        // Two-phase: read EVERY source before assigning ANY output —
        // a mask renamed onto a source key must not feed later masks
        // its own result.
        const sources = plan.masks.map((m) => row[m.sourceOut]);
        for (let i = 0; i < plan.masks.length; i++) {
          const m = plan.masks[i]!;
          if (m.sourceEncrypted && !decrypted) continue; // never ciphertext
          const v = sources[i];
          row[m.outputKey] = v === null || v === undefined ? null : m.fn(v);
        }
      }
      for (const m of plan.masks) {
        // A strip must never delete a key some mask just produced.
        if (m.strip && !outputs.has(m.sourceOut)) strips.add(m.sourceOut);
      }
      if (strips.size > 0) {
        for (const row of rows) {
          for (const s of strips) delete row[s];
        }
      }
    }
    if (plan.anchorStrips.length > 0) {
      for (const row of rows) {
        for (const s of plan.anchorStrips) delete row[s];
      }
    }
    for (const rel of plan.relations) {
      if (!rel.whole) continue; // sub-projections reject masks
      const target = this._runtime.compiled.get(rel.targetKey);
      if (target === undefined || target.maskedProjected.length === 0) {
        continue;
      }
      const stripSrcs: string[] = [];
      for (const m of target.maskedProjected) {
        const src = target.masks.get(m)!.source;
        if (!target.projectedColumns.includes(src)) stripSrcs.push(src);
      }
      for (const row of rows) {
        const val = row[rel.outputKey];
        if (val === null || val === undefined) continue;
        const items = (Array.isArray(val) ? val : [val]).filter(
          (item): item is Row => item !== null && typeof item === 'object',
        );
        this._applyEntityMasks(target, items, decrypted);
        for (const obj of items) {
          for (const s of stripSrcs) delete obj[s];
        }
      }
    }
  }

  /** afterRead ROW hook per row (replacement or in-place mutation). */
  protected async _runAfterReadHook(rows: Row[]): Promise<void> {
    const hook = (this._compiled.hooks as { afterRead?: unknown })?.afterRead;
    if (typeof hook !== 'function') return;
    for (let i = 0; i < rows.length; i++) {
      const replacement = await this._runHook(
        'afterRead',
        () => (hook as (row: Row) => Row | void)(rows[i]!),
      );
      if (replacement !== undefined) rows[i] = replacement as Row;
    }
  }

  /** Decrypt encrypted keys on FLAT rows (RETURNING / hash lookups). */
  protected async _decryptRows(rows: Row[]): Promise<Row[]> {
    const c = this._compiled;
    if (c.localEncrypted.size === 0) return rows;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    for (const row of rows) {
      const pk = this.__rowPk(row);
      for (const key of c.localEncrypted) {
        const value = row[key];
        if (value === null || value === undefined) continue;
        if (typeof value !== 'string') continue;
        row[key] = await this.__decryptCell(value, specs[key]!.type, key, pk);
      }
    }
    return rows;
  }

  /** Resolve the encryption secret or throw a typed error. */
  protected _requireSecret(): string {
    const secret = this._runtime.crypto.secret;
    if (secret === undefined) {
      throw new NormCryptoError({
        entity: this._compiled.key,
        reason: 'missing-secret',
        operation: 'decrypt',
        code: 'MISSING_SECRET',
      });
    }
    return secret;
  }

  /** Emit the metadata-only `call` event on the shared runtime bus.
   * `id` is the SAME ULID returned in the operation's envelope, so
   * event-bus logs correlate 1:1 with caller-held results. */
  protected _emitCall(
    op: string,
    timeMs: number,
    isSlow: boolean,
    id: string,
  ): void {
    this._runtime.emit('call', this._compiled.key, op, timeMs, isSlow, id);
  }

  /** Run a hook callback, wrapping any throw as NormHookError. */
  protected async _runHook<T>(
    hook: 'beforeInsert' | 'beforeUpdate' | 'beforeDelete' | 'afterRead',
    fn: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await fn();
    } catch (cause) {
      throw new NormHookError(
        { model: this._compiled.key, hook },
        cause instanceof Error ? cause : new Error(String(cause)),
      );
    }
  }
}

// =============================================================================
// Repo — the full DML surface (TABLE entities)
// =============================================================================

/**
 * Full read/write accessor for a TABLE entity — everything on
 * {@link ReadRepo} plus `insert` / `update` / `delete` / `upsert` /
 * `truncate` and their `*ByPK` variants. Writes run the generated
 * Guardian (validation), column transforms, and encryption before any
 * SQL. Obtained from `db.repo(key)`.
 */
export class Repo<
  R,
  Self extends keyof R & string,
  D extends AnyTableDef = Extract<R[Self], AnyTableDef>,
  /** Type-level scope: union of scoped column names, relaxing those
   * columns in `insert()`. `never` = unscoped. Runtime unaffected. */
  Scope extends string = never,
> extends ReadRepo<R, Self, D> {
  /** Fetch one row by primary key (composite keys: all columns). */
  public getByPK(
    pk: PrimaryKeyOf<D>,
    options?: {
      decrypt?: boolean;
      noCache?: boolean;
      nullSafe?: FindOptions['nullSafe'];
    },
  ): Promise<NormResult<DefaultRowOf<R, Self> | null>>;
  /** Fetch one row by primary key under an explicit projection. */
  public getByPK<
    const P extends ProjectionInput & ValidProjection<R, Self, P>,
  >(
    pk: PrimaryKeyOf<D>,
    options: {
      project: P;
      decrypt?: boolean;
      noCache?: boolean;
      nullSafe?: FindOptions['nullSafe'];
    },
  ): Promise<NormResult<ProjectedRowOf<R, Self, P> | null>>;
  /**
   * @throws {@link NormQueryError} Propagated from {@link find} — e.g. an
   *   illegal projection or a scoped handle's guard violation.
   */
  public async getByPK(
    pk: PrimaryKeyOf<D>,
    options: {
      project?: ProjectionInput;
      decrypt?: boolean;
      noCache?: boolean;
      nullSafe?: FindOptions['nullSafe'];
    } = {},
    // deno-lint-ignore no-explicit-any
  ): Promise<NormResult<any>> {
    const r = await (this.find as (
      f?: QueryFilter,
      o?: FindOptions,
    ) => Promise<NormResult<Row[]>>)(this._pkWhere(pk as Row), {
      limit: 1,
      decrypt: options.decrypt,
      project: options.project,
      noCache: options.noCache,
      nullSafe: options.nullSafe,
    });
    const row = r.data[0] ?? null;
    const out: NormResult<Row | null> = {
      ...r,
      data: row,
      count: row === null ? 0 : 1,
    };
    // deno-lint-ignore no-explicit-any
    return out as any;
  }

  /**
   * Read the matching rows and hold them: until the transaction ends, no
   * other transaction can change or delete them. Read a row this way when
   * what you write depends on what you read.
   *
   * Only inside `db.transaction()`. Reads as {@link find} does, scope,
   * decryption, masks and hooks included, with these differences: the
   * filter is required and may not be empty, every matching row comes
   * back unless `limit` is set, the rows come by primary key unless
   * `orderBy` says otherwise, and only this table is read, so no relation
   * is added or accepted.
   *
   * When nothing matches it returns `data: []` with `count: 0` and does
   * not throw. No row is held then, so another transaction can still
   * insert such a row.
   *
   * Postgres, MariaDB and MySQL lock the rows. SQLite has no row locks:
   * the transaction takes the write lock of the whole database, so call
   * this before its other reads.
   *
   * @param filter - Own columns only, at least one.
   * @throws {@link NormUnsupportedError} On an engine without transactions.
   * @throws {@link NormQueryError} Outside a transaction
   *   (`TRANSACTION_REQUIRED`), without a filter or with one that reads a
   *   relation (`INVALID_FILTER`), with an option it does not take
   *   (`INVALID_OPTION`), with a relation in `project` or `orderBy`
   *   (`INVALID_PROJECTION`), and as {@link find} throws it.
   * @throws {@link EngineError} `DEADLOCK` when two transactions wait for
   *   each other's rows: run the transaction again.
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when the
   *   filter or ordering names a local column the entity does not have.
   * @example
   * ```ts
   * import { Column, Entity, type Norm, Schema } from '@tundralibs/norm';
   *
   * const Payouts = Entity('payouts', {
   *   id: Column.integer(),
   *   status: Column.text(),
   * }, { pk: ['id'] });
   * declare const norm: Norm;
   * const db = norm.use(Schema('App', { Payouts }));
   * await db.transaction(async (tx) => {
   *   const payouts = tx.repo('Payouts');
   *   const { data } = await payouts.findAndLock({ '@id': 42 });
   *   if (data[0]?.status !== 'pending') return;
   *   await payouts.updateByPK({ status: 'sent' }, { id: 42 });
   * }, { timeout: 10 });
   * ```
   * @since 1.19.0
   */
  public findAndLock(
    filter: OwnFilterOf<D>,
    options?: FindAndLockOptions<D> & { project?: never },
  ): Promise<NormResult<ReadRowOf<D>[]>>;
  /** Explicit projection of own columns and masks: the row type is
   * derived from the literal, renames included. */
  public findAndLock<
    const P extends ProjectionInput & ValidOwnProjection<D, P>,
  >(
    filter: OwnFilterOf<D>,
    options: FindAndLockOptions<D> & { project: P },
  ): Promise<NormResult<ProjectedRowOf<R, Self, P>[]>>;
  /** A projection whose keys are only known at run time, typed loosely. */
  public findAndLock<P extends ProjectionInput & RuntimeProjection<P>>(
    filter: OwnFilterOf<D>,
    options: FindAndLockOptions<D> & { project: P },
  ): Promise<NormResult<Record<string, unknown>[]>>;
  public async findAndLock(
    filter: OwnFilterOf<D>,
    options: FindAndLockOptions<D> = {},
  ): Promise<NormResult<Row[]>> {
    const c = this._compiled;
    const entity = c.key;
    const call = `${entity}.findAndLock()`;
    const { transactions, dialect } = this._executor.capabilities;
    if (!transactions) {
      throw new NormUnsupportedError({
        feature: `${call}: a lock lasts until its transaction ends, and ` +
          `this engine has no transactions`,
        dialect,
      });
    }
    if (this._txId === undefined) {
      throw new NormQueryError(
        `${call} works only inside a transaction, since the lock ends with ` +
          `it: call it on the handle db.transaction() gives its callback.`,
        { entity, code: 'TRANSACTION_REQUIRED' },
      );
    }
    for (const [name, value] of Object.entries(options)) {
      if (value === undefined || LOCK_OPTIONS.includes(name)) continue;
      throw new NormQueryError(
        `${call} does not take '${name}', only ${LOCK_OPTIONS.join(', ')}.`,
        { entity, subject: name, code: 'INVALID_OPTION' },
      );
    }
    if (Object.keys(Object(filter)).length === 0) {
      throw new NormQueryError(
        `${call} needs a filter: without one it would lock the whole table.`,
        { entity, code: 'INVALID_FILTER' },
      );
    }
    assertOwnColumns(c, this._runtime, 'findAndLock', filter);
    const ownOnly = (alias: string, code: NormErrorCode) =>
      new NormQueryError(
        `${call} reads and locks rows of '${entity}' only, not of its ` +
          `relation '${alias}': read that with find().`,
        { entity, subject: alias, code },
      );
    const relations = [
      ...Object.keys((c.def as TableDefinition).foreignKeys ?? {}),
      ...this._runtime.reverseMap.get(entity)?.keys() ?? [],
    ];
    walkJoinRefs(filter, (alias, col) => {
      if (this._namesRelationColumn(alias, col)) {
        throw ownOnly(alias, 'INVALID_FILTER');
      }
    });
    walkJoinRefs(options.orderBy, (alias) => {
      if (relations.includes(alias)) throw ownOnly(alias, 'INVALID_PROJECTION');
    });
    for (const key of Object.keys(options.project ?? {})) {
      const name = key.slice(1);
      if (relations.includes(name)) throw ownOnly(name, 'INVALID_PROJECTION');
    }
    return await this._read(
      filter as FilterOf<R, Self>,
      options as FindOptions,
      true,
    );
  }

  /**
   * The entity's insert/update Guardians — the same generated,
   * write-scope-respecting validators {@link insert}/{@link update} run
   * every payload through. Reach for these to validate a payload (an
   * API request body, say) BEFORE it reaches the database: one source
   * of truth, no risk of drifting from what the repo itself enforces.
   *
   * Both are `.strict()` — an unknown or out-of-scope key (one
   * `disableInsert`/`disableUpdate`'d by the entity's `insert`/`update`
   * pick-list, e.g. a hash sibling or a column outside a write scope)
   * is a loud error, never a silent drop. `insert` requires every
   * non-nullable, non-defaulted column; `update` makes every column
   * optional — a partial payload is the point of a PATCH-style update.
   *
   * Neither one runs encryption, hashing, masks, hooks, or DB-side
   * expression defaults — those are norm's write pipeline, not the
   * Guardian layer. Parsing here does not write anything; still call
   * {@link insert}/{@link update} to actually persist the row.
   *
   * @example
   * ```typescript ignore
   * // Validate an incoming API body against the same rules insert() uses,
   * // before it ever reaches norm — e.g. inside an HTTP handler.
   * const { insert } = db.repo('Users').guardians;
   * const [err, value] = insert.safeParse(requestBody);
   * if (err) return res.status(400).json({ message: err.message });
   * await db.repo('Users').insert(value);
   * ```
   *
   * @example
   * ```typescript ignore
   * // update's shape is a partial — every column optional, no default
   * // filling other than defaultOnUpdate columns.
   * const { update } = db.repo('Users').guardians;
   * update.parse({ displayName: 'New name' }); // fine — a partial patch
   * update.parse({ nope: 1 }); // throws — unknown key, .strict()
   * ```
   *
   * @example
   * ```typescript ignore
   * // The parsed value already carries insert()'s declared JS defaults —
   * // useful to preview what a row would look like without writing it.
   * const { insert } = db.repo('Users').guardians;
   * insert.parse({ email: 'a@b.c' }).createdAt; // filled by the column default
   * ```
   */
  public get guardians(): {
    readonly insert: ObjectGuardian<InsertOf<D>>;
    readonly update: ObjectGuardian<UpdateOf<D>>;
  } {
    const g = this._compiled.guardians!;
    return g as unknown as {
      readonly insert: ObjectGuardian<InsertOf<D>>;
      readonly update: ObjectGuardian<UpdateOf<D>>;
    };
  }

  /**
   * Insert one row or a batch; returns the inserted rows (decrypted,
   * with defaults/hooks applied and hidden columns stripped). Values
   * are validated, transformed, and encrypted before the SQL runs. On
   * a scoped handle, scoped columns are auto-filled and may be
   * omitted.
   *
   * @param data - One row, or an array for a batch insert.
   * @param opts - `decrypt: false` leaves ciphertext in the result.
   * @throws {@link NormQueryError} If `data` is an empty array
   *   (`EMPTY_PAYLOAD`), or a payload value contradicts the active
   *   `db.scope(...)` (`SCOPE_VIOLATION`).
   * @throws {@link NormValidationError} If a value fails its column rules,
   *   or a NOT NULL column outside the insert pick-list has no value.
   *
   * @example
   * ```typescript ignore
   * const r = await db.repo('Users').insert({ email: 'a@b.c', name: 'A' });
   * r.data[0].id; // generated
   * ```
   */
  public async insert(
    data:
      | ScopedInsertOf<D, Scope>
      | ReadonlyArray<ScopedInsertOf<D, Scope>>,
    opts: { decrypt?: boolean } = {},
  ): Promise<NormResult<ReadRowOf<D>[]>> {
    const id = ulid();
    const isBatch = Array.isArray(data);
    const callerRows = isBatch ? [...(data as Row[])] : [data as Row];
    const scopeApplied = this._scopeForOp();
    const c = this._compiled;
    if (callerRows.length === 0) {
      throw new NormQueryError(`${c.key}.insert() was given no rows.`, {
        entity: c.key,
        code: 'EMPTY_PAYLOAD',
      });
    }
    // Temporal: a caller MAY supply `EffectiveFrom` to date/schedule the
    // new version. It is a norm-managed column the guardian ignores, so
    // pull the raw value out (on a copy — never mutate the caller's
    // object) BEFORE validation, and drive the supersede's cutover with it.
    let suppliedFroms: unknown[] | undefined;
    // The primary-key columns each row names, checked against a version
    // it replaces.
    let suppliedPks: Array<readonly string[]> | undefined;
    if (c.temporal !== undefined) {
      const fromCol = c.temporal.from;
      suppliedFroms = callerRows.map((r) => r[fromCol]);
      suppliedPks = callerRows.map((r) =>
        pkColsOf(c).filter((col) => r[col] !== undefined)
      );
      for (let i = 0; i < callerRows.length; i++) {
        if (fromCol in (callerRows[i] as Row)) {
          const copy = { ...callerRows[i] };
          delete copy[fromCol];
          callerRows[i] = copy;
        }
      }
    }
    // Scope: a scoped insert must land IN the scope. Reject a payload
    // that contradicts the scope; auto-fill the value so callers
    // can't forget the tenant key. Insertable scope columns are set
    // PRE-validation (they flow through beforeWrite + WIN over the
    // column default); norm-owned ones are injected post-validation.
    if (scopeApplied !== null) {
      for (const row of callerRows) {
        for (const [col, value] of scopeApplied) {
          if (col in row && row[col] !== value) {
            throw new NormQueryError(
              `${c.key}.insert(): '${col}' is scope-bound to ` +
                `${JSON.stringify(value)} — a scoped insert cannot write ` +
                `a row into a different scope.`,
              { entity: c.key, subject: col, code: 'SCOPE_VIOLATION' },
            );
          }
          if (c.insertableColumns.has(col)) row[col] = value;
        }
      }
    }
    const rows = await this.__writeRows(callerRows, isBatch, 'insert');
    // Norm-owned (non-insertable) scope columns: inject post-validation,
    // routed through __encryptRow so an encrypted (.encrypt()/.hash())
    // scope column is stored as ciphertext WITH its digest sibling. A raw
    // assignment here would write the scope value as plaintext-at-rest and
    // leave the `<col>_hash` sibling NULL, so every scoped read (which
    // rewrites the scope to digest equality on that sibling) would then
    // silently miss the row it just wrote.
    if (scopeApplied !== null) {
      for (const row of rows) {
        const inject: Row = {};
        for (const [col, value] of scopeApplied) {
          if (!c.insertableColumns.has(col)) inject[col] = value;
        }
        if (Object.keys(inject).length > 0) {
          Object.assign(row, await this.__encryptRow(inject));
        }
      }
    }
    // Temporal entity: an insert SUPERSEDES the current version rather
    // than appending a plain row (close-current + insert-new, atomic).
    if (c.temporal !== undefined) {
      return await this.__temporalSupersede(
        rows,
        suppliedFroms ?? [],
        suppliedPks ?? [],
        id,
        scopeApplied,
        opts.decrypt !== false,
      );
    }
    const q = {
      type: 'INSERT',
      ...this._irBase(),
      columns: this._compiled.columnNames,
      data: rows as never,
    } as Query<'INSERT'>;
    let res: { data: Row[]; time: number; isSlow: boolean };
    if (c.audit !== undefined) {
      res = await this._withTx(async (txId) => {
        const r = await this._executor.execute<Row>(q, txId);
        let time = r.time;
        let isSlow = r.isSlow;
        for (const row of r.data) {
          const m = await this._auditMirror(this._pkValuesOf(row), row, txId);
          time += m.time;
          isSlow ||= m.isSlow;
        }
        return { data: r.data, time, isSlow };
      });
    } else {
      res = await this._executor.execute<Row>(q);
    }
    this._emitCall('INSERT', res.time, res.isSlow, id);
    await this._invalidateCache();
    const returned = await this.__finishReturning(
      res.data,
      opts.decrypt !== false,
    );
    return makeResult<ReadRowOf<D>[]>({
      id,
      op: 'INSERT',
      txId: this._txId,
      count: returned.length,
      time: res.time,
      isSlow: res.isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
      data: returned,
    });
  }

  /**
   * Run `fn` inside a transaction when the executor supports one and
   * this repo is not already tx-scoped; otherwise run it directly
   * (already atomic via the enclosing transaction, or best-effort on a
   * no-transaction engine). Used ONLY for audited writes — a write on a
   * non-audited entity never pays for a transaction it doesn't need.
   */
  private async _withTx<T>(
    fn: (txId: string | undefined) => Promise<T>,
  ): Promise<T> {
    if (this._executor.capabilities.transactions && this._txId === undefined) {
      return await this._executor.transaction((session) => fn(session.id));
    }
    return await fn(this._txId);
  }

  /** This entity's primary-key columns, picked off an already-fetched
   * row (raw or decrypted — pk columns are never encrypted, so either
   * form carries the same value). */
  private _pkValuesOf(row: Row): Row {
    const out: Row = {};
    for (
      const col of (this._compiled.def as { primaryKeys: readonly string[] })
        .primaryKeys
    ) {
      out[col] = row[col];
    }
    return out;
  }

  /**
   * Mirror one write into this entity's audit replica, keyed by the
   * SOURCE's primary key: close the version currently open for
   * `keyValues` (a no-op UPDATE when none is open — covers the
   * first-ever version for that key) and, when `newRow` is given, open
   * a new one populated from it. `newRow === undefined` is the DELETE
   * case: close only, no successor — a closed version with no successor
   * unambiguously means the source row was deleted, so no separate
   * op-type column is needed to record that. The cutover is always
   * "now" (the monotonic supersede clock) — unlike a temporal table,
   * audit never accepts a caller-supplied `EffectiveFrom`; nothing ever
   * calls this from outside a `Repo` write path. Runs with the caller's
   * `txId` (or autocommit outside one) — the caller decides atomicity
   * via {@link _withTx}.
   */
  private async _auditMirror(
    keyValues: Row,
    newRow: Row | undefined,
    txId: string | undefined,
    source: CompiledEntity = this._compiled,
  ): Promise<{ time: number; isSlow: boolean }> {
    const replica = this._runtime.compiled.get(source.audit!.replicaKey)!;
    const t = replica.temporal!;
    const cutover = new Date(nextTemporalCutover());
    let time = 0;
    let isSlow = false;
    const base = {
      table: replica.def.name,
      ...((replica.def as { dbSchema?: string }).dbSchema !== undefined
        ? { schema: (replica.def as { dbSchema?: string }).dbSchema }
        : {}),
    };
    const keyWhere: Row = { [`@${t.to}`]: t.sentinel };
    for (const [col, v] of Object.entries(keyValues)) {
      keyWhere[`@${col}`] = asData(v);
    }
    const closeQ = {
      type: 'UPDATE',
      ...base,
      columns: replica.columnNames,
      data: { [t.to]: cutover } as never,
      where: keyWhere,
    } as Query<'UPDATE'>;
    const cres = await this._executor.execute<Row>(closeQ, txId);
    time += cres.time;
    isSlow ||= cres.isSlow;
    if (newRow === undefined) return { time, isSlow };
    // Pick only the replica's OWN declared columns out of `newRow` — a
    // raw row straight from the driver can carry engine-internal extras
    // the replica never declared (e.g. MongoDB's own `_id` alongside
    // norm's columns), which the translator rejects outright.
    const merged: Row = { ...keyValues, ...newRow };
    const insertRow: Row = { [t.from]: cutover, [t.to]: t.sentinel };
    for (const col of replica.columnNames) {
      if (col in merged) insertRow[col] = merged[col];
    }
    for (const [col, d] of replica.postInsertDefaults) {
      if (insertRow[col] !== undefined) continue;
      insertRow[col] = typeof d === 'function' ? (d as () => unknown)() : d;
    }
    const insQ = {
      type: 'INSERT',
      ...base,
      columns: replica.columnNames,
      data: [insertRow] as never,
    } as Query<'INSERT'>;
    const ires = await this._executor.execute<Row>(insQ, txId);
    time += ires.time;
    isSlow ||= ires.isSlow;
    return { time, isSlow };
  }

  /** Every column of the rows of `e` that match one of `keys`, each a
   * column-to-value map. A key holding a NULL matches nothing and is
   * skipped. */
  private async __rowsByKeys(
    e: CompiledEntity,
    keys: Row[],
    txId: string | undefined,
  ): Promise<Row[]> {
    const usable = keys.filter((k) => Object.values(k).every((v) => v != null));
    const out: Row[] = [];
    for (let i = 0; i < usable.length; i += AUDIT_KEY_CHUNK) {
      const branches = usable.slice(i, i + AUDIT_KEY_CHUNK).map((k) =>
        Object.fromEntries(
          Object.entries(k).map(([col, v]) => [`@${col}`, asData(v)]),
        )
      );
      const res = await this._executor.execute<Row>(
        {
          type: 'SELECT',
          ...irBaseOf(e),
          columns: e.columnNames,
          projection: Object.fromEntries(
            e.columnNames.map((col) => [`@${col}`, true]),
          ),
          where: branches.length === 1 ? branches[0] : { $or: branches },
        } as Query<'SELECT'>,
        txId,
      );
      out.push(...res.data);
    }
    return out;
  }

  /** The foreign keys through which a delete of, or a key update on, a
   * row of `e` makes the database change rows of another table that is
   * audited, or that leads to an audited one. `on` maps a column of `e`
   * to the referencing column; `deep` marks a cascading delete, whose
   * removed rows remove rows in turn. */
  private __auditEdges(
    e: CompiledEntity,
    mode: 'delete' | 'update',
    seen: ReadonlySet<string> = new Set(),
  ): Array<
    { source: CompiledEntity; on: Record<string, string>; deep: boolean }
  > {
    const out = [];
    for (const rel of this._runtime.reverseMap.get(e.key)?.values() ?? []) {
      const source = this._runtime.compiled.get(rel.sourceKey);
      if (source === undefined || source.def.type !== 'TABLE') continue;
      const fk = (source.def as {
        foreignKeys?: Record<string, { onDelete?: string; onUpdate?: string }>;
      }).foreignKeys?.[rel.fkAlias];
      const action = mode === 'delete' ? fk?.onDelete : fk?.onUpdate;
      if (action !== 'CASCADE' && action !== 'SET_NULL') continue;
      const deep = mode === 'delete' && action === 'CASCADE';
      const leads = deep && source.key !== e.key && !seen.has(source.key) &&
        this.__auditEdges(source, mode, new Set([...seen, e.key])).length > 0;
      if (source.audit === undefined && !leads) continue;
      out.push({ source, on: rel.on, deep });
    }
    return out;
  }

  /** Read, before a write to `parents` of this entity, the audited rows
   * the database will change with them through a foreign-key action.
   * @param touched - For an update: the columns it sets. Only a foreign
   *   key on one of them can act. */
  private async __auditDependents(
    parents: Row[],
    mode: 'delete' | 'update',
    txId: string | undefined,
    touched?: readonly string[],
  ): Promise<AuditSnapshot[]> {
    const found = new Map<
      string,
      { e: CompiledEntity; rows: Map<string, Row> }
    >();
    const queue = [{ e: this._compiled, rows: parents }];
    for (
      let level = queue.shift();
      level !== undefined;
      level = queue.shift()
    ) {
      for (const edge of this.__auditEdges(level.e, mode)) {
        const pairs = Object.entries(edge.on);
        if (
          touched !== undefined && !pairs.some(([t]) => touched.includes(t))
        ) {
          continue;
        }
        const rows = await this.__rowsByKeys(
          edge.source,
          level.rows.map((p) =>
            Object.fromEntries(pairs.map(([t, col]) => [col, p[t]]))
          ),
          txId,
        );
        const known = found.get(edge.source.key) ??
          { e: edge.source, rows: new Map<string, Row>() };
        found.set(edge.source.key, known);
        const fresh = rows.filter((r) =>
          !known.rows.has(pkIdOf(edge.source, r))
        );
        for (const r of fresh) known.rows.set(pkIdOf(edge.source, r), r);
        if (edge.deep && fresh.length > 0) {
          queue.push({ e: edge.source, rows: fresh });
        }
      }
    }
    return [...found.values()]
      .filter((f) => f.e.audit !== undefined)
      .map((f) => ({ e: f.e, rows: [...f.rows.values()] }));
  }

  /** After the write: mirror every snapshot row the database removed or
   * changed. A row it left alone is not touched, so an engine that does
   * not act on foreign keys gets no audit version. */
  private async __auditReconcile(
    snapshots: AuditSnapshot[],
    txId: string | undefined,
  ): Promise<void> {
    for (const { e, rows } of snapshots) {
      const pkCols = pkColsOf(e);
      const keyOf = (row: Row) =>
        Object.fromEntries(pkCols.map((col) => [col, row[col]]));
      const now = new Map(
        (await this.__rowsByKeys(e, rows.map(keyOf), txId))
          .map((r) => [pkIdOf(e, r), r]),
      );
      for (const before of rows) {
        const after = now.get(pkIdOf(e, before));
        if (after === undefined) {
          await this._auditMirror(keyOf(before), undefined, txId, e);
        } else if (
          e.columnNames.some((col) => !sameCell(before[col], after[col]))
        ) {
          await this._auditMirror(keyOf(before), after, txId, e);
        }
      }
    }
  }

  /**
   * The effective-dating write primitive: for each already-validated row,
   * SPLIT the version in force at the cutover instant — close it at the
   * cutover and open a new version `[cutover, thatVersion'sEffectiveTo)`.
   * The cutover is a caller-supplied `EffectiveFrom` (validated: not in the
   * past, and strictly after the split version's own start) or a monotonic
   * "now". A plain insert is the same operation with cutover = now, so this
   * one path handles both the common supersede and back/future-dated
   * versions (future-scheduling included). A key with no version in force
   * at the cutover, only scheduled ones, gets a version that ends where the
   * first scheduled one starts. With `replaceScheduled`, a supplied
   * `EffectiveFrom` equal to the start of a version that has not started
   * replaces it in place: that row takes the new row's other columns and
   * keeps its primary key and period. A batch applies its rows in order: a row
   * after the first is planned again inside the run, so it sees the rows
   * before it. Runs in ONE transaction on a
   * transaction-capable engine; best-effort on a no-transaction engine
   * (Mongo / edge HTTP). The `UNIQUE(key…, EffectiveTo)` constraint keeps
   * concurrent supersedes safe.
   */
  private async __temporalSupersede(
    rows: Row[],
    suppliedFroms: unknown[],
    suppliedPks: Array<readonly string[]>,
    id: string,
    scopeApplied: Map<string, unknown> | null,
    decrypt: boolean,
  ): Promise<NormResult<ReadRowOf<D>[]>> {
    const c = this._compiled;
    const t = c.temporal!;
    // The period columns are set as `Date` VALUES (never pre-formatted
    // strings): each dialect's driver renders a Date to its own datetime
    // literal — an ISO-8601 string is rejected by MariaDB and mis-typed
    // by MongoDB.
    const returned: Row[] = [];
    let time = 0;
    let isSlow = false;

    // Per row: resolve the cutover (validated) and the version it splits,
    // so the new version can INHERIT that version's end boundary.
    const plans: Array<{
      row: Row;
      cutover: Date;
      newTo: Date;
      close: boolean;
      scheduled?: Row;
    }> = [];
    for (let i = 0; i < rows.length; i++) {
      const cutover = this.__temporalCutover(suppliedFroms[i]);
      plans.push({
        row: rows[i]!,
        cutover,
        ...await this.__temporalPlan(rows[i]!, cutover),
      });
    }
    // Key and start of every version this call has written: a later row
    // of the batch never replaces one of them.
    const written = new Set<string>();
    const versionId = (row: Row, cutover: Date) =>
      JSON.stringify([...t.key.map((col) => row[col]), cutover.getTime()]);
    // A replaced version keeps these; it takes every other column.
    const kept = new Set([...pkColsOf(c), ...t.key, t.from, t.to]);
    const replacedCols = c.columnNames.filter((col) => !kept.has(col));
    let replaced = false;

    const run = async (txId: string | undefined): Promise<void> => {
      // Reads inside the run must see its own writes.
      const reader = txId === this._txId ? this : new Repo<R, Self, D>(
        this._runtime,
        c,
        bindTx(this._executor, txId!),
        txId,
        this._scope,
      );
      for (const [i, plan] of plans.entries()) {
        const { row, cutover } = plan;
        const { newTo, close, scheduled } = i === 0
          ? plan
          : await reader.__temporalPlan(row, cutover);
        if (scheduled !== undefined) {
          if (written.has(versionId(row, cutover))) {
            throw this.__temporalOverlap(
              'Two rows of one insert() cannot start at the same instant.',
            );
          }
          if (!t.replaceScheduled) {
            throw this.__temporalOverlap(
              `That version has not started: set temporal.replaceScheduled ` +
                `on '${c.key}' to replace it.`,
            );
          }
          // The scheduled version never came into force: it takes the new
          // row's values in place, so rows that reference it stay. A column
          // the new row leaves unset is stored as the insert would: NULL.
          const pks = suppliedPks[i] ?? [];
          const where = await this._mergeScopeWhere(
            await this._prepareWhere({
              ...this.__temporalKeyFilter(row),
              [`@${t.from}`]: cutover,
              ...Object.fromEntries(
                pks.map((col) => [`@${col}`, asData(row[col])]),
              ),
            }),
            scopeApplied,
          );
          if (replacedCols.length > 0) {
            const dependents = this.__auditEdges(c, 'update').length > 0
              ? await this.__auditDependents(
                [scheduled],
                'update',
                txId,
                replacedCols,
              )
              : [];
            const ures = await this._executor.execute<Row>(
              {
                type: 'UPDATE',
                ...this._irBase(),
                columns: c.columnNames,
                data: Object.fromEntries(
                  replacedCols.map((col) => [col, row[col] ?? null]),
                ) as never,
                ...(where !== undefined ? { where } : {}),
              } as Query<'UPDATE'>,
              txId,
            );
            time += ures.time;
            isSlow ||= ures.isSlow;
            await this.__auditReconcile(dependents, txId);
          }
          const sres = await this._executor.execute<Row>(
            {
              type: 'SELECT',
              ...this._irBase(),
              columns: c.columnNames,
              projection: Object.fromEntries(
                c.columnNames.map((col) => [`@${col}`, true]),
              ),
              ...(where !== undefined ? { where } : {}),
            } as Query<'SELECT'>,
            txId,
          );
          time += sres.time;
          isSlow ||= sres.isSlow;
          // Only a primary key the caller supplied can match nothing.
          if (sres.data.length === 0) {
            throw this.__temporalOverlap(
              `The version it replaces keeps its primary key: omit ` +
                `${pks.map((col) => `'${col}'`).join(', ')} or pass the ` +
                `stored value.`,
            );
          }
          returned.push(...sres.data);
          written.add(versionId(row, cutover));
          replaced = true;
          continue;
        }
        // 1. Close the version in force at the cutover (the `@AsOf`
        //    predicate selects exactly it — the current version in the
        //    common case). Skipped when the key has no version yet.
        if (close) {
          const keyFilter = this.__temporalKeyFilter(row);
          keyFilter[`@${t.asOf}`] = cutover;
          const closeWhere = await this._mergeScopeWhere(
            await this._prepareWhere(keyFilter),
            scopeApplied,
          );
          const closeQ = {
            type: 'UPDATE',
            ...this._irBase(),
            columns: c.columnNames,
            data: { [t.to]: cutover } as never,
            ...(closeWhere !== undefined ? { where: closeWhere } : {}),
          } as Query<'UPDATE'>;
          const cres = await this._executor.execute<Row>(closeQ, txId);
          time += cres.time;
          isSlow ||= cres.isSlow;
        }
        // 2. Insert the new version, inheriting the split version's end.
        const insertRow = { ...row, [t.from]: cutover, [t.to]: newTo };
        const insQ = {
          type: 'INSERT',
          ...this._irBase(),
          columns: c.columnNames,
          data: [insertRow] as never,
        } as Query<'INSERT'>;
        const ires = await this._executor.execute<Row>(insQ, txId);
        time += ires.time;
        isSlow ||= ires.isSlow;
        returned.push(...ires.data);
        written.add(versionId(row, cutover));
      }
    };

    if (this._executor.capabilities.transactions && this._txId === undefined) {
      await this._executor.transaction((session) => run(session.id));
    } else {
      // Already inside a transaction (atomic), OR a no-tx engine (best-
      // effort — see the doc comment).
      await run(this._txId);
    }

    this._emitCall('INSERT', time, isSlow, id);
    // A replaced version is updated: a foreign key's onUpdate can change
    // rows of other tables too.
    await this._invalidateCache(replaced ? replacedCols : false);
    const out = await this.__finishReturning(returned, decrypt);
    return makeResult<ReadRowOf<D>[]>({
      id,
      op: 'INSERT',
      txId: this._txId,
      count: out.length,
      time,
      isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
      data: out,
    });
  }

  /**
   * Resolve a temporal cutover from a caller-supplied `EffectiveFrom` (or
   * a monotonic "now" when omitted). A supplied value is validated: it
   * must parse, and it must not be in the past (beyond the skew tolerance)
   * — history is immutable.
   *
   * @throws {@link NormQueryError} `TEMPORAL_PAST` when the value is a past
   *   instant.
   */
  private __temporalCutover(supplied: unknown): Date {
    const t = this._compiled.temporal!;
    if (supplied === undefined || supplied === null) {
      return new Date(nextTemporalCutover());
    }
    const d = supplied instanceof Date
      ? supplied
      : new Date(asUtc(supplied) as string);
    if (
      Number.isNaN(d.getTime()) ||
      (typeof supplied === 'string' &&
        (!isDateText(supplied) || rollsOver(supplied)))
    ) {
      throw new NormQueryError(
        `${this._compiled.key}.insert(): '${t.from}' is not a valid date.`,
        { entity: this._compiled.key, subject: t.from, code: 'TEMPORAL_PAST' },
      );
    }
    if (d.getTime() < Date.now() - TEMPORAL_SKEW_MS) {
      throw new NormQueryError(
        `${this._compiled.key}.insert(): '${t.from}' is in the past — a ` +
          `temporal version can only start now or in the future (history is ` +
          `immutable).`,
        { entity: this._compiled.key, subject: t.from, code: 'TEMPORAL_PAST' },
      );
    }
    return d;
  }

  /** The temporal key of `row` as filter conditions. `row` is ready to
   * store, so a `Column.hash()` key column already holds its digest and
   * is matched as stored. */
  private __temporalKeyFilter(row: Row): Row {
    const c = this._compiled;
    const filter: Row = {};
    for (const col of c.temporal!.key) {
      filter[`@${col}`] = c.digestColumns.has(col)
        ? new Stored(row[col], LEGACY_DIGESTS.get(row)?.[col])
        : asData(row[col]);
    }
    return filter;
  }

  /** The version in force at `at` for `row`'s temporal key (via the `@AsOf`
   * predicate), or undefined when the key has no version yet. Runs
   * inside the caller's transaction when the repo is tx-scoped; otherwise
   * a committed read. */
  private async __versionAt(row: Row, at: Date): Promise<Row | undefined> {
    const t = this._compiled.temporal!;
    const filter = this.__temporalKeyFilter(row);
    filter[`@${t.asOf}`] = at;
    const res = await (this.find as (
      f?: QueryFilter,
      o?: FindOptions,
    ) => Promise<NormResult<Row[]>>)(filter as QueryFilter, {
      limit: 1,
      noCache: true,
      decrypt: false,
    });
    return res.data[0];
  }

  /** The first version of `row`'s temporal key that starts after `at`, or
   * undefined when none is scheduled. */
  private async __versionAfter(row: Row, at: Date): Promise<Row | undefined> {
    const t = this._compiled.temporal!;
    const filter = this.__temporalKeyFilter(row);
    filter[`@${t.from}`] = { $gt: at };
    const res = await (this.find as (
      f?: QueryFilter,
      o?: FindOptions,
    ) => Promise<NormResult<Row[]>>)(filter as QueryFilter, {
      orderBy: { [`@${t.from}`]: 'ASC' },
      limit: 1,
      noCache: true,
      decrypt: false,
    });
    return res.data[0];
  }

  private __temporalOverlap(hint?: string): NormQueryError {
    const c = this._compiled;
    const t = c.temporal!;
    return new NormQueryError(
      `${c.key}.insert(): ${t.from} must be strictly after the current ` +
        `version's ${t.from} — cannot start a version before the one ` +
        `it supersedes.${hint === undefined ? '' : ` ${hint}`}`,
      { entity: c.key, subject: t.from, code: 'TEMPORAL_OVERLAP' },
    );
  }

  /** Where a new version of `row`'s key starting at `cutover` ends, and
   * whether a version in force at `cutover` must be closed first.
   * `scheduled` is the version that starts at `cutover`, more than the
   * skew tolerance after the host's clock: the one a `replaceScheduled`
   * entity replaces. Only a supplied `EffectiveFrom` is that far ahead: a
   * "now" stamp is never after the clock it is compared with.
   *
   * @throws {@link NormQueryError} `TEMPORAL_OVERLAP` when `cutover` is not
   *   after the start of the version it would split, and that version is
   *   not `scheduled`. */
  private async __temporalPlan(
    row: Row,
    cutover: Date,
  ): Promise<{ newTo: Date; close: boolean; scheduled?: Row }> {
    const c = this._compiled;
    const t = c.temporal!;
    const active = await this.__versionAt(row, cutover);
    if (active === undefined) {
      const next = await this.__versionAfter(row, cutover);
      return {
        newTo: next === undefined
          ? t.sentinel
          : new Date(next[t.from] as string),
        close: false,
      };
    }
    const activeFrom = new Date(active[t.from] as string).getTime();
    const newTo = new Date(active[t.to] as string);
    if (
      cutover.getTime() === activeFrom &&
      activeFrom > Math.max(Date.now(), __temporalClockMs) + TEMPORAL_SKEW_MS
    ) {
      return { newTo, close: false, scheduled: active };
    }
    if (cutover.getTime() <= activeFrom) throw this.__temporalOverlap();
    return { newTo, close: true };
  }

  /**
   * Insert, or update the conflicting row(s) — INSERT … ON CONFLICT.
   * `conflictKeys` name the unique columns to match on; a digest
   * sibling is used automatically when a conflict key is encrypted
   * (an encrypted conflict key is rejected — ciphertext never matches
   * by value). `updateOnConflict` limits which columns the update
   * touches; a hash sibling re-syncs with its source.
   *
   * On a scoped handle upsert enforces the scope exactly like
   * {@link insert} / {@link update}: scoped columns are auto-filled
   * (and may be omitted), a payload that contradicts the active scope is
   * rejected, and — the part that is specific to upsert — the write can
   * never adopt or overwrite another scope's row. That last guarantee is
   * enforced on EVERY dialect by a pre-flight probe: before the
   * statement runs, upsert asks the database whether any row the INSERT
   * could collide with (the conflict target plus the entity's declared
   * PRIMARY KEY / `unique` groups) lives outside the active scope, and
   * refuses with `SCOPE_VIOLATION` if one does. This probe is ONE EXTRA
   * `SELECT` round-trip on every scoped upsert (skipped only when the
   * payload supplies no comparable candidate key — see
   * {@link __assertUpsertInScope}); it is a check-then-act, so a row a
   * different scope inserts in the window between probe and statement is
   * not caught. The ON CONFLICT target additionally carries the scope
   * columns when — and only when — the entity DECLARES a unique group
   * covering scope + `conflictKeys` (Postgres/SQLite reject an inference
   * list that matches no index, so folding unconditionally would break
   * ordinary upserts); that folded shape also closes the check-then-act
   * window at the schema level. The applied scope rides `result.scoped`.
   *
   * @param data - One row or a batch.
   * @param opts - `conflictKeys` (required), `updateOnConflict`, `decrypt`.
   * @throws {@link NormQueryError} If `data` is an empty array
   *   (`EMPTY_PAYLOAD`), a conflict key is encrypted, a
   *   row does not pass an `updateOnConflict` column, a payload value
   *   contradicts the active `db.scope(...)`, or the write would collide
   *   with a row outside that scope.
   * @throws {@link NormValidationError} If a value fails its column rules,
   *   or a NOT NULL column outside the insert pick-list has no value.
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when a
   *   `conflictKeys` entry names a column the entity does not have.
   */
  public async upsert(
    // Scoped-relaxed like insert(): on a `db.scope(...)` handle the
    // scope columns are auto-filled, so requiring them in the payload
    // type made the DOCUMENTED "you may omit it" call a compile error.
    data:
      | ScopedInsertOf<D, Scope>
      | ReadonlyArray<ScopedInsertOf<D, Scope>>,
    opts: {
      conflictKeys: ReadonlyArray<keyof D['columns'] & string>;
      updateOnConflict?: ReadonlyArray<keyof D['columns'] & string>;
      update?: UpdateInputOf<D>;
      decrypt?: boolean;
    },
  ): Promise<NormResult<ReadRowOf<D>[]>> {
    const id = ulid();
    const c = this._compiled;
    // Temporal entity: insert-or-update-on-conflict has no meaning when
    // every insert already supersedes the current version. Disable it —
    // callers add a version via insert() (which supersedes) instead.
    if (c.temporal !== undefined) {
      throw new NormUnsupportedError({
        feature: `upsert on the temporal table '${c.key}' — a temporal ` +
          `table is insert-only (insert() already supersedes the current ` +
          `version); use insert() instead`,
        dialect: this._executor.capabilities.dialect,
      });
    }
    if (Array.isArray(data) && data.length === 0) {
      throw new NormQueryError(`${c.key}.upsert() was given no rows.`, {
        entity: c.key,
        code: 'EMPTY_PAYLOAD',
      });
    }
    // Ciphertext is IV-randomized — an encrypted conflict key can
    // never match an existing row by value; the upsert would silently
    // duplicate or fail with a confusing dialect error.
    for (
      const key of [
        ...opts.conflictKeys,
        ...(opts.updateOnConflict ?? []),
      ]
    ) {
      if (c.masks.has(key)) {
        throw new NormQueryError(
          `Column '${key}' on entity '${c.key}' is a virtual mask — it ` +
            `does not exist in the database and cannot appear in ` +
            `conflictKeys/updateOnConflict.`,
          { entity: c.key, subject: key, code: 'UPSERT_CONFLICT_KEY' },
        );
      }
    }
    for (const key of opts.conflictKeys) {
      if (c.localEncrypted.has(key)) {
        throw new NormQueryError(
          `Column '${key}' on entity '${c.key}' cannot be an upsert ` +
            `conflict key — ciphertext is nondeterministic. Use the ` +
            `'${key}_hash' sibling (declare .hash()) instead.`,
          { entity: c.key, subject: key, code: 'UPSERT_CONFLICT_KEY' },
        );
      }
    }
    // A conflict never changes a key or an insert-only column: a PK
    // change belongs in update(), and norm-owned columns are never
    // caller-written.
    const pk = new Set(
      (c.def as { primaryKeys?: readonly string[] }).primaryKeys ?? [],
    );
    const refuse = (key: string, why: string): never => {
      throw new NormQueryError(
        `Column '${key}' on entity '${c.key}' cannot be updated on ` +
          `conflict — ${why}.`,
        { entity: c.key, subject: key, code: 'UPSERT_CONFLICT_KEY' },
      );
    };
    for (const key of opts.updateOnConflict ?? []) {
      if (pk.has(key)) refuse(key, 'it is part of the primary key');
      if (!c.updatableColumns.has(key)) {
        refuse(key, 'it is insert-only or norm-owned');
      }
    }
    for (const key of Object.keys((opts.update ?? {}) as Row)) {
      if (pk.has(key)) refuse(key, 'it is part of the primary key');
      if ((opts.conflictKeys as readonly string[]).includes(key)) {
        refuse(key, 'it is a conflict key');
      }
      if (
        (opts.updateOnConflict as readonly string[] | undefined)?.includes(key)
      ) {
        refuse(key, 'it is in both updateOnConflict and update');
      }
    }
    const isBatch = Array.isArray(data);
    const callerRows = isBatch ? [...(data as Row[])] : [data as Row];
    // One ON CONFLICT clause serves every row, so every row must supply
    // the same columns: a row that omitted one would have it overwritten
    // with its insert default.
    const shapeOf = (row: Row) =>
      Object.keys(row).filter((k) => row[k] !== undefined)
        .sort((a, b) => a.localeCompare(b)).join(',');
    const callerShape = callerRows.length > 0 ? shapeOf(callerRows[0]!) : '';
    if (callerRows.some((row) => shapeOf(row) !== callerShape)) {
      throw new NormQueryError(
        `upsert batch on '${c.key}' passes different columns in different ` +
          `rows. Pass the same columns in every row (null where you mean ` +
          `null), or upsert one row at a time.`,
        { entity: c.key, code: 'UPSERT_BATCH_SHAPE' },
      );
    }
    const callerCols = callerShape === '' ? [] : callerShape.split(',');
    // Scope parity with insert(): a scoped upsert must land IN the scope.
    // Without this, upsert() is a silent cross-tenant write hole on a
    // scoped handle — every other write method (insert/update/delete)
    // enforces scope, but upsert never did. Reject a payload that
    // contradicts the scope and auto-fill insertable scope columns
    // pre-validation (norm-owned ones are injected post-validation
    // below); the applicable scope is also folded into the ON CONFLICT
    // target further down, so a conflict can only match within scope.
    const scopeApplied = this._scopeForOp();
    if (scopeApplied !== null) {
      for (const row of callerRows) {
        for (const [col, value] of scopeApplied) {
          if (col in row && row[col] !== value) {
            throw new NormQueryError(
              `${c.key}.upsert(): '${col}' is scope-bound to ` +
                `${JSON.stringify(value)} — a scoped upsert cannot write ` +
                `a row into a different scope.`,
              { entity: c.key, subject: col, code: 'SCOPE_VIOLATION' },
            );
          }
          if (c.insertableColumns.has(col)) row[col] = value;
        }
      }
    }
    // A column `updateOnConflict` copies takes the incoming value, so
    // every row must pass it: an insert default filling it would
    // overwrite the stored value. A `defaultOnUpdate` column left out
    // takes its update default instead of a copy.
    const specs = c.def.columns as Record<string, ColumnSpec>;
    const stamped = new Set<string>();
    for (const col of opts.updateOnConflict ?? []) {
      if (callerRows.every((row) => row[col] !== undefined)) continue;
      if (specs[col]?.default?.update === undefined) {
        refuse(col, 'the payload does not pass it');
      }
      stamped.add(col);
    }
    const rows = await this.__writeRows(callerRows, isBatch, 'upsert');
    // Norm-owned (non-insertable) scope columns: inject post-validation,
    // routed through __encryptRow (same as insert()) so an encrypted
    // scope column stores ciphertext + its digest sibling, never
    // plaintext.
    if (scopeApplied !== null) {
      for (const row of rows) {
        const inject: Row = {};
        for (const [col, value] of scopeApplied) {
          if (!c.insertableColumns.has(col)) inject[col] = value;
        }
        if (Object.keys(inject).length > 0) {
          Object.assign(row, await this.__encryptRow(inject));
        }
      }
    }
    // Scoped conflict matching. Two mechanisms, deliberately separate:
    //
    // 1. TARGET FOLD (opportunistic, Postgres/SQLite/Mongo). Prepending
    //    the scope column to the ON CONFLICT list makes a conflict
    //    detectable only WITHIN the scope — but Postgres and SQLite
    //    infer the arbiter index from that list and reject it outright
    //    (42P10 / "does not match any PRIMARY KEY or UNIQUE
    //    constraint") unless a real index covers exactly those columns.
    //    Folding unconditionally therefore broke every ordinary scoped
    //    upsert (`conflictKeys: ['id']` against the PK included), so the
    //    fold now happens ONLY when the entity DECLARES a unique group
    //    (or a PK) covering scope + conflictKeys — the multi-tenant
    //    schema shape that makes the folded list legal SQL. Nothing is
    //    folded otherwise: the emitted target stays exactly what the
    //    caller asked for.
    // 2. SCOPE PROBE (the actual guarantee, ALL dialects). The fold can
    //    never carry the guarantee on its own: MariaDB's
    //    ON DUPLICATE KEY UPDATE ignores the conflict target entirely
    //    and matches on ANY unique key, so a folded target buys zero
    //    isolation there. Before the statement runs, __assertUpsertInScope
    //    asks the database whether any row this INSERT could collide
    //    with lives outside the scope, and refuses if one does.
    //
    // An encrypted scope column matches via its digest sibling in both,
    // mirroring the scoped read path.
    let conflictCols: string[] = [...(opts.conflictKeys as string[])];
    if (scopeApplied !== null) {
      const scopeMatchCols: string[] = [];
      for (const col of scopeApplied.keys()) {
        let matchCol = col;
        if (c.localEncrypted.has(col)) {
          const sibling = c.hashSiblings.get(col);
          if (sibling === undefined) {
            // Same reason the scoped READ path rejects this column: a
            // random-IV ciphertext never compares equal, so the scope
            // cannot be matched at all. Refusing beats "verifying"
            // against a value that can never match.
            throw new NormQueryError(
              `${c.key}.upsert(): scope column '${col}' is encrypted ` +
                `without a .hash() sibling — ciphertext is ` +
                `nondeterministic, so a scoped upsert cannot prove the ` +
                `write stays inside the scope. Declare .hash() on it.`,
              { entity: c.key, subject: col, code: 'SCOPE_VIOLATION' },
            );
          }
          matchCol = sibling;
        }
        if (!scopeMatchCols.includes(matchCol)) scopeMatchCols.push(matchCol);
      }
      // The caller may have scoped the target themselves.
      let scopedTarget = scopeMatchCols.every((s) => conflictCols.includes(s));
      if (!scopedTarget) {
        const folded = [
          ...scopeMatchCols.filter((s) => !conflictCols.includes(s)),
          ...conflictCols,
        ];
        if (this.__hasDeclaredKeySet(folded)) {
          conflictCols = folded;
          scopedTarget = true;
        }
      }
      await this.__assertUpsertInScope(
        rows,
        conflictCols,
        scopedTarget,
        scopeMatchCols,
        id,
      );
    }
    // What a conflict writes. Copied columns take the incoming row's
    // value; they default to the caller's own columns minus keys, scope,
    // and anything not updatable. Explicit values come from `update`
    // (prepared exactly like update()) or, when copying, from the
    // defaultOnUpdate columns. Nothing to write means DO NOTHING.
    const scopeCols = new Set(scopeApplied?.keys() ?? []);
    let copied: string[];
    if (opts.updateOnConflict !== undefined) {
      copied = (opts.updateOnConflict as readonly string[])
        .filter((col) => !stamped.has(col));
    } else if (opts.update === undefined) {
      copied = callerCols.filter((col) =>
        !pk.has(col) && !conflictCols.includes(col) && !scopeCols.has(col) &&
        c.updatableColumns.has(col)
      );
    } else {
      copied = [];
    }
    // Conflict-updating an encrypted column must also update its
    // norm-owned hash sibling, or the digest desyncs from the new
    // ciphertext and findByHash misses the row.
    // Appending while iterating is safe: a sibling has no sibling.
    for (const col of copied) {
      const sibling = c.hashSiblings.get(col);
      if (sibling === undefined || copied.includes(sibling)) continue;
      const withSibling = rows.filter((r) => r[sibling] !== undefined);
      if (withSibling.length === rows.length) {
        copied.push(sibling);
      } else if (withSibling.length > 0) {
        // Silently skipping the sibling would desync digests for the
        // rows that DID carry a new value — refuse loudly instead.
        throw new NormQueryError(
          `upsert batch on '${c.key}' mixes rows with and without ` +
            `'${col}' while updateOnConflict includes it — the hash ` +
            `sibling cannot be updated uniformly. Split the batch.`,
          { entity: c.key, subject: col, code: 'UPSERT_CONFLICT_KEY' },
        );
      }
    }
    const beforeUpdate = (c.hooks as { beforeUpdate?: unknown })
      ?.beforeUpdate;
    if (
      typeof beforeUpdate === 'function' &&
      (copied.length > 0 || stamped.size > 0)
    ) {
      throw new NormQueryError(
        `upsert on '${c.key}' would copy incoming columns on conflict, ` +
          `but its beforeUpdate hook cannot run on them. Pass update: ` +
          `{...} (the hook runs on it) or updateOnConflict: [].`,
        { entity: c.key, code: 'UPSERT_CONFLICT_KEY' },
      );
    }
    let updateSet: Row | undefined;
    if (opts.update !== undefined) {
      let payload = { ...(opts.update as Row) };
      for (const [col, value] of scopeApplied ?? []) {
        if (col in payload && payload[col] !== value) {
          throw new NormQueryError(
            `${c.key}.upsert(): '${col}' is scope-bound to ` +
              `${JSON.stringify(value)} — a scoped upsert cannot move a ` +
              `row to a different scope.`,
            { entity: c.key, subject: col, code: 'SCOPE_VIOLATION' },
          );
        }
      }
      if (typeof beforeUpdate === 'function') {
        const replacement = await this._runHook(
          'beforeUpdate',
          () => (beforeUpdate as (r: Row) => Row | void)(payload),
        );
        if (replacement !== undefined) payload = replacement as Row;
      }
      [updateSet] = await this.__prepareValidated([payload], false, 'update');
    } else if (copied.length > 0 || stamped.size > 0) {
      [updateSet] = await this.__prepareValidated([{}], false, 'update');
    }
    if (updateSet !== undefined) {
      // A copied column keeps the caller's value over a defaultOnUpdate.
      for (const col of copied) delete updateSet[col];
      if (Object.keys(updateSet).length === 0) updateSet = undefined;
    }
    const doNothing = copied.length === 0 && updateSet === undefined;
    const q = {
      type: 'UPSERT',
      ...this._irBase(),
      columns: this._compiled.columnNames,
      data: rows as never,
      conflictKeys: conflictCols.map((k) => `@${k}` as const),
      updateOnConflict: copied.map((k) => `@${k}`),
      ...(updateSet !== undefined ? { updateSet } : {}),
    } as Query<'UPSERT'>;
    // DO NOTHING returns no row for a conflict (Postgres/SQLite), and a
    // conflicted row must not reach the audit replica as a new version.
    // Both need to know which rows already exist, read first. So does a
    // conflict update of a column a foreign key acts on: the rows it
    // updates are the parents of the audited rows that action changes.
    const keyOf = (row: Row) => this.__conflictKey(row, conflictCols);
    const setCols = [...copied, ...Object.keys(updateSet ?? {})];
    const cascades = this.__auditEdges(c, 'update').some((edge) =>
      Object.keys(edge.on).some((col) => setCols.includes(col))
    );
    const run = async (txId: string | undefined) => {
      const existing = doNothing || cascades
        ? await this.__selectByConflict(rows, conflictCols, scopeApplied, txId)
        : { data: [] as Row[], time: 0, isSlow: false };
      const dependents = cascades
        ? await this.__auditDependents(existing.data, 'update', txId, setCols)
        : [];
      const before = new Set(doNothing ? existing.data.map(keyOf) : []);
      const r = await this._executor.execute<Row>(q, txId);
      const written = r.data.filter((row) => !before.has(keyOf(row)));
      const res = {
        written,
        returned: written,
        dependents,
        time: existing.time + r.time,
        isSlow: existing.isSlow || r.isSlow,
      };
      if (!doNothing) return res;
      // Rows in input order: each written row, or the existing row a
      // conflict left in place. An engine may hold a key in another form
      // than it was sent in (a padded CHAR, a UUID in another case, a
      // collation that ignores case): no stored value equals the one
      // sent, so the database is asked which row it is.
      // A NULL conflict value never conflicts, so each such row was
      // written as a row of its own: it takes the next one the engine
      // returned with a NULL conflict value.
      const nullKey = (row: Row) =>
        conflictCols.some((col) => row[col] == null);
      const byKey = new Map<string, Row>();
      const nullKeyed: Row[] = [];
      for (const row of existing.data) byKey.set(keyOf(row), row);
      for (const row of written) {
        if (nullKey(row)) nullKeyed.push(row);
        else byKey.set(keyOf(row), row);
      }
      const asked = await this.__storedFor(
        rows.filter((row) => !nullKey(row) && !byKey.has(keyOf(row))),
        conflictCols,
        scopeApplied,
        txId,
      );
      res.time += asked.time;
      res.isSlow ||= asked.isSlow;
      const found = rows.map((row) =>
        nullKey(row)
          ? nullKeyed.shift()
          : byKey.get(keyOf(row)) ?? asked.rows.get(row)
      );
      // A key from an expression such as `UUID` reads as a new value, so
      // its row takes the next written row that no other row was given.
      const given = new Set(found.flatMap((s) => s ? [keyOf(s)] : []));
      const left = written.filter((w) => !nullKey(w) && !given.has(keyOf(w)));
      res.returned = rows.flatMap((row, i) => {
        const stored = found[i] ??
          (conflictCols.some((col) => isExpressionValue(row[col]))
            ? left.shift()
            : undefined);
        return stored === undefined ? [] : [stored];
      });
      return res;
    };
    let res: Awaited<ReturnType<typeof run>>;
    if (c.audit !== undefined || cascades) {
      res = await this._withTx(async (txId) => {
        const r = await run(txId);
        for (const row of c.audit !== undefined ? r.written : []) {
          const m = await this._auditMirror(this._pkValuesOf(row), row, txId);
          r.time += m.time;
          r.isSlow ||= m.isSlow;
        }
        await this.__auditReconcile(r.dependents, txId);
        return r;
      });
    } else {
      res = await run(undefined);
    }
    this._emitCall('UPSERT', res.time, res.isSlow, id);
    await this._invalidateCache(setCols);
    const returned = await this.__finishReturning(
      res.returned,
      opts.decrypt !== false,
    );
    return makeResult<ReadRowOf<D>[]>({
      id,
      op: 'UPSERT',
      txId: this._txId,
      count: res.written.length,
      time: res.time,
      isSlow: res.isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
      data: returned,
    });
  }

  /** A row's conflict-key values as one text, the same for a row about
   * to be written and for that row as the engine returns it: each value
   * decoded the way a read decodes its column, a `DATE` as its UTC day,
   * bytes as their hex, a JSON value as its JSON text, and a number an
   * engine returns as text (Postgres `NUMERIC`) as that number. */
  private __conflictKey(row: Row, conflictCols: string[]): string {
    const specs = this._compiled.def.columns as Record<string, ColumnSpec>;
    const key: Row = {};
    for (const col of conflictCols) key[col] = row[col];
    this._decodeDateColumns([key]);
    this._decodeJsonColumns([key]);
    this._decodeScalarColumns([key]);
    return JSON.stringify(conflictCols.map((col) => {
      const v = key[col];
      const type = specs[col]?.type;
      if (v instanceof Date) {
        return (type === 'DATE' ? utcDay(v) : v).toISOString();
      }
      if (v instanceof Uint8Array) {
        return hexOf(v);
      }
      if (type === 'JSON' || type === 'JSONB') return JSON.stringify(v);
      const numeric = type === 'DECIMAL' || type === 'NUMERIC';
      return String(numeric && typeof v === 'string' ? Number(v) : v);
    }));
  }

  /** The stored rows whose conflict columns match any of `rows`, read in
   * scope. Rows with a null conflict value can never conflict and are
   * skipped. A conflict value is data, a `DATE` is compared as the UTC
   * day the write stores, a JSON value as a filter on its column
   * compares it, and an expression as the database evaluates it, so
   * `UUID` matches no stored row and `CURRENT_DATE` today's. With `tag`, a stored row also carries `<tag><i>`: 1
   * when it matches the i-th row of `rows` that has no null conflict
   * value, 0 otherwise. */
  private async __selectByConflict(
    rows: Row[],
    conflictCols: string[],
    scopeApplied: Map<string, unknown> | null,
    txId: string | undefined,
    tag?: string,
  ): Promise<{ data: Row[]; time: number; isSlow: boolean }> {
    const c = this._compiled;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    const sent = (col: string, v: unknown) => {
      const type = specs[col]?.type;
      // A default expression: the database evaluates it, as the write will.
      if (isExpressionValue(v)) return { $eq: v };
      if (v instanceof Date && type === 'DATE') return utcDay(v);
      if ((type === 'JSON' || type === 'JSONB') && typeof v === 'object') {
        return jsonCondition(`@${col}`, { $eq: v }).cond;
      }
      return asData(v);
    };
    const matches = rows
      .filter((row) => conflictCols.every((col) => row[col] != null))
      .map((row) =>
        Object.fromEntries(
          conflictCols.map((col) => [`@${col}`, sent(col, row[col])]),
        )
      );
    if (matches.length === 0) return { data: [], time: 0, isSlow: false };
    const where = await this._mergeScopeWhere(
      (matches.length === 1 ? matches[0] : { $or: matches }) as QueryFilter,
      scopeApplied,
    );
    const tags = Object.fromEntries(
      tag === undefined ? [] : matches.map((when, i) => [
        `${tag}${i}`,
        {
          $$_expression: 'CASE',
          args: { cases: [{ when, then: 1 }], else: 0 }, // NOSONAR - a CASE branch, not a thenable
        },
      ]),
    );
    const read = [...c.columnNames, ...Object.keys(tags)];
    const selQ = {
      type: 'SELECT',
      ...this._irBase(),
      columns: c.columnNames,
      ...(tag !== undefined ? { expressions: tags } : {}),
      projection: Object.fromEntries(read.map((col) => [`@${col}`, true])),
      where,
    } as Query<'SELECT'>;
    return await this._executor.execute<Row>(selQ, txId);
  }

  /** The stored row each of `rows` conflicts with, read in scope, as the
   * database compares their keys: one read per {@link CONFLICT_ROW_CHUNK}
   * rows, in which a `CASE` per row marks the stored rows that row
   * matches. Each row gets a copy of its own, and a row with no stored
   * row is left out. Every row must have a conflict value in each
   * conflict column. */
  private async __storedFor(
    rows: Row[],
    conflictCols: string[],
    scopeApplied: Map<string, unknown> | null,
    txId: string | undefined,
  ): Promise<{ rows: Map<Row, Row>; time: number; isSlow: boolean }> {
    const cols = this._compiled.columnNames;
    let tag = '__match';
    while (cols.some((col) => col.startsWith(tag))) tag = `_${tag}`;
    const out = { rows: new Map<Row, Row>(), time: 0, isSlow: false };
    for (let i = 0; i < rows.length; i += CONFLICT_ROW_CHUNK) {
      const chunk = rows.slice(i, i + CONFLICT_ROW_CHUNK);
      const res = await this.__selectByConflict(
        chunk,
        conflictCols,
        scopeApplied,
        txId,
        tag,
      );
      out.time += res.time;
      out.isSlow ||= res.isSlow;
      chunk.forEach((row, j) => {
        const stored = res.data.find((s) => Number(s[`${tag}${j}`]) === 1);
        if (stored === undefined) return;
        out.rows.set(
          row,
          Object.fromEntries(
            Object.entries(stored).filter(([k]) => !k.startsWith(tag)),
          ),
        );
      });
    }
    return out;
  }

  /**
   * Update matching rows; OMITTING the filter updates ALL rows
   * (warned). Hashed columns filter by plaintext equality.
   *
   * @throws {@link NormQueryError} When `filter` misuses a hashed/encrypted
   *   column, passes an empty list of values or has a key that reads
   *   through a relation (`INVALID_FILTER`), when an `'@Alias.@col'` key
   *   names no relation (`UNKNOWN_RELATION`), when `data` leaves no column
   *   to set (`EMPTY_PAYLOAD`), a scoped update would move a row to a
   *   different scope (`SCOPE_VIOLATION`), or `data` sets a primary-key
   *   column of an audited entity from an expression
   *   (`AUDIT_KEY_EXPRESSION`).
   * @throws {@link NormValidationError} If a value fails its column rules.
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when `filter`
   *   names a local column the entity does not have.
   */
  public async update(
    data: UpdateInputOf<D>,
    filter?: FilterOf<R, Self>,
  ): Promise<NormResult> {
    // Temporal entity: fields are never mutated in place, and routing a
    // PARTIAL update payload to insert() would validate it against the
    // non-partial insert guardian (silently dropping every column the
    // caller did not repeat). A version is added ONLY via insert() —
    // update() is disabled so the caller supplies a full new version.
    if (this._compiled.temporal !== undefined) {
      throw new NormUnsupportedError({
        feature: `in-place update on the temporal table ` +
          `'${this._compiled.key}' — a temporal table is insert-only; call ` +
          `insert() to add a new version`,
        dialect: this._executor.capabilities.dialect,
      });
    }
    const id = ulid();
    let where: QueryFilter | undefined;
    if (filter === undefined) {
      this._runtime.emit(
        'warning',
        this._compiled.key,
        'UPDATE',
        'all-rows-update',
        `${this._compiled.key}.update() called without a filter — ` +
          `updating ALL rows. Pass {} to silence this warning.`,
      );
    } else if (Object.keys(filter as Row).length === 0) {
      // Explicit {} = deliberate all-rows update; no warning.
    } else {
      assertOwnColumns(this._compiled, this._runtime, 'update', filter);
      where = await this._prepareWhere(filter as Row);
    }
    // beforeUpdate row hook.
    let row = (data as Row) ?? {};
    const hook = (this._compiled.hooks as { beforeUpdate?: unknown })
      ?.beforeUpdate;
    if (typeof hook === 'function') {
      const replacement = await this._runHook(
        'beforeUpdate',
        () => (hook as (r: Row) => Row | void)(row),
      );
      if (replacement !== undefined) row = replacement as Row;
    }
    // Scope: enforce on the WHERE (only in-scope rows update) and
    // REJECT a payload that would move a row out of scope — the SET
    // clause may only carry the scope column if it equals the scope
    // value (caveat: only checked when the caller passes the key).
    const scopeApplied = this._scopeForOp();
    if (scopeApplied !== null) {
      for (const [col, value] of scopeApplied) {
        if (col in row && row[col] !== value) {
          throw new NormQueryError(
            `${this._compiled.key}.update(): '${col}' is scope-bound to ` +
              `${JSON.stringify(value)} — a scoped update cannot move a ` +
              `row to a different scope.`,
            {
              entity: this._compiled.key,
              subject: col,
              code: 'SCOPE_VIOLATION',
            },
          );
        }
      }
    }
    where = await this._mergeScopeWhere(where, scopeApplied);
    // Transforms → validate (guardian fills defaultOnUpdate) →
    // post-validation defaults → encrypt.
    const [ready] = await this.__prepareValidated([row], false, 'update');
    if (Object.keys(ready as Row).length === 0) {
      throw new NormQueryError(
        `${this._compiled.key}.update() was given no column to set.`,
        { entity: this._compiled.key, code: 'EMPTY_PAYLOAD' },
      );
    }
    const c = this._compiled;
    if (c.audit !== undefined) {
      for (const col of pkColsOf(c)) {
        const v = (ready as Row)[col];
        if (!isExpressionValue(v) || v.$$_expression === 'LITERAL') continue;
        throw new NormQueryError(
          `${c.key}.update() sets primary-key column '${col}' from an ` +
            `expression. '${c.key}' is audited, and its replica needs each ` +
            `row's new key, which only the database computes. Set the key ` +
            `to a value, one row at a time.`,
          { entity: c.key, subject: col, code: 'AUDIT_KEY_EXPRESSION' },
        );
      }
    }
    const q = {
      type: 'UPDATE',
      ...this._irBase(),
      columns: this._compiled.columnNames,
      data: ready as never,
      ...(where !== undefined ? { where } : {}),
    } as Query<'UPDATE'>;
    let res: { count: unknown; time: number; isSlow: boolean };
    const setCols = Object.keys(ready as Row);
    const cascades = this.__auditEdges(c, 'update').some((edge) =>
      Object.keys(edge.on).some((col) => setCols.includes(col))
    );
    if (c.audit !== undefined || cascades) {
      // UPDATE never RETURNs rows — the full post-update state the
      // replica needs is re-read in the same transaction right after
      // the write. An unbounded update() re-reads every row it touched;
      // that cost is the documented price of an audited unfiltered
      // update.
      const selectAll = (filter: QueryFilter | undefined) =>
        ({
          type: 'SELECT',
          ...this._irBase(),
          columns: c.columnNames,
          // Every column, hidden ones included — the replica needs the
          // FULL row state, not the default-read projection.
          projection: Object.fromEntries(
            c.columnNames.map((col) => [`@${col}`, true]),
          ),
          ...(filter !== undefined ? { where: filter } : {}),
        }) as Query<'SELECT'>;
      const pkCols = pkColsOf(c);
      const setPk = pkCols.filter((col) => setCols.includes(col));
      // The write's own filter finds the rows again only while the write
      // leaves the filtered columns and the key alone. Otherwise the
      // rows are read first and found again by key.
      const byKey = c.audit !== undefined &&
        (setPk.length > 0 ||
          (where !== undefined && filterNames(where, setCols)));
      res = await this._withTx(async (txId) => {
        const before = byKey || cascades
          ? (await this._executor.execute<Row>(selectAll(where), txId)).data
          : undefined;
        const dependents = cascades
          ? await this.__auditDependents(before!, 'update', txId, setCols)
          : [];
        const r = await this._executor.execute<Row>(q, txId);
        let time = r.time;
        let isSlow = r.isSlow;
        if (c.audit !== undefined) {
          let affected: Row[];
          if (before !== undefined && byKey) {
            // Any expression left on a key is a LITERAL (refused above).
            const newKey = Object.fromEntries(setPk.map((col) => {
              const v = (ready as Row)[col];
              return [col, isExpressionValue(v) ? v.args : v];
            }));
            affected = await this.__rowsByKeys(
              c,
              before.map((row) => ({ ...this._pkValuesOf(row), ...newKey })),
              txId,
            );
            // A changed key ends the old key's history; the row carries
            // on under the new one.
            if (setPk.length > 0) {
              const kept = new Set(affected.map((row) => pkIdOf(c, row)));
              for (const row of before) {
                if (kept.has(pkIdOf(c, row))) continue;
                await this._auditMirror(this._pkValuesOf(row), undefined, txId);
              }
            }
          } else {
            affected =
              (await this._executor.execute<Row>(selectAll(where), txId))
                .data;
          }
          for (const row of affected) {
            const m = await this._auditMirror(this._pkValuesOf(row), row, txId);
            time += m.time;
            isSlow ||= m.isSlow;
          }
        }
        await this.__auditReconcile(dependents, txId);
        return { count: r.count, time, isSlow };
      });
    } else {
      res = await this._executor.execute<Row>(q);
    }
    this._emitCall('UPDATE', res.time, res.isSlow, id);
    // An update that matched nothing changed nothing: the cache stays, and
    // a shared engine is spared a prune write (KV meters them per key).
    // An engine that reports no count (`undefined`) still prunes.
    if (res.count !== 0) await this._invalidateCache(setCols);
    return makeResult({
      id,
      op: 'UPDATE',
      txId: this._txId,
      count: coerceCount(res.count),
      time: res.time,
      isSlow: res.isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
    });
  }

  /**
   * Update the single row with this primary key. Equivalent to
   * `update(data, pkFilter)`; composite keys pass every pk column.
   *
   * @throws {@link NormQueryError} Propagated from {@link update} — e.g. a
   *   scoped update crossing scopes (`SCOPE_VIOLATION`).
   * @throws {@link NormValidationError} If a value fails its column rules.
   */
  public updateByPK(
    data: UpdateInputOf<D>,
    pk: PrimaryKeyOf<D>,
  ): Promise<NormResult> {
    return this.update(data, this._pkWhere(pk as Row) as FilterOf<R, Self>);
  }

  /**
   * Delete matching rows; OMITTING the filter deletes ALL rows
   * (warned).
   *
   * @throws {@link NormQueryError} When `filter` misuses a hashed/encrypted
   *   column, passes an empty list of values or has a key that reads
   *   through a relation (`INVALID_FILTER`), or when an `'@Alias.@col'`
   *   key names no relation (`UNKNOWN_RELATION`).
   * @throws {TypeError} From `@tundralibs/oql`'s query asserts when `filter`
   *   names a local column the entity does not have.
   */
  public async delete(filter?: FilterOf<R, Self>): Promise<NormResult> {
    // Temporal entity: history is never removed — delete is disabled.
    if (this._compiled.temporal !== undefined) {
      throw new NormUnsupportedError({
        feature: `delete on the temporal table '${this._compiled.key}' — a ` +
          `temporal table retains every version; supersede with a tombstone ` +
          `value via insert() instead of deleting`,
        dialect: this._executor.capabilities.dialect,
      });
    }
    const id = ulid();
    let where: QueryFilter | undefined;
    if (filter === undefined) {
      this._runtime.emit(
        'warning',
        this._compiled.key,
        'DELETE',
        'all-rows-delete',
        `${this._compiled.key}.delete() called without a filter — ` +
          `deleting ALL rows. Pass {} to silence this warning.`,
      );
    } else if (Object.keys(filter as Row).length === 0) {
      // Explicit {} = deliberate all-rows delete; no warning.
    } else {
      assertOwnColumns(this._compiled, this._runtime, 'delete', filter);
      where = await this._prepareWhere(filter as Row);
    }
    // beforeDelete row hook: sees the caller's filter (deletes fetch
    // no rows); throwing vetoes the delete.
    const hook = (this._compiled.hooks as { beforeDelete?: unknown })
      ?.beforeDelete;
    if (typeof hook === 'function') {
      await this._runHook(
        'beforeDelete',
        () =>
          (hook as (f: Row | undefined) => void | Promise<void>)(
            filter as Row | undefined,
          ),
      );
    }
    const scopeApplied = this._scopeForOp();
    where = await this._mergeScopeWhere(where, scopeApplied);
    const q = {
      type: 'DELETE',
      ...this._irBase(),
      columns: this._compiled.columnNames,
      ...(where !== undefined ? { where } : {}),
    } as Query<'DELETE'>;
    const c = this._compiled;
    let res: { count: unknown; time: number; isSlow: boolean };
    const cascades = this.__auditEdges(c, 'delete').length > 0;
    if (c.audit !== undefined || cascades) {
      // DELETE never RETURNs rows — the rows it is ABOUT to remove are
      // read first (same WHERE, same transaction): their keys close this
      // table's replica versions, and their columns find the audited
      // rows the database removes or changes with them.
      const cols = cascades ? c.columnNames : [...pkColsOf(c)];
      const selQ = {
        type: 'SELECT',
        ...this._irBase(),
        columns: c.columnNames,
        projection: Object.fromEntries(cols.map((col) => [`@${col}`, true])),
        ...(where !== undefined ? { where } : {}),
      } as Query<'SELECT'>;
      res = await this._withTx(async (txId) => {
        const doomed = await this._executor.execute<Row>(selQ, txId);
        const dependents = cascades
          ? await this.__auditDependents(doomed.data, 'delete', txId)
          : [];
        const r = await this._executor.execute<Row>(q, txId);
        let time = doomed.time + r.time;
        let isSlow = doomed.isSlow || r.isSlow;
        if (c.audit !== undefined) {
          for (const row of doomed.data) {
            const m = await this._auditMirror(
              this._pkValuesOf(row),
              undefined,
              txId,
            );
            time += m.time;
            isSlow ||= m.isSlow;
          }
        }
        await this.__auditReconcile(dependents, txId);
        return { count: r.count, time, isSlow };
      });
    } else {
      res = await this._executor.execute<Row>(q);
    }
    this._emitCall('DELETE', res.time, res.isSlow, id);
    // Cascading: an ON DELETE CASCADE FK removes rows in OTHER tables
    // too, so their caches need pruning even though norm never called
    // their own delete(). A delete that matched nothing cascaded nothing
    // either — no prune (same rule as update).
    if (res.count !== 0) await this._invalidateCache(true);
    return makeResult({
      id,
      op: 'DELETE',
      txId: this._txId,
      count: coerceCount(res.count),
      time: res.time,
      isSlow: res.isSlow,
      scoped: this._scopedEnvelope(scopeApplied),
    });
  }

  /**
   * Delete the single row with this primary key. Fires the
   * `beforeDelete` hook with the pk filter, like {@link delete}.
   *
   * @throws {@link NormQueryError} Propagated from {@link delete} when the
   *   primary-key filter is rejected.
   */
  public deleteByPK(pk: PrimaryKeyOf<D>): Promise<NormResult> {
    return this.delete(this._pkWhere(pk as Row) as FilterOf<R, Self>);
  }

  /**
   * Empty the table; no hooks fire. `cascade: true` also empties the
   * tables that reference it, through every level. Postgres does that
   * itself; on the other engines norm deletes from the referencing
   * tables of this schema, in one transaction where the engine has one.
   * On MariaDB an audited table no table of this schema references is
   * emptied with DELETE in one transaction with its audit replica,
   * since TRUNCATE commits there. Without `cascade`, SQLite empties the
   * table with DELETE, which runs the referencing tables' ON DELETE
   * actions; the audited rows they remove or change are mirrored as
   * {@link delete} mirrors them.
   *
   * On a scoped handle this REFUSES: TRUNCATE cannot carry a scope
   * filter, so honouring it would empty every scope's rows — use
   * `delete({})` (which IS scoped) to clear only this scope, or an
   * unscoped handle for a true table truncate.
   *
   * @throws {@link NormQueryError} If called on a scoped handle.
   * @throws {@link NormUnsupportedError} On a temporal table, or with
   * `cascade` when a temporal table references this one.
   */
  public async truncate(opts: { cascade?: boolean } = {}): Promise<NormResult> {
    const id = ulid();
    // Temporal entity: TRUNCATE erases the entire history in one shot —
    // exactly what a temporal table exists to prevent. Disabled, like
    // delete().
    if (this._compiled.temporal !== undefined) {
      throw new NormUnsupportedError({
        feature: `truncate on the temporal table '${this._compiled.key}' — ` +
          `a temporal table retains every version; its history is never ` +
          `bulk-erased`,
        dialect: this._executor.capabilities.dialect,
      });
    }
    // A scoped handle promises "every read and write is confined to the
    // scope" — but TRUNCATE takes no WHERE, so it would silently destroy
    // EVERY scope's rows, not just this one. Refuse rather than perform
    // an unscopeable, irreversible cross-scope wipe (delete({}) stays the
    // scoped bulk-clear path). Scope that does not apply to THIS entity
    // (_scopeForOp() === null) is not a scoped handle for it — allow.
    const scopeApplied = this._scopeForOp();
    if (scopeApplied !== null) {
      throw new NormQueryError(
        `${this._compiled.key}.truncate() cannot run on a scoped handle — ` +
          `TRUNCATE carries no scope filter and would empty EVERY scope's ` +
          `rows, not just this one. Use delete({}) to clear only this ` +
          `scope's rows, or call truncate() on an unscoped handle.`,
        { entity: this._compiled.key, code: 'SCOPE_VIOLATION' },
      );
    }
    const c = this._compiled;
    const dialect = this._executor.capabilities.dialect;
    // Only Postgres has a native TRUNCATE … CASCADE. Elsewhere norm
    // empties the referencing tables itself, children first.
    const native = dialect === 'postgres';
    const referencing = opts.cascade ? this.__referencingTables() : [];
    const temporal = referencing.find((e) => e.temporal !== undefined);
    if (temporal !== undefined) {
      throw new NormUnsupportedError({
        feature: `truncate({ cascade: true }) on '${c.key}' — the temporal ` +
          `table '${temporal.key}' references it, and a temporal table's ` +
          `history is never bulk-erased`,
        dialect: this._executor.capabilities.dialect,
      });
    }
    // TRUNCATE commits on its own on MariaDB, so an audited table is
    // emptied there with DELETE, in one transaction with its replica.
    // A referenced one keeps TRUNCATE, which MariaDB refuses: DELETE
    // would run the foreign key's ON DELETE action instead.
    const viaDelete = (!native && referencing.length > 0) ||
      (dialect === 'maria' && c.audit !== undefined &&
        this.__referencingTables().length === 0);
    // Without `cascade`, SQLite's TRUNCATE is a DELETE, so the
    // referencing tables' ON DELETE actions run on their rows.
    const actions = !opts.cascade && dialect === 'sqlite' &&
      this.__auditEdges(c, 'delete').length > 0;
    const steps: ExecutorQuery[] = [];
    for (const e of [...referencing, c]) {
      if (!viaDelete) {
        if (e === c) {
          steps.push(
            {
              type: 'TRUNCATE',
              ...irBaseOf(e),
              ...(opts.cascade ? { cascade: true } : {}),
            } as Query<'TRUNCATE'> as ExecutorQuery,
          );
        }
      } else {
        // A table another table references cannot be TRUNCATEd on
        // MariaDB, and TRUNCATE commits there; DELETE keeps the whole
        // wipe in one transaction.
        steps.push(
          {
            type: 'DELETE',
            ...irBaseOf(e),
            columns: e.columnNames,
          } as Query<'DELETE'> as ExecutorQuery,
        );
      }
      if (e.audit === undefined) continue;
      // Every main row vanishes — no per-key correlation needed (unlike
      // delete()): one bulk UPDATE closes every currently-open replica
      // version, no successors.
      const replica = this._runtime.compiled.get(e.audit.replicaKey)!;
      const t = replica.temporal!;
      steps.push(
        {
          type: 'UPDATE',
          ...irBaseOf(replica),
          columns: replica.columnNames,
          data: { [t.to]: new Date(nextTemporalCutover()) } as never,
          where: { [`@${t.to}`]: t.sentinel },
        } as Query<'UPDATE'> as ExecutorQuery,
      );
    }
    const run = async (txId?: string) => {
      let time = 0;
      let isSlow = false;
      // The audited rows those actions remove or change, read before
      // the rows go, as delete() reads them.
      let dependents: AuditSnapshot[] = [];
      if (actions) {
        const all = await this._executor.execute<Row>(
          {
            type: 'SELECT',
            ...irBaseOf(c),
            columns: c.columnNames,
            projection: Object.fromEntries(
              c.columnNames.map((col) => [`@${col}`, true]),
            ),
          } as Query<'SELECT'>,
          txId,
        );
        time += all.time;
        isSlow ||= all.isSlow;
        dependents = await this.__auditDependents(all.data, 'delete', txId);
      }
      for (const q of steps) {
        const r = await this._executor.execute<Row>(q, txId);
        time += r.time;
        isSlow ||= r.isSlow;
      }
      await this.__auditReconcile(dependents, txId);
      return { time, isSlow };
    };
    const res = steps.length > 1 || actions
      ? await this._withTx(run)
      : await run();
    this._emitCall('TRUNCATE', res.time, res.isSlow, id);
    // Cascading — same reason as delete(); doubly so when `cascade:
    // true` itself asked the database to cascade, which empties every
    // referencing table whatever its foreign key's action.
    await this._invalidateCache(true);
    for (const e of referencing) await this._invalidateCache(true, e.key);
    return makeResult({
      id,
      op: 'TRUNCATE',
      txId: this._txId,
      count: 0,
      time: res.time,
      isSlow: res.isSlow,
    });
  }

  /** The TABLE entities holding a foreign key to this one, directly or
   * through another table, each before any table it references. A key
   * onto columns that are not exactly the primary key or a `unique`
   * group of its target has no database constraint and is not followed. */
  private __referencingTables(): CompiledEntity[] {
    const out: CompiledEntity[] = [];
    const seen = new Set([this._compiled.key]);
    const visit = (key: string): void => {
      const target = this._runtime.compiled.get(key)!.def as {
        primaryKeys?: readonly string[];
        uniques?: Record<string, readonly string[]>;
      };
      const keys = [
        target.primaryKeys ?? [],
        ...Object.values(target.uniques ?? {}),
      ];
      for (const rel of this._runtime.reverseMap.get(key)?.values() ?? []) {
        const source = this._runtime.compiled.get(rel.sourceKey);
        const cols = Object.keys(rel.on);
        if (
          source === undefined || source.def.type !== 'TABLE' ||
          seen.has(source.key) ||
          !keys.some((set) =>
            set.length === cols.length && set.every((c) => cols.includes(c))
          )
        ) continue;
        seen.add(source.key);
        visit(source.key);
        out.push(source);
      }
    };
    visit(this._compiled.key);
    return out;
  }

  // findByHash was deliberately REMOVED: hashed columns filter
  // transparently — `find({ '@email': plaintext })` rewrites to
  // digest equality on the sibling, with the same beforeWrite
  // normalization the write path applies (and composes with $or,
  // joins, update()/delete() filters — which the method never did).

  // ───────────────────────────────────────────────────────────────────
  // Write helpers
  // ───────────────────────────────────────────────────────────────────

  /**
   * Every unique key set the entity DECLARES — the primary key plus
   * each `unique: { … }` group. This is exactly what NORM can reason
   * about without introspecting the live database, and (because the
   * Migrator owns the schema from these same declarations) what a
   * norm-managed database actually carries.
   */
  private __declaredKeySets(): string[][] {
    const def = this._compiled.def as {
      primaryKeys?: readonly string[];
      uniques?: Record<string, readonly string[]>;
    };
    const out: string[][] = [];
    if (def.primaryKeys !== undefined && def.primaryKeys.length > 0) {
      out.push([...def.primaryKeys]);
    }
    for (const cols of Object.values(def.uniques ?? {})) {
      if (cols.length > 0) out.push([...cols]);
    }
    return out;
  }

  /** True when a declared key set covers EXACTLY `cols` (order- and
   * duplicate-insensitive) — i.e. an index the engine can infer an
   * `ON CONFLICT (cols)` arbiter from. */
  private __hasDeclaredKeySet(cols: ReadonlyArray<string>): boolean {
    const want = new Set(cols);
    return this.__declaredKeySets().some((set) =>
      set.length === want.size && set.every((col) => want.has(col))
    );
  }

  /**
   * Pre-flight scope guard for a scoped upsert — the dialect-independent
   * half of scoped conflict matching.
   *
   * The ON CONFLICT target cannot carry the isolation guarantee by
   * itself: Postgres/SQLite only honour a target that matches a real
   * index, and MariaDB's `ON DUPLICATE KEY UPDATE` ignores the target
   * altogether and matches on ANY unique key of the table. So before the
   * statement runs we ask the database directly: does a row this INSERT
   * could collide with live OUTSIDE the active scope? Collision
   * candidates are the effective conflict target (only while it is NOT
   * already scope-covered — a scoped target can only ever match in
   * scope) plus every DECLARED unique group / primary key that the
   * payload fully supplies, which is precisely the set MariaDB would
   * match on. Sets that contain the whole scope are skipped: matching
   * them is in-scope by construction.
   *
   * The comparison runs IN the database (`scopeCol <> value OR
   * scopeCol IS NULL`), never in JS, so dialect readback coercion
   * cannot produce a false accusation. Only existence is fetched —
   * no other scope's data is read back.
   *
   * Cost: this is ONE EXTRA `SELECT` round-trip on every scoped upsert
   * that reaches it (a scoped upsert is therefore probe + write, two
   * statements, where an unscoped one is a single write). It returns
   * early — no query — only when the payload gives it nothing to check:
   * every candidate key set is either wholly inside the scope (skipped
   * above) or has no row supplying comparable (defined, non-NULL,
   * non-expression) values. It still fires on the recommended per-scope
   * UNIQUE shape whenever the payload also carries a primary key or other
   * declared key the engine could match on. A single-column key folds the
   * whole batch into one `$in`; a composite key contributes one `AND`
   * group per row, so the probe predicate grows with batch size.
   *
   * Concurrency: this is a check-then-act, so a row inserted by another
   * scope between the probe and the statement is NOT caught. The write
   * then proceeds and — per the target's own matching rules — may
   * overwrite the racing row, or, when the conflict key is globally
   * unique and the engine matches on it alone (e.g. a document store, or
   * MariaDB's any-unique-key match), adopt it into the active scope by
   * setting the auto-filled scope value onto it. A per-scope UNIQUE —
   * which also lets the target fold — closes that window at the schema
   * level and is the only way to get atomic isolation here.
   *
   * @throws {@link NormQueryError} `SCOPE_VIOLATION` when a conflicting
   *   row lives outside the active scope.
   */
  private async __assertUpsertInScope(
    rows: Row[],
    conflictCols: ReadonlyArray<string>,
    scopedTarget: boolean,
    scopeMatchCols: ReadonlyArray<string>,
    id: string,
  ): Promise<void> {
    const c = this._compiled;
    const candidates: string[][] = [];
    const addCandidate = (cols: ReadonlyArray<string>): void => {
      if (cols.length === 0) return;
      // Contains the whole scope → can only match in scope.
      if (scopeMatchCols.every((s) => cols.includes(s))) return;
      const dup = candidates.some((k) =>
        k.length === cols.length && k.every((x) => cols.includes(x))
      );
      if (!dup) candidates.push([...cols]);
    };
    if (!scopedTarget) addCandidate(conflictCols);
    for (const set of this.__declaredKeySets()) addCandidate(set);
    if (candidates.length === 0) return;

    // A key column that is NULL or DB-evaluated (expression marker)
    // cannot be compared here: NULLs never collide in a unique index,
    // and an expression's value is not known until the engine runs it.
    const usable = (cols: string[]) =>
      rows.filter((r) =>
        cols.every((col) => {
          const v = r[col];
          return v !== undefined && v !== null && !isExpressionValue(v);
        })
      );
    const matches: Row[] = [];
    for (const cols of candidates) {
      const hits = usable(cols);
      if (hits.length === 0) continue;
      if (cols.length === 1) {
        // Single-column key: one `$in` covers the whole batch, but for
        // each value that spells a column, compared on its own as data.
        const col = cols[0]!;
        const values = [...new Set(hits.map((r) => r[col]))];
        const plain = values.filter((v) => !spellsColumn(v));
        for (const v of values.filter(spellsColumn)) {
          matches.push({ [`@${col}`]: asData(v) });
        }
        if (plain.length > 0) {
          matches.push({
            [`@${col}`]: plain.length === 1
              ? { $eq: plain[0] }
              : { $in: plain },
          });
        }
      } else {
        for (const r of hits) {
          const bag: Row = {};
          for (const col of cols) bag[`@${col}`] = { $eq: dataOperand(r[col]) };
          matches.push(bag);
        }
      }
    }
    if (matches.length === 0) return;

    // "Outside the scope" = any scope column differing from the value
    // this write carries. `<> value` is UNKNOWN for a NULL row, so the
    // IS NULL arm is required to catch scope-less rows.
    const outOfScope: Row[] = [];
    for (const col of scopeMatchCols) {
      const value = rows[0]?.[col];
      if (value === undefined || isExpressionValue(value)) continue;
      if (value === null) {
        outOfScope.push({ [`@${col}`]: { $null: false } });
      } else {
        outOfScope.push({ [`@${col}`]: { $ne: dataOperand(value) } });
        outOfScope.push({ [`@${col}`]: { $null: true } });
      }
    }
    if (outOfScope.length === 0) return;

    const q = {
      type: 'SELECT',
      ...this._irBase(),
      columns: c.columnNames,
      projection: Object.fromEntries(
        scopeMatchCols.map((col) => [`@${col}`, true]),
      ),
      where: {
        $and: [
          matches.length === 1 ? matches[0]! : { $or: matches },
          outOfScope.length === 1 ? outOfScope[0]! : { $or: outOfScope },
        ],
      },
      limit: 1,
    } as NormDMLQuery;
    const res = await this._executor.execute<Row>(q);
    this._emitCall('SELECT', res.time, res.isSlow, id);
    if (res.data.length === 0) return;
    const scopeList = scopeMatchCols.map((s) => `'${s}'`).join(', ');
    throw new NormQueryError(
      `${c.key}.upsert(): the write would conflict with a row OUTSIDE ` +
        `the active scope (${scopeList}) — a scoped upsert must never ` +
        `adopt or overwrite another scope's row. Declare a per-scope ` +
        `UNIQUE covering (${scopeList}, ` +
        `${conflictCols.map((k) => `'${k}'`).join(', ')}) so conflicts ` +
        `can only match within the scope, use a conflict key that is ` +
        `unique per scope, or run the upsert on an unscoped handle.`,
      { entity: c.key, code: 'SCOPE_VIOLATION' },
    );
  }

  /** Insert/upsert write pipeline up to (and including) encryption. */
  private async __writeRows(
    payload: Row[],
    isBatch: boolean,
    op: 'insert' | 'upsert',
  ): Promise<Row[]> {
    // beforeInsert row hook, per row.
    const hook = (this._compiled.hooks as { beforeInsert?: unknown })
      ?.beforeInsert;
    if (typeof hook === 'function') {
      for (let i = 0; i < payload.length; i++) {
        const replacement = await this._runHook(
          'beforeInsert',
          () => (hook as (r: Row) => Row | void)(payload[i]!),
        );
        if (replacement !== undefined) payload[i] = replacement as Row;
      }
    }
    return await this.__prepareValidated(payload, isBatch, op);
  }

  /**
   * Shared write steps: JS defaults of absent pick-list columns →
   * beforeWrite column transforms → strip caller-supplied expression
   * markers from the validation view → GENERATED-GUARDIAN validation →
   * merge markers back + post-validation defaults (expressions +
   * scope-excluded system columns, each through beforeWrite and then
   * its column's guardian) → on insert/upsert, every NOT NULL column
   * outside the pick-list has a value → encrypt + hash.
   */
  private async __prepareValidated(
    payload: Row[],
    isBatch: boolean,
    op: 'insert' | 'upsert' | 'update',
  ): Promise<Row[]> {
    const c = this._compiled;
    const defaults = op === 'update' ? c.updateDefaults : c.insertDefaults;

    // A default goes in where the caller left the column out, then
    // beforeWrite transforms (present values only; markers skipped).
    const transformed = payload.map((row) => {
      let out = row;
      for (const [col, d] of defaults) {
        if (out[col] !== undefined) continue;
        if (out === row) out = { ...row };
        out[col] = typeof d === 'function' ? (d as () => unknown)() : d;
      }
      for (const [col, fn] of c.beforeWrite) {
        const v = out[col];
        if (v === null || v === undefined) continue;
        if (isExpressionValue(v)) continue;
        if (out === row) out = { ...row };
        out[col] = fn(v);
      }
      return out;
    });

    // Prepare validation views. Two jobs per row:
    // 1. DROP explicit-undefined keys — "not provided" must never
    //    become SET NULL (the guardian's optional handler would pass
    //    undefined through to the IR).
    // 2. Extract caller-supplied expression markers (DB-evaluated —
    //    the Guardian validates JS values only). Markers BYPASS the
    //    strict guardian, so its shape rules are re-imposed here:
    //    only guardian-included (in-scope, declared, non-norm-owned)
    //    columns may carry one, and NEVER an encrypted column (the
    //    database would compute and store plaintext, skipping the
    //    hash sibling).
    const writable = op === 'update' ? c.updatableColumns : c.insertableColumns;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    const markers: Array<Row | undefined> = [];
    const markerIssues: ValidationIssue[] = [];
    const views = transformed.map((row, i) => {
      let extracted: Row | undefined;
      let view = row;
      const ensureCopy = () => {
        if (view === row) view = { ...row };
      };
      for (const [k, v] of Object.entries(row)) {
        if (v === undefined) {
          ensureCopy();
          delete view[k];
          continue;
        }
        if (!isExpressionValue(v)) continue;
        const prefix = isBatch ? `[${i}].` : '';
        if (!writable.has(k)) {
          markerIssues.push({
            model: c.key,
            op,
            path: prefix + k,
            message:
              `expression value on unknown or out-of-scope column '${k}'`,
          });
        } else if (c.localEncrypted.has(k)) {
          markerIssues.push({
            model: c.key,
            op,
            path: prefix + k,
            message:
              `expression values are evaluated by the database and would ` +
              `bypass encryption, storing plaintext — use a literal or a ` +
              `local generator instead`,
          });
        }
        extracted ??= {};
        // A number computed by the database and written to a text column
        // is stored as text by the SQL engines; MongoDB would store the
        // number itself. Ask for the text form so every engine stores it.
        extracted[k] = NUMERIC_EXPRESSIONS.has(v.$$_expression) &&
            TEXT_TYPES.has(specs[k]?.type ?? '')
          ? { $$_expression: 'TO_STRING', args: v }
          : v;
        ensureCopy();
        delete view[k];
      }
      markers.push(extracted);
      return view;
    });
    if (markerIssues.length > 0) {
      throw new NormValidationError({ issues: markerIssues });
    }

    // Guardian validation.
    const parsed = validateRows(
      c.guardians![op === 'update' ? 'update' : 'insert'],
      views,
      { model: c.key, op },
      isBatch,
      c.localEncrypted,
    );

    // Merge markers back + post-validation defaults (expression
    // defaults and scope-excluded system defaults), then encrypt.
    const postDefaults = op === 'update'
      ? c.postUpdateDefaults
      : c.postInsertDefaults;
    const dayColumns = this._storedDayColumns();
    const mongoInsert = op === 'insert' &&
      this._executor.capabilities.dialect === 'mongo';
    // A Mongo insert document cannot evaluate `DATE_ADD`: the instant
    // columns get it computed here, one clock reading per call.
    const now = new Date();
    const instantColumns = mongoInsert
      ? Object.keys(specs).filter((col) =>
        DATE_TYPES.has(specs[col]!.type) && specs[col]!.type !== 'DATE' &&
        !c.localEncrypted.has(col)
      )
      : [];
    const required = op === 'update' ? [] : this.__requiredOutsidePickList();
    const secret = this._runtime.crypto.secret;
    // Every row is checked before one error is thrown, as the entity
    // guardian checks every row of a batch.
    const issues: ValidationIssue[] = [];
    const out: Row[] = [];
    for (let i = 0; i < parsed.length; i++) {
      let row = parsed[i]!;
      if (markers[i] !== undefined) row = { ...row, ...markers[i] };
      for (const [col, d] of postDefaults) {
        if (row[col] !== undefined) continue;
        let v = typeof d === 'function' ? (d as () => unknown)() : d;
        // The entity guardian never saw this column: the default takes
        // beforeWrite, then the column's own guardian, as a value in the
        // pick-list does, and what the guardian returns is stored.
        const fn = c.beforeWrite.get(col);
        if (fn !== undefined && v != null && !isExpressionValue(v)) v = fn(v);
        const guard = c.defaultGuards.get(col);
        row[col] =
          guard !== undefined && v !== undefined && !isExpressionValue(v)
            ? parseDefault(
              guard,
              v,
              { model: c.key, op },
              (isBatch ? `[${i}].` : '') + col,
              issues,
              c.localEncrypted.has(col),
            )
            : v;
      }
      for (const col of required) {
        if (row[col] !== undefined) continue;
        issues.push({
          model: c.key,
          op,
          path: (isBatch ? `[${i}].` : '') + col,
          message: `is NOT NULL and has no value: it is outside the insert ` +
            `pick-list, and no default or scope value fills it`,
        });
      }
      for (const col of c.localEncrypted) {
        const v = row[col];
        if (typeof v !== 'string' || secret === undefined) continue;
        if (!await isStampedWith(v, secret)) continue;
        issues.push({
          model: c.key,
          op,
          path: (isBatch ? `[${i}].` : '') + col,
          message: `is already encrypted with this database's key: write the ` +
            `plaintext, which a read with 'decrypt: false' does not return`,
        });
      }
      if (issues.length > 0) continue;
      for (const col of dayColumns) {
        const v = row[col];
        if (v instanceof Date) row[col] = utcDay(v);
        else if (isExpressionValue(v)) row[col] = dayOf(v, mongoInsert, now);
      }
      for (const col of instantColumns) {
        const v = row[col];
        if (isExpressionValue(v) && v.$$_expression === 'DATE_ADD') {
          row[col] = addedDate(v.args, now) ?? v;
        }
      }
      out.push(await this.__encryptRow(row));
    }
    if (issues.length > 0) throw new NormValidationError({ issues });
    return out;
  }

  /**
   * The NOT NULL columns outside the insert pick-list that only a norm
   * default can fill. Left out: a hash sibling, which follows its source;
   * the temporal period columns; a column the active scope sets to a
   * value; and a primary key column, which the database may generate
   * without norm knowing (the SQLite rowid, identity, auto-increment).
   */
  private __requiredOutsidePickList(): string[] {
    const c = this._compiled;
    const specs = c.def.columns as Record<string, ColumnSpec>;
    const filled = new Set<string>([
      ...((c.def as { primaryKeys?: readonly string[] }).primaryKeys ?? []),
      ...c.hashSiblings.values(),
      ...(c.temporal !== undefined ? [c.temporal.from, c.temporal.to] : []),
    ]);
    for (const [col, v] of this._scopeForOp() ?? []) {
      if (v !== null) filled.add(col);
    }
    return c.columnNames.filter((col) =>
      specs[col]!.disableInsert === true && specs[col]!.nullable !== true &&
      !filled.has(col)
    );
  }

  /** Encrypt encrypted columns (canonicalized plaintext of ANY
   * logical type) + compute SHA-256 hash siblings + digest one-way
   * `Column.hash(algo)` columns in place. */
  private async __encryptRow(row: Row): Promise<Row> {
    const c = this._compiled;
    if (c.localEncrypted.size === 0 && c.digestColumns.size === 0) return row;
    const crypto = this._runtime.crypto;
    const out: Row = { ...row };
    const specs = c.def.columns as Record<string, ColumnSpec>;
    for (const name of c.localEncrypted) {
      const plain = out[name];
      if (plain === undefined) continue;
      if (plain === null) {
        // Clearing the column clears its hash sibling too — a stale
        // digest would match rows whose plaintext is gone.
        const hashCol = c.hashSiblings.get(name);
        if (hashCol !== undefined) out[hashCol] = null;
        continue;
      }
      if (isExpressionValue(plain)) {
        // Defense in depth — __prepareValidated rejects these before
        // they can reach this point.
        throw new Error(
          `Encrypted column '${name}' on entity '${c.key}' received an ` +
            `expression value — the database would store plaintext.`,
        );
      }
      // The Guardian already validated the logical type; this maps it
      // to the canonical string form encryption operates on.
      const canonical = canonicalizePlain(plain, specs[name]!.type);
      const secret = this._requireSecret();
      out[name] = await crypto.encrypt(canonical, secret, crypto.algorithm);
      const hashCol = c.hashSiblings.get(name);
      if (hashCol !== undefined) {
        // Siblings are keyed whenever a pepper is configured.
        out[hashCol] = await digestOf(
          crypto,
          canonical,
          SIBLING_HASH_ALGORITHM,
          crypto.keyedHash !== undefined,
        );
      }
    }
    for (const [name, algorithm] of c.digestColumns) {
      const plain = out[name];
      if (plain === undefined || plain === null) continue;
      if (isExpressionValue(plain)) {
        throw new Error(
          `Digest column '${name}' on entity '${c.key}' received an ` +
            `expression value — the database would store plaintext.`,
        );
      }
      const canonical = canonicalizePlain(plain, specs[name]!.type);
      out[name] = algorithm === 'PBKDF2'
        ? await crypto.pbkdf2Hash(canonical)
        : await digestOf(
          crypto,
          canonical,
          algorithm,
          c.keyedDigests.has(name),
        );
      if (
        algorithm !== 'PBKDF2' && crypto.legacyHashes &&
        c.keyedDigests.has(name)
      ) {
        const legacy = LEGACY_DIGESTS.get(out) ?? {};
        legacy[name] = await digestOf(crypto, canonical, algorithm, false);
        LEGACY_DIGESTS.set(out, legacy);
      }
    }
    return out;
  }

  /** RETURNING pipeline: date decode → decrypt → masks → hidden strip →
   * afterRead column transforms → afterRead row hook. Masks compute
   * from the DECODED stored value (before the source's own afterRead —
   * same input as the read path) and survive the hidden strip even
   * when their source does not. */
  private async __finishReturning(
    rows: Row[],
    decrypt: boolean,
  ): Promise<ReadRowOf<D>[]> {
    const c = this._compiled;
    // A MongoDB write returns the document as stored: with its own `_id`
    // and any field another writer added, and without the fields it
    // never had. SQL RETURNING carries the declared columns, NULL for a
    // missing one.
    if (this._executor.capabilities.dialect === 'mongo') {
      const declared = new Set(c.columnNames);
      for (const row of rows) {
        for (const key of Object.keys(row)) {
          if (!declared.has(key)) delete row[key];
        }
        for (const col of c.columnNames) row[col] ??= null;
      }
    }
    this._decodeDateColumns(rows);
    this._decodeJsonColumns(rows);
    this._decodeScalarColumns(rows);
    if (decrypt) rows = await this._decryptRows(rows);
    this._applyEntityMasks(c, rows, decrypt);
    if (c.returningStrip !== undefined) {
      for (const row of rows) {
        for (const col of c.returningStrip) delete row[col];
      }
    }
    if (c.afterRead.size > 0) {
      for (const row of rows) {
        for (const [col, fn] of c.afterRead) {
          if (!decrypt && c.localEncrypted.has(col)) continue;
          const v = row[col];
          if (v === null || v === undefined) continue;
          row[col] = fn(v);
        }
      }
    }
    await this._runAfterReadHook(rows);
    return rows as ReadRowOf<D>[];
  }

  /** Build a QueryFilter equating each PK column to its value. */
  protected _pkWhere(pk: Row): QueryFilter {
    const def = this._compiled.def as unknown as TableDefinition;
    const where: Record<`@${string}`, unknown> = {};
    for (const name of def.primaryKeys as readonly string[]) {
      where[`@${name}`] = asData(pk[name]);
    }
    return where as QueryFilter;
  }
}

// =============================================================================
// QueryAccessor — stored client-side SELECTs (QUERY entities)
// =============================================================================

/**
 * Accessor for a QUERY entity — a stored, client-side SELECT. Terminal
 * (not joinable): only pagination (`limit`/`offset`) may be overlaid,
 * and rows come back RAW (no decryption — a stored query has no column
 * provenance). The `afterRead` hook still runs. Obtained from
 * `db.repo(key)`.
 */
export class QueryAccessor<D extends AnyDef> {
  private readonly __compiled: CompiledEntity;
  private readonly __executor: Executor;
  private readonly __runtime: Runtime;
  private readonly __txId: string | undefined;

  /**
   * Internal — a `QueryAccessor` is returned by `db.query(...)`, not
   * constructed directly.
   * @param runtime - The compiled registry (shared).
   * @param compiled - The entity the stored query is bound to.
   * @param executor - The engine seam it re-issues the SELECT against.
   * @param txId - Set when the query runs inside a transaction.
   */
  public constructor(
    runtime: Runtime,
    compiled: CompiledEntity,
    executor: Executor,
    txId?: string,
  ) {
    this.__runtime = runtime;
    this.__compiled = compiled;
    this.__executor = executor;
    this.__txId = txId;
  }

  /** The definition this accessor is bound to. */
  public get definition(): D {
    return this.__compiled.def as unknown as D;
  }

  /**
   * Manually drop this stored query's cached reads (and any VIEW / QUERY
   * that reads from it). No-op when the `Norm` has no `cache` configured.
   */
  public clearCache(): Promise<void> {
    return this.__runtime.cache?.invalidate(this.__compiled.key) ??
      Promise.resolve();
  }

  /**
   * Re-issue the stored SELECT, optionally overriding pagination.
   * Result rows come back RAW — stored queries lack column
   * provenance, so ciphertext is not decrypted. The afterRead row
   * hook still runs per row.
   *
   * @throws {@link NormQueryError} When `limit` or `offset` is not a whole
   *   number, zero or more (`INVALID_PAGING`).
   * @throws {@link NormHookError} When the entity's `afterRead` hook throws.
   */
  public async find(
    opts: { limit?: number; offset?: number; noCache?: boolean } = {},
  ): Promise<NormResult<RowOf<D>[]>> {
    const id = ulid();
    const base = (this.__compiled.def as unknown as QueryDefinition).query;
    const key = this.__compiled.key;
    assertPaging(`${key}.find()`, key, opts.limit, opts.offset);
    // Caller override → stored IR's own limit → entity default (10);
    // 0 = UNBOUNDED with a warning event per read.
    const effLimit = opts.limit ?? base.limit ??
      (this.__compiled.def as { defaultPageSize?: number })
        .defaultPageSize ??
      10;
    if (effLimit === 0) {
      this.__runtime.emit(
        'warning',
        this.__compiled.key,
        'SELECT',
        'unbounded-read',
        `${this.__compiled.key}.find() running UNBOUNDED ` +
          `(defaultPageSize/limit 0) — fetches every row.`,
      );
    }
    const { limit: _baseLimit, ...baseSansLimit } = base;
    const q: Query<'SELECT'> = {
      ...baseSansLimit,
      ...(effLimit !== 0 ? { limit: effLimit } : {}),
      ...(typeof opts.offset === 'number' ? { offset: opts.offset } : {}),
    };

    // Read cache: a stored QUERY is a single terminal read (never norm-
    // joined) whose namespace is pruned when any of its source tables is
    // written. Rows come back raw (no decrypt), so the decrypt flag is a
    // constant here.
    const cache = this.__runtime.cache;
    const cacheable = cache !== undefined &&
      cache.enabledFor(this.__compiled.key) && this.__txId === undefined &&
      opts.noCache !== true;
    let cacheKey: CacheSlot | undefined;
    if (cacheable) {
      const key = await cache!.keyFor(this.__compiled.key, q, false);
      const cached = await cache!.get<{ data: Row[]; count: number }>(
        this.__compiled.key,
        key,
      );
      if (cached !== undefined) {
        this.__runtime.emit('cacheHit', this.__compiled.key, 'SELECT', id);
        return makeResult<RowOf<D>[]>({
          id,
          op: 'SELECT',
          txId: this.__txId,
          count: cached.count,
          time: 0,
          isSlow: false,
          data: cached.data as RowOf<D>[],
        });
      }
      cacheKey = await cache!.slot(this.__compiled.key, key);
    }

    const res = await this.__executor.execute<Row>(q);
    this.__runtime.emit(
      'call',
      this.__compiled.key,
      'SELECT',
      res.time,
      res.isSlow,
      id,
    );
    const rows = res.data;
    const hook = (this.__compiled.hooks as { afterRead?: unknown })
      ?.afterRead;
    if (typeof hook === 'function') {
      for (let i = 0; i < rows.length; i++) {
        try {
          // Awaited — an async hook must neither leak Promise objects
          // into rows nor bypass the NormHookError wrap on rejection.
          const replacement = await (hook as (
            row: Row,
          ) => Row | void | Promise<Row | void>)(rows[i]!);
          if (replacement !== undefined) rows[i] = replacement as Row;
        } catch (cause) {
          throw new NormHookError(
            { model: this.__compiled.key, hook: 'afterRead' },
            cause instanceof Error ? cause : new Error(String(cause)),
          );
        }
      }
    }
    if (cacheKey !== undefined) {
      await cache!.set(this.__compiled.key, cacheKey, {
        data: rows,
        count: rows.length,
      });
    }
    return makeResult<RowOf<D>[]>({
      id,
      op: 'SELECT',
      txId: this.__txId,
      count: rows.length,
      time: res.time,
      isSlow: res.isSlow,
      data: rows as RowOf<D>[],
    });
  }
}

// =============================================================================
// Module-level helpers
// =============================================================================

/**
 * A filter on a JSON column. An object is the value to compare with,
 * unless it is non-empty and every key starts with `$`: then it is a
 * bag of operators, and `{ $eq: value }` forces the value reading. The
 * value is bound whole, as a write binds it, and each engine compares
 * in its own way. A list of values becomes one `$eq` or `$ne` per
 * value, returned in `and`, since a list holds no bound object.
 */
function jsonCondition(
  key: string,
  value: unknown,
): { cond: unknown; and: Row[] } {
  const isValue = (v: unknown) =>
    v !== null && typeof v === 'object' && !(v instanceof Date) &&
    !isExpressionValue(v);
  const bind = (v: unknown) =>
    isValue(v) ? { $$_expression: 'LITERAL', args: v } : v;
  const each = (op: '$eq' | '$ne', list: unknown[]) =>
    list.map((v) => ({ [key]: { [op]: bind(v) } }));
  if (Array.isArray(value)) {
    return value.some(isValue)
      ? { cond: undefined, and: [{ $or: each('$eq', value) }] }
      : { cond: value, and: [] };
  }
  if (!isValue(value)) return { cond: value, and: [] };
  const keys = Object.keys(value as Row);
  if (keys.length === 0 || !keys.every((k) => k.startsWith('$'))) {
    return { cond: { $eq: bind(value) }, and: [] };
  }
  const cond: Row = {};
  const and: Row[] = [];
  for (const [op, v] of Object.entries(value as Row)) {
    if (op === '$eq' || op === '$ne') cond[op] = bind(v);
    else if (op === '$in' && Array.isArray(v) && v.some(isValue)) {
      and.push({ $or: each('$eq', v) });
    } else if (op === '$nin' && Array.isArray(v) && v.some(isValue)) {
      and.push(...each('$ne', v));
    } else cond[op] = v;
  }
  return { cond: Object.keys(cond).length > 0 ? cond : undefined, and };
}

/** The one relation alias every `@Alias.@col` key of a filter clause
 * names, or `undefined` when a key names a local column or the keys
 * name more than one alias. */
function clauseAlias(clause: unknown): string | undefined {
  const aliases = new Set<string | undefined>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith('@')) {
        const dot = key.indexOf('.@');
        aliases.add(dot === -1 ? undefined : key.slice(1, dot));
      } else if (key === '$and' || key === '$or') walk(value);
    }
  };
  walk(clause);
  return aliases.size === 1 ? [...aliases][0] : undefined;
}

/** A filter clause on one relation, its `@Alias.@col` keys rewritten as
 * the related entity's own `@col`, for that relation's EXISTS subquery. */
function withoutAlias(clause: unknown, alias: string): unknown {
  if (Array.isArray(clause)) return clause.map((c) => withoutAlias(c, alias));
  if (clause === null || typeof clause !== 'object') return clause;
  const prefix = `@${alias}.@`;
  return Object.fromEntries(
    Object.entries(clause).map(([key, value]) =>
      key.startsWith(prefix)
        ? [`@${key.slice(prefix.length)}`, value]
        : key === '$and' || key === '$or'
        ? [key, withoutAlias(value, alias)]
        : [key, value]
    ),
  );
}

/** A `limit` or `offset` the caller passed must be a whole number, zero
 * or more.
 *
 * @throws {@link NormQueryError} `INVALID_PAGING` otherwise. */
function assertPaging(
  call: string,
  entity: string,
  limit: unknown,
  offset: unknown,
): void {
  const given = { limit: limit ?? undefined, offset: offset ?? undefined };
  for (const [name, value] of Object.entries(given)) {
    if (
      value === undefined || (Number.isInteger(value) && value as number >= 0)
    ) {
      continue;
    }
    throw new NormQueryError(
      `${call}: ${name} must be a whole number, zero or more; ` +
        `got ${String(value)}.`,
      { entity, subject: name, code: 'INVALID_PAGING' },
    );
  }
}

/** The error `find()`, `findAndLock()`, `update()` and `delete()` share
 * for an `@Alias.@col` ref whose alias is no relation of the entity. */
function unknownRelation(entity: string, alias: string): NormQueryError {
  return new NormQueryError(
    `Unknown relation alias '${alias}' on '${entity}': not a ` +
      `foreign key or reverse relation.`,
    { entity, subject: alias, code: 'UNKNOWN_RELATION' },
  );
}

/** An UPDATE, a DELETE or a locking read joins nothing, so its filter
 * keys can only be the entity's own columns. A value spelled
 * `'@Alias.@col'` is not checked here: an UPDATE or DELETE has no such
 * column and compares it as text.
 *
 * @throws {@link NormQueryError} For an `@Alias.@col` key:
 *   `INVALID_FILTER` when `Alias` is a relation of the entity,
 *   `UNKNOWN_RELATION` when it is not. */
function assertOwnColumns(
  compiled: CompiledEntity,
  runtime: Runtime,
  op: 'update' | 'delete' | 'findAndLock',
  filter: unknown,
): void {
  const entity = compiled.key;
  const fks = (compiled.def as { foreignKeys?: Record<string, unknown> })
    .foreignKeys ?? {};
  const reverseEntries = runtime.reverseMap.get(entity);
  walkJoinRefs(filter, (alias, col, position) => {
    if (position !== 'key') return;
    if (!(alias in fks) && !reverseEntries?.has(alias)) {
      throw unknownRelation(entity, alias);
    }
    throw new NormQueryError(
      `${entity}.${op}(): filter key '@${alias}.@${col}' reads through ` +
        `'${alias}'. ${op}() filters on the entity's own columns only: ` +
        `find the rows first, then ${
          op === 'findAndLock' ? 'lock' : op
        } them by key.`,
      { entity, subject: `${alias}.${col}`, code: 'INVALID_FILTER' },
    );
  });
}

/** Walk a filter/orderBy structure, invoking
 * `visit(alias, col, position)` for every `@<Alias>.@<col>` reference —
 * in KEY position (`{'@Author.@createdAt': ...}`) AND in VALUE position
 * (`{'@publishedAt': {$gt: '@Author.@createdAt'}}`, `$in` elements).
 * The filterable guard (`__walkFilterableRefs`) treats both positions
 * as column refs, so the join planner MUST plan a join for both or a
 * value-position cross-column filter passes the guard yet reaches the
 * translator with no join block (an opaque error, or silently-wrong
 * results on string-typed columns). The POSITION is reported because
 * the two are not interchangeable for an unprojected to-many alias:
 * a key-position ref lifts into a correlated `$exists`, a
 * value-position one cannot (see `visitAliasRef`). A value-position ref
 * also gets the operator it is the operand of, when it is one. Recurses
 * into every value. */
function walkJoinRefs(
  obj: unknown,
  visit: (
    alias: string,
    col: string,
    position: 'key' | 'value',
    op?: string,
  ) => void,
  op?: string,
): void {
  if (obj === null || obj === undefined) return;
  if (typeof obj === 'string') {
    // Value-position column ref (operator RHS / $in element).
    if (obj.startsWith('@')) visitJoinRef(obj.slice(1), 'value', visit, op);
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) walkJoinRefs(item, visit);
    return;
  }
  if (typeof obj !== 'object') return;
  // Data, never a reference.
  if (isExpressionValue(obj) && obj.$$_expression === 'LITERAL') return;
  for (const [k, v] of Object.entries(obj as Row)) {
    // Key-position joined ref.
    if (k.startsWith('@')) visitJoinRef(k.slice(1), 'key', visit);
    // Recurse into EVERY value — operator bags, arrays, and string
    // values may all carry joined column refs.
    walkJoinRefs(v, visit, k);
  }
}

/** Emit `visit(alias, col, position, op)` for a stripped `@`-less
 * `Alias.@col` ref; a bare local-column ref (no `.@`) needs no join and
 * is ignored. */
function visitJoinRef(
  stripped: string,
  position: 'key' | 'value',
  visit: (
    alias: string,
    col: string,
    position: 'key' | 'value',
    op?: string,
  ) => void,
  op?: string,
): void {
  const dotIdx = stripped.indexOf('.@');
  if (dotIdx === -1) return;
  visit(stripped.slice(0, dotIdx), stripped.slice(dotIdx + 2), position, op);
}

/** Order two candidate values of a to-one pick the same way on every
 * engine: NULL after every value; numbers, bigints and dates by value;
 * strings by UTF-16 code unit; anything else by its JSON text. */
function comparePick(x: unknown, y: unknown): number {
  if (x === null || x === undefined) {
    return y === null || y === undefined ? 0 : 1;
  }
  if (y === null || y === undefined) return -1;
  const [a, b] = [x, y].map((v) => v instanceof Date ? v.getTime() : v);
  const num = (v: unknown) => typeof v === 'number' || typeof v === 'bigint';
  const text = (v: unknown) =>
    typeof v === 'bigint' ? String(v) : JSON.stringify(v);
  const [p, q] = (num(a) && num(b)) ||
      (typeof a === 'string' && typeof b === 'string')
    ? [a, b] as [number, number]
    : [text(a), text(b)];
  return p < q ? -1 : p > q ? 1 : 0;
}

/** Human phrase for the plaintext kind a hashed column accepts —
 * mirrors canonicalizePlain's type dispatch for error messages. */
function plaintextPhrase(plainType: string): string {
  const kind = plainType === 'DATE' || plainType === 'TIMESTAMP'
    ? 'Date'
    : plainType === 'BIGINT'
    ? 'bigint'
    : plainType === 'BOOLEAN'
    ? 'boolean'
    : plainType === 'JSON' || plainType === 'JSONB'
    ? 'object'
    : [
        'INTEGER',
        'INT',
        'TINYINT',
        'SMALLINT',
        'DECIMAL',
        'NUMERIC',
        'FLOAT',
        'DOUBLE',
        'REAL',
        'BIT',
      ].includes(plainType)
    ? 'number'
    : 'string';
  return `accepts plaintext ${kind}`;
}
