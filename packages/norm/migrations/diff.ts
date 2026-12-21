/**
 * @module
 *
 * `diffSnapshots` — pure snapshot-to-DDL diff. No I/O, no dialect
 * knowledge (the Migrator applies dialect capability checks on the
 * result).
 *
 * NEVER-SILENT rules: drops suppressed by `allowDrop: false` are
 * RETURNED in `blockedDrops`; changes the subsystem cannot express
 * yet (encrypt/digest flips → crypto rebuild, primary-key changes)
 * THROW rather than skip.
 *
 * Renames are hint-driven only (`renamedFrom`) — no heuristics. A
 * pure registry RE-KEY (same physical table under a new entity key)
 * is matched by physical identity and costs zero DDL.
 *
 * @since 1.0.0
 */

import type { Query } from '@tundralibs/oql/types';
import type { DdlQuery } from '../executor.ts';
import type { MigrationAction, RebuildTable } from './rebuild.ts';
import { NormMigrationError } from '../errors/mod.ts';
import type {
  MigrationSnapshot,
  SnapColumn,
  SnapEntity,
  SnapForeignKey,
} from './snapshot.ts';

/** Diff output: ordered actions (DDL + rebuilds) + loud bookkeeping. */
export type DiffResult = {
  readonly actions: MigrationAction[];
  /** `entity` / `entity.column` drops suppressed by allowDrop:false. */
  readonly blockedDrops: string[];
  /** Apply-time hazards worth reading BEFORE applying (e.g. NOT NULL
   * column adds that fail on populated tables). */
  readonly warnings: string[];
};

/** Knobs for diffing two snapshots into migration actions. */
export type DiffOptions = {
  /** Emit DROP actions for removed tables/columns. Default false —
   * drops are surfaced as blocked, not run, unless opted in. */
  readonly allowDrop?: boolean;
  /** Dialect can ALTER column types/nullability and FK constraints in
   * place (executor capabilities). When false, such changes emit a
   * REBUILD_TABLE instead of ALTER pieces. Default true. */
  readonly inPlaceAlter?: boolean;
  /** Target dialect — used to skip a FK's PHYSICAL constraint when
   * this dialect cannot honor it, and on MongoDB to build a unique
   * index again when the nullability of one of its columns changes and
   * to keep the lookup index beside a unique over a nullable column
   * (`diffSnapshots` otherwise stays dialect-agnostic by design). Omit
   * to do none of these (matches historical behavior). See
   * {@linkcode fkPhysicalSkipReason}. */
  readonly dialect?: 'sqlite' | 'postgres' | 'maria' | 'mongo';
  /** The diff runs backwards, as a rollback does: a `renamedFrom` hint
   * on the PREVIOUS side is undone as a rename, so the data moves back
   * with the name instead of being dropped. Default false. */
  readonly reverse?: boolean;
};

/**
 * Why a FK's PHYSICAL constraint can't be honored on `dialect`, or
 * `undefined` if it can — the FK itself (joins, eager projection,
 * reverse relations) is never affected, only the physical DDL
 * constraint. Best-effort degrade, never throw, per OQL's compat-layer
 * philosophy (`packages/oql/docs/OQL-Compatibility.md`): MongoDB has no
 * physical FK enforcement at all, so every FK is skipped there.
 * A FK whose target is a VIEW, or columns that are not unique, is
 * skipped on every dialect, before this is asked: see
 * {@linkcode withoutRelationOnlyFks}.
 *
 * SQLite is NOT a special case: `dbSchema` is folded into the physical
 * table name as a prefix (never a separate file), so a FK crossing a
 * `dbSchema` boundary lives in the same physical database as every
 * other table and is enforced like any other constraint.
 */
function fkPhysicalSkipReason(
  dialect: DiffOptions['dialect'],
): string | undefined {
  if (dialect === 'mongo') {
    return 'MongoDB has no physical foreign-key enforcement';
  }
  return undefined;
}

/** One skipped-FK warning, in the shared wording every call site uses. */
function fkSkipWarning(
  entityKey: string,
  alias: string,
  reason: string,
): string {
  return `Entity('${entityKey}').fk.${alias}: physical constraint skipped — ` +
    `${reason}. The relation still works for joins/eager projection.`;
}

/** Physical identity of an entity ("schema.name" | "name"). */
export function physId(e: SnapEntity): string {
  return e.dbSchema === undefined ? e.name : `${e.dbSchema}.${e.name}`;
}

/** The warning text for each {@linkcode fkRelationOnlyCode}. */
const RELATION_ONLY_REASONS = {
  FK_TO_VIEW: 'its target is a VIEW',
  FK_NOT_UNIQUE: 'its target columns are not a primary key or unique group',
} as const;

/** Why no engine can hold `fk` as a constraint, or `undefined` when one
 * can. A VIEW is no constraint target (`FK_TO_VIEW`), and a table is one
 * only through columns that are exactly its primary key or one declared
 * `unique` group, in any order (`FK_NOT_UNIQUE`). `byPhys` maps a
 * physical id to its entity. */
export function fkRelationOnlyCode(
  fk: SnapForeignKey,
  byPhys: ReadonlyMap<string, SnapEntity>,
): keyof typeof RELATION_ONLY_REASONS | undefined {
  const target = byPhys.get(fkTarget(fk));
  if (target === undefined) return undefined;
  if (target.kind === 'VIEW') return 'FK_TO_VIEW';
  const set = (cols: readonly string[]) => JSON.stringify([...cols].sort());
  const referenced = set(fk.references.columns);
  const keys = [
    target.primaryKeys ?? [],
    ...Object.values(target.uniques ?? {}),
  ];
  return keys.some((key) => set(key) === referenced)
    ? undefined
    : 'FK_NOT_UNIQUE';
}

/** `entities` without the foreign keys no engine can hold as a
 * constraint (see {@linkcode fkRelationOnlyCode}): SQLite accepts the
 * DDL and then fails every insert into the child, Postgres refuses it.
 * Such a key is a relation only and no pass may create, drop or rebuild
 * for it. `skipped` is called with the entity key, alias and reason of
 * each one left out. */
function withoutRelationOnlyFks(
  entities: Record<string, SnapEntity>,
  skipped: (entityKey: string, alias: string, reason: string) => void,
): Record<string, SnapEntity> {
  const byPhys = new Map<string, SnapEntity>();
  for (const e of Object.values(entities)) byPhys.set(physId(e), e);
  const out = { ...entities };
  for (const [key, e] of Object.entries(entities)) {
    const kept: Record<string, SnapForeignKey> = {};
    for (const [alias, fk] of Object.entries(e.foreignKeys ?? {})) {
      const code = fkRelationOnlyCode(fk, byPhys);
      if (code !== undefined) skipped(key, alias, RELATION_ONLY_REASONS[code]);
      else kept[alias] = fk;
    }
    if (Object.keys(kept).length !== Object.keys(e.foreignKeys ?? {}).length) {
      out[key] = { ...e, foreignKeys: kept };
    }
  }
  return out;
}

/** OQL's per-type column definition (discriminated: DECIMAL carries
 * precision/scale, VARCHAR carries length, …). */
type OqlColumnDef = Query<'CREATE_TABLE'>['columns'][string];

/** THE one deliberate cast in this module: snapshot columns are
 * type-erased JSON (SnapColumn.type is `string`), so OQL's
 * discriminated per-type union cannot be re-proven statically without
 * a runtime switch over every SQL type. Shape validity is guaranteed
 * upstream — builders emit legal combinations by construction, and
 * hand-built snapshots fail the OQL asserts at ddl() time. */
function columnDef(c: SnapColumn): OqlColumnDef {
  return {
    type: c.type,
    ...(c.length !== undefined ? { length: c.length } : {}),
    ...(c.precision !== undefined ? { precision: c.precision } : {}),
    ...(c.scale !== undefined ? { scale: c.scale } : {}),
    nullable: c.nullable === true,
  } as unknown as OqlColumnDef;
}

/** Physical column facts (markers/hints excluded) for change checks. */
function physicalFacts(c: SnapColumn): string {
  return JSON.stringify(columnDef(c));
}

/** Crypto-relevant markers — a flip means a data-rewriting rebuild. */
function cryptoFacts(c: SnapColumn): string {
  return `${c.encrypt === true}|${c.hash === true}|${c.hashed ?? ''}`;
}

/** Regular index physical name. */
export function indexName(table: string, key: string): string {
  return `ix_${table}_${key}`;
}

/** Unique index physical name. */
export function uniqueIndexName(table: string, key: string): string {
  return `ux_${table}_${key}`;
}

/** Lookup index physical name: the plain index MongoDB gets beside a
 * unique index over a nullable column, which its planner does not use to
 * look a document up by value. `ul_` is a prefix no declared index
 * takes. */
export function lookupIndexName(table: string, key: string): string {
  return `ul_${table}_${key}`;
}

/** FK constraint physical name. */
export function fkName(table: string, alias: string): string {
  return `fk_${table}_${alias}`;
}

/** Column pairing (same-name, then renamedFrom hints) + the flags
 * that decide whether a matched TABLE pair needs a REBUILD. Pure —
 * called from pass 0.5 (to keep FK-drops away from rebuilt tables)
 * and pass 4 (the real emission). */
function pairAndFlags(
  pre: SnapEntity,
  cur: SnapEntity,
  inPlaceAlter: boolean,
  currKey: string,
  reverse: boolean,
  follow: (fk: SnapForeignKey) => SnapForeignKey,
  dialect: DiffOptions['dialect'],
): {
  pairs: Map<string, string>;
  renameColumns: Record<string, string>;
  cryptoChanged: boolean;
  rebuild: boolean;
  typeChanged: boolean;
} {
  const renameColumns: Record<string, string> = {};
  const pairs = new Map<string, string>(); // currCol → prevCol
  for (const col of Object.keys(cur.columns)) {
    if (pre.columns[col] !== undefined) pairs.set(col, col);
  }
  for (const [col, c] of Object.entries(cur.columns)) {
    if (pairs.has(col) || c.renamedFrom === undefined) continue;
    if (
      pre.columns[c.renamedFrom] !== undefined &&
      cur.columns[c.renamedFrom] === undefined
    ) {
      pairs.set(col, c.renamedFrom);
      renameColumns[c.renamedFrom] = col;
    }
  }
  if (reverse) {
    for (const [col, p] of Object.entries(pre.columns)) {
      const back = p.renamedFrom;
      if (back === undefined || cur.columns[col] !== undefined) continue;
      if (cur.columns[back] !== undefined && !pairs.has(back)) {
        pairs.set(back, col);
        renameColumns[col] = back;
      }
    }
  }
  let cryptoChanged = false;
  let alterNeeded = false;
  let typeChanged = false;
  for (const [col, prevCol] of pairs) {
    const c = cur.columns[col]!;
    const p = pre.columns[prevCol]!;
    if (cryptoFacts(c) !== cryptoFacts(p)) {
      if ((c.hashed ?? p.hashed) !== undefined && c.hashed !== p.hashed) {
        // One-way digests have NO plaintext to re-digest from.
        throw new NormMigrationError(
          `Column '${currKey}.${col}': digest algorithm changes cannot ` +
            `be migrated — digests are one-way, the plaintext is gone. ` +
            `Add a new column and backfill from source data instead.`,
          { subject: `${currKey}.${col}`, code: 'DIGEST_IMMUTABLE' },
        );
      }
      cryptoChanged = true;
    } else if (physicalFacts(c) !== physicalFacts(p)) {
      alterNeeded = true;
      typeChanged ||= physicalFacts({ ...c, nullable: p.nullable }) !==
        physicalFacts(p);
    }
  }
  // An audit replica is never a foreign-key target, so renaming its key
  // column stays a RENAME COLUMN, which keeps the primary key on every
  // SQL engine. On MongoDB the `_pk` index stays on the old field, so
  // there the rename rebuilds the collection like any other key change.
  const keyRenames = cur.auditOf !== undefined && dialect !== 'mongo'
    ? renameColumns
    : {};
  const pkChanged = JSON.stringify([...(cur.primaryKeys ?? [])]) !==
    JSON.stringify((pre.primaryKeys ?? []).map((k) => keyRenames[k] ?? k));
  const preFks: Record<string, SnapForeignKey> = {};
  for (const [alias, fk] of Object.entries(pre.foreignKeys ?? {})) {
    preFks[alias] = follow(fk);
  }
  const fkChanged = JSON.stringify(cur.foreignKeys ?? {}) !==
    JSON.stringify(preFks);
  // OQL moves a table INTO a named schema in place. It has no statement
  // for a move out of every schema; the rebuild creates the table there
  // and copies the rows across.
  const unnamed = pre.dbSchema !== undefined && cur.dbSchema === undefined;
  const rebuild = cryptoChanged || pkChanged || unnamed ||
    (!inPlaceAlter && (alterNeeded || fkChanged));
  return { pairs, renameColumns, cryptoChanged, rebuild, typeChanged };
}

/**
 * Retire (never drop) a column an AUDIT replica's source removed:
 * synthesize a `_<col>_` column carrying `renamedFrom: col` — and
 * `nullable: true` when the original was `NOT NULL`, since the source
 * will never supply a value for it again — onto a COPY of `cur`'s
 * columns. The underscore-wrapped name survives a later re-add of a
 * column with the ORIGINAL name (a fresh mirror, unrelated to the
 * frozen history) — though not a SECOND retirement of the same name,
 * which would collide with the still-frozen column from the first.
 *
 * Deliberately reuses the EXISTING rename/alter/rebuild machinery
 * instead of a parallel code path: once the synthetic column carries
 * `renamedFrom`, `pairAndFlags`'s already-tested rename detection (a
 * `renamedFrom` hint pointing at a `pre`-only, `cur`-absent column)
 * picks it up automatically — including per-dialect REBUILD-vs-ALTER
 * for the nullable relax, and the resulting `ALTER_TABLE
 * .renameColumns` DDL.
 *
 * `warn` collects one message per retired column so the caller can
 * surface it — a column silently vanishing from its usual name is a
 * meaningful change even though nothing is destroyed.
 */
function retireAuditColumns(
  curr: MigrationSnapshot,
  prevEntities: Record<string, SnapEntity>,
  matched: ReadonlyMap<string, string>,
  warn: (message: string) => void,
): MigrationSnapshot {
  let entities: Record<string, SnapEntity> | undefined;
  for (const [currKey, prevKey] of matched) {
    const cur = curr.entities[currKey]!;
    if (cur.kind !== 'TABLE' || cur.auditOf === undefined) continue;
    const pre = prevEntities[prevKey]!;
    // Columns an explicit renamedFrom hint already claims pair normally
    // — only a column with NO home left in `cur` is a real retirement.
    const renameTargets = new Set<string>();
    for (const c of Object.values(cur.columns)) {
      if (c.renamedFrom !== undefined) renameTargets.add(c.renamedFrom);
    }
    let newColumns: Record<string, SnapColumn> | undefined;
    for (const col of Object.keys(pre.columns)) {
      if (cur.columns[col] !== undefined || renameTargets.has(col)) continue;
      const frozen = `_${col}_`;
      if (
        cur.columns[frozen] !== undefined || pre.columns[frozen] !== undefined
      ) {
        // Name in use (a prior retirement, or a genuine column already
        // called that) — fall through to an ordinary drop rather than
        // collide; see the doc comment's one-retirement-per-name limit.
        continue;
      }
      const p = pre.columns[col]!;
      (newColumns ??= { ...cur.columns })[frozen] = {
        ...p,
        ...(p.nullable === true ? {} : { nullable: true }),
        renamedFrom: col,
      };
      warn(
        `${currKey}.${col}: removed from the source — retired (not ` +
          `dropped) in the audit replica as '${frozen}' so its history ` +
          `survives; it will read as null on every version from here on.`,
      );
    }
    if (newColumns !== undefined) {
      (entities ??= { ...curr.entities })[currKey] = {
        ...cur,
        columns: newColumns,
      };
    }
  }
  return entities === undefined ? curr : { ...curr, entities };
}

/** Topo-order TABLE entity keys parents-first via FK references
 * (cycles fall back to insertion order). */
function orderForCreate(
  keys: string[],
  entities: Record<string, SnapEntity>,
): string[] {
  const byPhys = new Map<string, string>();
  for (const k of keys) byPhys.set(physId(entities[k]!), k);
  const visited = new Set<string>();
  const out: string[] = [];
  const visit = (k: string, path: Set<string>) => {
    if (visited.has(k) || path.has(k)) return;
    path.add(k);
    const e = entities[k]!;
    for (const fk of Object.values(e.foreignKeys ?? {})) {
      const ref = fk.references.schema === undefined
        ? fk.references.table
        : `${fk.references.schema}.${fk.references.table}`;
      const parent = byPhys.get(ref);
      if (parent !== undefined && parent !== k) visit(parent, path);
    }
    path.delete(k);
    visited.add(k);
    out.push(k);
  };
  for (const k of keys) visit(k, new Set());
  return out;
}

/** Physical ids a VIEW's query reads: its base table, joined tables
 * and `$exists` / `$nexists` subquery tables. */
function viewReads(e: SnapEntity): Set<string> {
  const out = new Set<string>();
  const add = (t: { table: string; schema?: string }) =>
    out.add(t.schema === undefined ? t.table : `${t.schema}.${t.table}`);
  const walk = (filter: unknown): void => {
    if (typeof filter !== 'object' || filter === null) return;
    for (const [key, value] of Object.entries(filter)) {
      if (key === '$and' || key === '$or') {
        (value as unknown[]).forEach(walk);
      } else if (key === '$exists' || key === '$nexists') {
        const sub = value as {
          table: string;
          schema?: string;
          where?: unknown;
        };
        add(sub);
        walk(sub.where);
      }
    }
  };
  const q = e.query as {
    table: string;
    schema?: string;
    joins?: Record<string, { table: string; schema?: string }>;
    where?: unknown;
  };
  add(q);
  for (const j of Object.values(q.joins ?? {})) add(j);
  walk(q.where);
  return out;
}

/** Order VIEW keys so each comes after the views it reads.
 *
 * @throws {NormMigrationError} `VIEW_CYCLE` when views read each other
 *   in a cycle.
 */
function orderViews(
  keys: string[],
  entities: Record<string, SnapEntity>,
): string[] {
  const byPhys = new Map<string, string>();
  for (const k of keys) byPhys.set(physId(entities[k]!), k);
  const done = new Set<string>();
  const out: string[] = [];
  const visit = (k: string, path: string[]) => {
    if (done.has(k)) return;
    if (path.includes(k)) {
      const cycle = [...path.slice(path.indexOf(k)), k].join(' → ');
      throw new NormMigrationError(
        `Views read each other in a cycle: ${cycle}`,
        { subject: k, code: 'VIEW_CYCLE' },
      );
    }
    for (const ref of viewReads(entities[k]!)) {
      const dep = byPhys.get(ref);
      if (dep !== undefined && dep !== k) visit(dep, [...path, k]);
    }
    done.add(k);
    out.push(k);
  };
  for (const k of keys) visit(k, []);
  return out;
}

function sameFk(a: SnapForeignKey, b: SnapForeignKey): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** All index emissions (regular + unique) for one table. */
/** The physical table a FK points at ("schema.name" | "name"). */
function fkTarget(fk: SnapForeignKey): string {
  return fk.references.schema === undefined
    ? fk.references.table
    : `${fk.references.schema}.${fk.references.table}`;
}

/** A snapshot FK as the constraint an ALTER adds. */
function fkConstraint(fk: SnapForeignKey): OqlFkConstraint {
  return {
    columns: [...fk.columns],
    references: { ...fk.references, columns: [...fk.references.columns] },
    ...(fk.onDelete !== undefined
      ? { onDelete: fk.onDelete as OqlFkConstraint['onDelete'] }
      : {}),
    ...(fk.onUpdate !== undefined
      ? { onUpdate: fk.onUpdate as OqlFkConstraint['onDelete'] }
      : {}),
  };
}

/** `fk` with its column pairs listed in the order of the target key
 * they reference. A foreign key pairs its columns by position, so
 * moving both lists together keeps its meaning; MariaDB refuses a
 * referenced list that is not in the order of the key's index. Left as
 * declared when a primary key or unique group already has that order,
 * or when none covers the columns. */
function fkInKeyOrder<
  F extends {
    readonly columns: readonly string[];
    readonly references: { readonly columns: readonly string[] };
  },
>(fk: F, target: SnapEntity | undefined): F {
  const refs = fk.references.columns;
  const keys = [
    target?.primaryKeys ?? [],
    ...Object.values(target?.uniques ?? {}),
  ].filter((key) =>
    key.length === refs.length && key.every((c) => refs.includes(c))
  );
  if (
    keys.length === 0 || keys.some((key) => key.every((c, i) => c === refs[i]))
  ) return fk;
  const order = keys[0]!.map((c) => refs.indexOf(c));
  return {
    ...fk,
    columns: order.map((i) => fk.columns[i]!),
    references: { ...fk.references, columns: order.map((i) => refs[i]!) },
  };
}

/** `actions` with every foreign key they create in the column order of
 * its target key in `entities` (see {@linkcode fkInKeyOrder}). Only the
 * emitted statements change: snapshots, and so every comparison between
 * two versions, keep the declared order. */
function withFksInKeyOrder(
  actions: MigrationAction[],
  entities: Record<string, SnapEntity>,
): MigrationAction[] {
  const byPhys = new Map<string, SnapEntity>();
  for (const e of Object.values(entities)) byPhys.set(physId(e), e);
  const ordered = <
    F extends {
      readonly columns: readonly string[];
      readonly references: SnapForeignKey['references'];
    },
  >(fks: Record<string, F>): Record<string, F> =>
    Object.fromEntries(
      Object.entries(fks).map((
        [name, fk],
      ) => [name, fkInKeyOrder(fk, byPhys.get(fkTarget(fk)))]),
    );
  return actions.map((a): MigrationAction => {
    if ('kind' in a) {
      return a.to.foreignKeys === undefined
        ? a
        : { ...a, to: { ...a.to, foreignKeys: ordered(a.to.foreignKeys) } };
    }
    if (a.type === 'CREATE_TABLE' && a.foreignKeys !== undefined) {
      return { ...a, foreignKeys: ordered(a.foreignKeys) };
    }
    if (a.type === 'ALTER_TABLE' && a.addForeignKeys !== undefined) {
      return { ...a, addForeignKeys: ordered(a.addForeignKeys) };
    }
    return a;
  });
}

/** The columns of `cols` that `e` declares nullable, as a unique
 * index's `nullable`: MongoDB builds that index as a partial one. */
function nullableOf(
  e: SnapEntity,
  cols: readonly string[],
): `@${string}`[] {
  return cols.filter((c) => e.columns[c]?.nullable === true).map((
    c,
  ): `@${string}` => `@${c}`);
}

/** The lookup index each unique group of `e` gets on MongoDB, by the
 * group's key: one per group over a nullable column, unless `e` already
 * declares an index on exactly its columns. */
export function lookupIndexes(
  e: SnapEntity,
): Record<string, readonly string[]> {
  const declared = new Set(
    Object.values(e.indexes ?? {}).map((cols) => JSON.stringify(cols)),
  );
  return Object.fromEntries(
    Object.entries(e.uniques ?? {}).filter(([, cols]) =>
      nullableOf(e, cols).length > 0 && !declared.has(JSON.stringify(cols))
    ),
  );
}

export function indexActions(
  e: SnapEntity,
  dialect?: DiffOptions['dialect'],
): DdlQuery[] {
  const out: DdlQuery[] = [];
  const base = {
    table: e.name,
    ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
  };
  for (const [key, cols] of Object.entries(e.indexes ?? {})) {
    out.push(
      {
        type: 'CREATE_INDEX',
        index: indexName(e.name, key),
        ...base,
        columns: cols.map((c): `@${string}` => `@${c}`),
        ifNotExists: true,
      },
    );
  }
  for (const [key, cols] of Object.entries(e.uniques ?? {})) {
    const nullable = nullableOf(e, cols);
    out.push(
      {
        type: 'CREATE_INDEX',
        index: uniqueIndexName(e.name, key),
        ...base,
        columns: cols.map((c): `@${string}` => `@${c}`),
        unique: true,
        ...(nullable.length > 0 ? { nullable } : {}),
        ifNotExists: true,
      },
    );
  }
  if (dialect !== 'mongo') return out;
  for (const [key, cols] of Object.entries(lookupIndexes(e))) {
    out.push(
      {
        type: 'CREATE_INDEX',
        index: lookupIndexName(e.name, key),
        ...base,
        columns: cols.map((c): `@${string}` => `@${c}`),
        ifNotExists: true,
      },
    );
  }
  return out;
}

type OqlFkConstraint = NonNullable<
  Query<'CREATE_TABLE'>['foreignKeys']
>[string];

export function createTableAction(
  e: SnapEntity,
  excludeFkAliases?: ReadonlySet<string>,
  dialect?: DiffOptions['dialect'],
): { action: DdlQuery; warnings: string[] } {
  const columns: Record<string, OqlColumnDef> = {};
  for (const [name, c] of Object.entries(e.columns)) {
    columns[name] = columnDef(c);
  }
  const foreignKeys: Record<string, OqlFkConstraint> = {};
  const warnings: string[] = [];
  for (const [alias, fk] of Object.entries(e.foreignKeys ?? {})) {
    // Deferred FKs (cycle-breakers, non-PK-unique targets) are emitted as a
    // post-create ALTER instead of inline — see `diffSnapshots` pass 3.
    if (excludeFkAliases?.has(alias)) continue;
    const skipReason = fkPhysicalSkipReason(dialect);
    if (skipReason !== undefined) {
      warnings.push(fkSkipWarning(e.name, alias, skipReason));
      continue;
    }
    foreignKeys[fkName(e.name, alias)] = {
      columns: [...fk.columns],
      references: {
        table: fk.references.table,
        ...(fk.references.schema !== undefined
          ? { schema: fk.references.schema }
          : {}),
        columns: [...fk.references.columns],
      },
      ...(fk.onDelete !== undefined
        ? { onDelete: fk.onDelete as OqlFkConstraint['onDelete'] }
        : {}),
      ...(fk.onUpdate !== undefined
        ? { onUpdate: fk.onUpdate as OqlFkConstraint['onDelete'] }
        : {}),
    };
  }
  const action: DdlQuery = {
    type: 'CREATE_TABLE',
    table: e.name,
    ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
    columns,
    ...(e.primaryKeys !== undefined && e.primaryKeys.length > 0
      ? { primaryKey: [...e.primaryKeys] }
      : {}),
    ...(Object.keys(foreignKeys).length > 0 ? { foreignKeys } : {}),
    ifNotExists: true,
  };
  return { action, warnings };
}

function createViewAction(e: SnapEntity): DdlQuery {
  return {
    type: 'CREATE_VIEW',
    view: e.name,
    ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
    query: e.query as Query<'SELECT'>,
    ...(e.materialized === true ? { materialized: true } : {}),
    ifNotExists: true,
  };
}

/**
 * Diff two snapshots into ordered DDL. `prev = null` → everything
 * creates.
 */
export function diffSnapshots(
  prev: MigrationSnapshot | null,
  curr: MigrationSnapshot,
  opts: DiffOptions = {},
): DiffResult {
  const allowDrop = opts.allowDrop === true;
  const inPlaceAlter = opts.inPlaceAlter !== false;
  const dialect = opts.dialect;
  const actions: MigrationAction[] = [];
  const blockedDrops: string[] = [];
  const warnings: string[] = [];

  const skippedBefore = new Set<string>();
  const prevEntities = withoutRelationOnlyFks(
    prev?.entities ?? {},
    (key, alias) => skippedBefore.add(`${key}.${alias}`),
  );
  curr = {
    ...curr,
    entities: withoutRelationOnlyFks(curr.entities, (key, alias, reason) => {
      if (skippedBefore.has(`${key}.${alias}`)) return;
      warnings.push(fkSkipWarning(key, alias, reason));
    }),
  };

  // ── Pass 0: matching — key, physical identity, renamedFrom ────────
  // matched: currKey → prevKey (post-rename working pairs).
  const matched = new Map<string, string>();
  const renames: Array<{ currKey: string; from: SnapEntity }> = [];
  const prevTaken = new Set<string>();

  for (const [key, cur] of Object.entries(curr.entities)) {
    const p = prevEntities[key];
    if (p !== undefined && p.kind === cur.kind) {
      matched.set(key, key);
      prevTaken.add(key);
      // The entity KEY is identity — a physical-name change under a
      // stable key IS a rename, no hint required.
      if (cur.kind === 'TABLE' && physId(p) !== physId(cur)) {
        renames.push({ currKey: key, from: p });
      }
    }
  }
  // Hint-driven renames take precedence over physical-identity
  // re-keys: a hint names its OLD table explicitly, and letting a
  // coincidental physId match steal the pair would misbind the data.
  for (const [key, cur] of Object.entries(curr.entities)) {
    if (matched.has(key) || cur.renamedFrom === undefined) continue;
    const hinted = cur.renamedFrom.includes('.')
      ? cur.renamedFrom
      : cur.dbSchema === undefined
      ? cur.renamedFrom
      : `${cur.dbSchema}.${cur.renamedFrom}`;
    for (const [pk, pe] of Object.entries(prevEntities)) {
      if (prevTaken.has(pk) || pe.kind !== cur.kind) continue;
      if (physId(pe) === hinted) {
        matched.set(key, pk);
        prevTaken.add(pk);
        renames.push({ currKey: key, from: pe });
        break;
      }
    }
  }
  // A rollback undoes a hinted rename: the hint sits on the PREVIOUS
  // side and names the table this side still has.
  if (opts.reverse === true) {
    for (const [pk, pe] of Object.entries(prevEntities)) {
      if (prevTaken.has(pk) || pe.renamedFrom === undefined) continue;
      const hinted = pe.renamedFrom.includes('.') || pe.dbSchema === undefined
        ? pe.renamedFrom
        : `${pe.dbSchema}.${pe.renamedFrom}`;
      for (const [key, cur] of Object.entries(curr.entities)) {
        if (matched.has(key) || cur.kind !== pe.kind) continue;
        if (physId(cur) === hinted) {
          matched.set(key, pk);
          prevTaken.add(pk);
          renames.push({ currKey: key, from: pe });
          break;
        }
      }
    }
  }
  // Physical-identity re-keys (zero DDL).
  for (const [key, cur] of Object.entries(curr.entities)) {
    if (matched.has(key)) continue;
    for (const [pk, pe] of Object.entries(prevEntities)) {
      if (prevTaken.has(pk) || pe.kind !== cur.kind) continue;
      if (physId(pe) === physId(cur)) {
        matched.set(key, pk);
        prevTaken.add(pk);
        break;
      }
    }
  }

  // Audit replicas never lose a column the source removes — retire it
  // (rename to `_<col>_`, relax to nullable if it was NOT NULL) instead
  // of dropping it, BEFORE anything below reads column shape. Must run
  // after entity matching (needs `matched`/`prevEntities`) and before
  // every column-level pass.
  curr = retireAuditColumns(
    curr,
    prevEntities,
    matched,
    (m) => warnings.push(m),
  );

  const newKeys = Object.keys(curr.entities).filter((k) => !matched.has(k));
  const droppedKeys = Object.keys(prevEntities).filter(
    (k) => !prevTaken.has(k),
  );

  // pairAndFlags is O(columns) and gives the SAME result across passes
  // 0.5 / 2 / 4 for a matched TABLE pair (a rename's `from` IS
  // prevEntities[prevKey]) — compute it ONCE per matched table here.
  const tableAnalyses = new Map<string, ReturnType<typeof pairAndFlags>>();
  // A table whose `dbSchema` changes is moved in place: old physical id
  // → the entity it becomes. A FK that points at it follows the move on
  // every engine, so it is compared as if it already named the new
  // place. A table that is rebuilt anyway is not moved, the rebuild
  // creates it in the new namespace, and a FK to it no longer follows.
  // That can turn another table into a rebuild where FKs do not alter
  // in place, hence the loop.
  const movedTo = new Map<string, SnapEntity>();
  for (const [currKey, prevKey] of matched) {
    const cur = curr.entities[currKey]!;
    const pre = prevEntities[prevKey]!;
    if (cur.kind === 'TABLE' && pre.dbSchema !== cur.dbSchema) {
      movedTo.set(physId(pre), cur);
    }
  }
  const follow = (fk: SnapForeignKey): SnapForeignKey => {
    const to = movedTo.get(fkTarget(fk));
    if (to === undefined) return fk;
    return {
      ...fk,
      references: {
        table: to.name,
        ...(to.dbSchema !== undefined ? { schema: to.dbSchema } : {}),
        columns: fk.references.columns,
      },
    };
  };
  for (let settled = false; !settled;) {
    settled = true;
    for (const [currKey, prevKey] of matched) {
      const cur = curr.entities[currKey]!;
      if (cur.kind !== 'TABLE') continue;
      const pre = prevEntities[prevKey]!;
      const analysis = pairAndFlags(
        pre,
        cur,
        inPlaceAlter,
        currKey,
        opts.reverse === true,
        follow,
        dialect,
      );
      tableAnalyses.set(currKey, analysis);
      if (analysis.rebuild && movedTo.delete(physId(pre))) settled = false;
    }
  }

  // A view over a table that is rebuilt, or whose column changes type,
  // is recreated with it. A rebuild drops the table the view was bound
  // to: SQLite re-points the view at the aside table and leaves it
  // dangling, Postgres refuses the drop. Postgres also refuses a type
  // change on a column a view reads.
  const reshaped = new Set<string>();
  for (const [currKey, prevKey] of matched) {
    const a = tableAnalyses.get(currKey);
    if (a !== undefined && (a.rebuild || a.typeChanged)) {
      reshaped.add(physId(prevEntities[prevKey]!));
    }
  }

  // Changed views are detected up front: they must DROP before table
  // alters (Postgres/Maria pin view definitions to referenced
  // columns) and recreate after everything else.
  const changedViews: string[] = [];
  for (const [currKey, prevKey] of matched) {
    const cur = curr.entities[currKey]!;
    if (cur.kind !== 'VIEW') continue;
    const pre = prevEntities[prevKey]!;
    if (
      cur.materialized !== pre.materialized ||
      JSON.stringify(cur.query) !== JSON.stringify(pre.query) ||
      JSON.stringify(Object.keys(cur.columns).sort()) !==
        JSON.stringify(Object.keys(pre.columns).sort()) ||
      physId(cur) !== physId(pre) ||
      [...viewReads(pre)].some((ref) => reshaped.has(ref))
    ) {
      changedViews.push(currKey);
    }
  }
  // A view that reads a changed view is recreated with it: Postgres
  // refuses to drop a view that another view still reads.
  for (let grew = true; grew;) {
    grew = false;
    const changedPhys = new Set(
      changedViews.map((k) => physId(prevEntities[matched.get(k)!]!)),
    );
    for (const [currKey, prevKey] of matched) {
      const pre = prevEntities[prevKey]!;
      if (pre.kind !== 'VIEW' || changedViews.includes(currKey)) continue;
      if ([...viewReads(pre)].some((ref) => changedPhys.has(ref))) {
        changedViews.push(currKey);
        grew = true;
      }
    }
  }

  // A rebuild renames its table aside and drops it. Where constraints
  // can be altered in place, a FK from ANOTHER table follows the rename
  // and then blocks the drop, so every such FK is dropped before the
  // rebuilds (pass 0.5) and added back after them (pass 4.5). Dialects
  // without in-place ALTER cannot do this; the Migrator handles them.
  const rebuiltPhys = new Set<string>();
  if (inPlaceAlter && fkPhysicalSkipReason(dialect) === undefined) {
    for (const [currKey, prevKey] of matched) {
      if (tableAnalyses.get(currKey)?.rebuild !== true) continue;
      rebuiltPhys.add(physId(prevEntities[prevKey]!));
      rebuiltPhys.add(physId(curr.entities[currKey]!));
    }
  }
  const pinsRebuilt = (owner: SnapEntity, fk: SnapForeignKey): boolean =>
    rebuiltPhys.has(fkTarget(fk)) && fkTarget(fk) !== physId(owner);
  // A FK onto a `unique` group this version adds to an existing table
  // needs that group's index, which the table's own pass 4 step creates:
  // it waits for pass 4.5 as well.
  const prevByPhys = new Map<string, SnapEntity>();
  for (const [currKey, prevKey] of matched) {
    prevByPhys.set(physId(curr.entities[currKey]!), prevEntities[prevKey]!);
  }
  const addsLate = (owner: SnapEntity, fk: SnapForeignKey): boolean => {
    if (pinsRebuilt(owner, fk)) return true;
    const before = prevByPhys.get(fkTarget(fk));
    return inPlaceAlter && fkPhysicalSkipReason(dialect) === undefined &&
      before !== undefined &&
      fkRelationOnlyCode(fk, new Map([[fkTarget(fk), before]])) !== undefined;
  };
  const fksAfterRebuilds: MigrationAction[] = [];
  const addAfterRebuilds = (
    e: SnapEntity,
    fks: Record<string, OqlFkConstraint>,
  ): void => {
    if (Object.keys(fks).length === 0) return;
    fksAfterRebuilds.push({
      type: 'ALTER_TABLE',
      table: e.name,
      ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
      addForeignKeys: fks,
    });
  };

  // A constraint keeps its name through RENAME TO, and that name embeds
  // the table name. A renamed table's FKs are therefore dropped under
  // the old name and added back under the new one, as its indexes are,
  // so a later version finds each constraint under the name it derives.
  // Without in-place constraint ALTER the name is never used again: a
  // later FK change rebuilds the table.
  const renamedInPlace = (pre: SnapEntity, cur: SnapEntity): boolean =>
    inPlaceAlter && pre.name !== cur.name;

  // ── Pass 0.5: FK constraint DROPS come first — a surviving child's
  //    constraint must release a parent before DROP TABLE, and a
  //    replaced constraint must vacate its name before re-ADD. Uses
  //    PRE-rename table names (renames run later). ────────────────────
  for (const [currKey, prevKey] of matched) {
    const cur = curr.entities[currKey]!;
    if (cur.kind !== 'TABLE') continue;
    const pre = prevEntities[prevKey]!;
    // Rebuilt tables recreate their constraints wholesale — an early
    // FK-drop ALTER would itself be unsupported on the very dialects
    // that need the rebuild. Only a FK pinning ANOTHER rebuilt table is
    // dropped here.
    const rebuilt = tableAnalyses.get(currKey)!.rebuild;
    const curFks = cur.foreignKeys ?? {};
    const preFks = pre.foreignKeys ?? {};
    const dropForeignKeys: string[] = [];
    for (const [alias, fk] of Object.entries(preFks)) {
      const now = curFks[alias];
      if (
        pinsRebuilt(pre, fk) ||
        (!rebuilt &&
          (renamedInPlace(pre, cur) || now === undefined ||
            !sameFk(now, follow(fk))))
      ) {
        // Never emit a DROP for a constraint that was never physically
        // created in the first place (it was dialect-skip-worthy back
        // when it existed).
        if (fkPhysicalSkipReason(dialect) !== undefined) {
          continue;
        }
        dropForeignKeys.push(fkName(pre.name, alias));
      }
    }
    if (dropForeignKeys.length > 0) {
      actions.push(
        {
          type: 'ALTER_TABLE',
          table: pre.name,
          ...(pre.dbSchema !== undefined ? { schema: pre.dbSchema } : {}),
          dropForeignKeys,
        },
      );
    }
  }

  // ── Pass 1: drops (views first, readers before what they read;
  //    tables reverse-topo) ────────────────────────────────────────
  const viewDrops: string[] = [];
  for (const k of droppedKeys) {
    if (!allowDrop) {
      blockedDrops.push(k);
      continue;
    }
    if (prevEntities[k]!.kind === 'VIEW') viewDrops.push(k);
  }
  for (const k of changedViews) viewDrops.push(matched.get(k)!);
  for (const k of orderViews(viewDrops, prevEntities).reverse()) {
    const e = prevEntities[k]!;
    actions.push(
      {
        type: 'DROP_VIEW',
        view: e.name,
        ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
        ...(e.materialized === true ? { materialized: true } : {}),
        ifExists: true,
      },
    );
  }
  const droppedTables = droppedKeys.filter(
    (k) => prevEntities[k]!.kind === 'TABLE',
  );
  // A kept table that is rebuilt holds its old foreign keys until its
  // rebuild. Dropping a table it references before that fires the key's
  // ON DELETE action on its rows where enforcement cannot be suspended,
  // and is refused outright where the engine guards the reference. Such
  // a drop waits for the rebuilds, and so does every dropped table it
  // references in turn. A table whose name this version reuses cannot
  // wait and keeps its place.
  const heldByRebuild = new Set<string>();
  for (const [currKey, prevKey] of matched) {
    if (tableAnalyses.get(currKey)?.rebuild !== true) continue;
    const fks = prevEntities[prevKey]!.foreignKeys ?? {};
    for (const fk of Object.values(fks)) heldByRebuild.add(fkTarget(fk));
  }
  const reused = new Set(Object.values(curr.entities).map(physId));
  const dropsAfterRebuilds: MigrationAction[] = [];
  if (allowDrop && droppedTables.length > 0) {
    const ordered = orderForCreate(droppedTables, prevEntities);
    for (const k of ordered.reverse()) {
      const e = prevEntities[k]!;
      const late = heldByRebuild.has(physId(e)) && !reused.has(physId(e));
      if (late) {
        for (const fk of Object.values(e.foreignKeys ?? {})) {
          heldByRebuild.add(fkTarget(fk));
        }
      }
      (late ? dropsAfterRebuilds : actions).push(
        {
          type: 'DROP_TABLE',
          table: e.name,
          ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
          ifExists: true,
        },
      );
    }
  }

  // ── Pass 2: table renames (before alters reference new names). A
  //    move to another `dbSchema` waits for pass 3 to create the
  //    namespace. ────────────────────────────────────────────────────
  const moves: MigrationAction[] = [];
  for (const { currKey, from } of renames) {
    const cur = curr.entities[currKey]!;
    if (cur.kind === 'VIEW') {
      throw new NormMigrationError(
        `View '${currKey}': renamedFrom is not supported on views — drop ` +
          `and recreate instead (no data at stake).`,
        { subject: currKey, code: 'UNSUPPORTED_RENAME' },
      );
    }
    // A rebuild subsumes the rename: it copies OLD table → NEW table
    // and drops the old, so pre-renaming here would strand pass 4's
    // `from.name` on a table that no longer exists.
    if (tableAnalyses.get(currKey)!.rebuild) continue;
    const source = {
      type: 'ALTER_TABLE' as const,
      table: from.name,
      ...(from.dbSchema !== undefined ? { schema: from.dbSchema } : {}),
    };
    if (movedTo.has(physId(from))) {
      moves.push({
        ...source,
        ...(from.name !== cur.name ? { renameTo: cur.name } : {}),
        moveToSchema: cur.dbSchema!,
      });
    } else {
      actions.push({ ...source, renameTo: cur.name });
    }
  }

  // ── Pass 3: creates (namespaces → tables topo → indexes → deferred
  //    FKs). New `dbSchema` namespaces are provisioned first so qualified
  //    CREATEs resolve. FKs a fresh table cannot satisfy inline are
  //    stripped from the CREATE and re-added by ALTER once every
  //    dependency exists: a cycle back-edge (the referenced table is
  //    created later) or a self-referential non-PK target (its backing
  //    UNIQUE index is created after the table). SQLite has no such
  //    ALTER and needs none: it looks for a key's parent only when a
  //    row is written, so it keeps both inline. ───────────────────────
  const prevSchemas = new Set<string>();
  for (const e of Object.values(prevEntities)) {
    if (e.dbSchema !== undefined) prevSchemas.add(e.dbSchema);
  }
  const newSchemas = new Set<string>();
  for (const e of Object.values(curr.entities)) {
    const s = e.dbSchema;
    if (s !== undefined && !prevSchemas.has(s)) newSchemas.add(s);
  }
  // SQLite has no schema object to provision — `dbSchema` is folded into
  // each table's physical name as a prefix instead, so a CREATE_SCHEMA
  // action would have nothing to create and the translator emits a no-op.
  // MongoDB is the same: the prefix goes on the collection name.
  if (dialect !== 'sqlite' && dialect !== 'mongo') {
    for (const schema of [...newSchemas].sort()) {
      actions.push({ type: 'CREATE_SCHEMA', schema });
    }
  }
  actions.push(...moves);

  const newTables = newKeys.filter((k) => curr.entities[k]!.kind === 'TABLE');
  const createOrder = orderForCreate(newTables, curr.entities);
  const orderIndex = new Map<string, number>();
  createOrder.forEach((k, i) => orderIndex.set(k, i));
  const currByPhys = new Map<string, string>();
  for (const k of Object.keys(curr.entities)) {
    currByPhys.set(physId(curr.entities[k]!), k);
  }

  const deferredFkActions: MigrationAction[] = [];
  for (const k of createOrder) {
    const e = curr.entities[k]!;
    const deferred = new Set<string>();
    const addForeignKeys: Record<string, OqlFkConstraint> = {};
    const afterRebuilds: Record<string, OqlFkConstraint> = {};
    for (const [alias, fk] of Object.entries(e.foreignKeys ?? {})) {
      // Dialect-skip-worthy FKs are dropped entirely here — `createTableAction`
      // (below) independently re-derives and warns about the same skip, so
      // never defer/re-ADD one via ALTER instead.
      if (fkPhysicalSkipReason(dialect) !== undefined) continue;
      const refPhys = fk.references.schema === undefined
        ? fk.references.table
        : `${fk.references.schema}.${fk.references.table}`;
      const refKey = currByPhys.get(refPhys);
      const refEntity = refKey !== undefined
        ? curr.entities[refKey]
        : undefined;
      // A non-PK target is backed by a UNIQUE index that `indexActions`
      // emits AFTER the referenced table's CREATE.
      const refPk = JSON.stringify([...(refEntity?.primaryKeys ?? [])].sort());
      const nonPkTarget = refEntity !== undefined &&
        JSON.stringify([...fk.references.columns].sort()) !== refPk;
      // F3: the referenced table is itself new and created later (cycle).
      const refIsNewLater = refKey !== undefined &&
        orderIndex.has(refKey) &&
        orderIndex.get(refKey)! > orderIndex.get(k)!;
      // F5: a self-referential FK to a non-PK (unique) column — the index
      // does not exist yet at this table's own CREATE.
      const selfNonPk = refKey === k && nonPkTarget;
      if (addsLate(e, fk)) {
        deferred.add(alias);
        afterRebuilds[fkName(e.name, alias)] = fkConstraint(fk);
      } else if ((refIsNewLater || selfNonPk) && dialect !== 'sqlite') {
        deferred.add(alias);
        addForeignKeys[fkName(e.name, alias)] = {
          columns: [...fk.columns],
          references: { ...fk.references, columns: [...fk.references.columns] },
          ...(fk.onDelete !== undefined
            ? { onDelete: fk.onDelete as OqlFkConstraint['onDelete'] }
            : {}),
          ...(fk.onUpdate !== undefined
            ? { onUpdate: fk.onUpdate as OqlFkConstraint['onDelete'] }
            : {}),
        };
      }
    }
    const created = createTableAction(e, deferred, dialect);
    actions.push(created.action);
    warnings.push(...created.warnings);
    actions.push(...indexActions(e, dialect));
    addAfterRebuilds(e, afterRebuilds);
    if (Object.keys(addForeignKeys).length > 0) {
      deferredFkActions.push({
        type: 'ALTER_TABLE',
        table: e.name,
        ...(e.dbSchema !== undefined ? { schema: e.dbSchema } : {}),
        addForeignKeys,
      });
    }
  }
  // All deferred FKs land after every table + its indexes exist.
  actions.push(...deferredFkActions);

  // ── Pass 4: alters on matched TABLE pairs ─────────────────────────
  // Without in-place ALTER (the sqlite dialect) every rebuild waits for
  // the other tables' changes in this pass: a rebuilt table's new
  // foreign key can need a column or unique index another table gains
  // here, and Turso and D1 check it while the rows are copied.
  const lateRebuilds: RebuildTable[] = [];
  for (const [currKey, prevKey] of matched) {
    const cur = curr.entities[currKey]!;
    const pre = prevEntities[prevKey]!;
    if (cur.kind === 'VIEW') continue;

    const analysis = tableAnalyses.get(currKey)!;
    const { pairs, renameColumns } = analysis;
    const prevMatched = new Set(pairs.values());
    const addColumns: Record<string, OqlColumnDef> = {};
    for (const [col, c] of Object.entries(cur.columns)) {
      if (pairs.has(col)) continue;
      addColumns[col] = columnDef(c);
      if (c.nullable !== true && dialect === 'mongo') {
        // No NOT NULL on MongoDB: the add is a no-op, and only norm's
        // write validation stands for the constraint.
        warnings.push(
          `${currKey}.${col}: MongoDB has no NOT NULL, so adding this ` +
            `column cannot fail: documents already in '${cur.name}' have ` +
            `no '${col}' and read it as null until a write sets it. norm ` +
            `refuses an insert that leaves it without a value and a write ` +
            `that sets it to null.`,
        );
      } else if (c.nullable !== true) {
        // Norm never emits DDL defaults (system-generated at write
        // time), so the database itself refuses this on populated
        // tables. The diff cannot know the row count — warn, always.
        warnings.push(
          `${currKey}.${col}: adding a NOT NULL column will fail if ` +
            `'${cur.name}' has rows — make it nullable() and backfill, ` +
            `then tighten (nullability alters need PG/Maria).`,
        );
      }
    }
    const dropColumns: string[] = [];
    for (const col of Object.keys(pre.columns)) {
      if (prevMatched.has(col)) continue;
      if (allowDrop) dropColumns.push(col);
      else blockedDrops.push(`${currKey}.${col}`);
    }

    const alterColumns: Record<string, OqlColumnDef> = {};
    for (const [col, prevCol] of pairs) {
      const c = cur.columns[col]!;
      const p = pre.columns[prevCol]!;
      if (cryptoFacts(c) !== cryptoFacts(p)) continue; // rebuild transform
      if (physicalFacts(c) !== physicalFacts(p)) {
        alterColumns[col] = columnDef(c);
      }
    }

    // FK ADDs only — drops were emitted in pass 0.5, before table
    // drops and renames.
    const addForeignKeys: Record<string, OqlFkConstraint> = {};
    const curFks = cur.foreignKeys ?? {};
    const preFks = pre.foreignKeys ?? {};
    const afterRebuilds: Record<string, OqlFkConstraint> = {};
    for (const [alias, fk] of Object.entries(curFks)) {
      const old = preFks[alias];
      if (addsLate(cur, fk)) {
        afterRebuilds[fkName(cur.name, alias)] = fkConstraint(fk);
      } else if (
        old === undefined || !sameFk(follow(old), fk) ||
        renamedInPlace(pre, cur)
      ) {
        const skipReason = fkPhysicalSkipReason(dialect);
        if (skipReason !== undefined) {
          warnings.push(fkSkipWarning(currKey, alias, skipReason));
          continue;
        }
        addForeignKeys[fkName(cur.name, alias)] = {
          columns: [...fk.columns],
          references: { ...fk.references, columns: [...fk.references.columns] },
          ...(fk.onDelete !== undefined
            ? { onDelete: fk.onDelete as OqlFkConstraint['onDelete'] }
            : {}),
          ...(fk.onUpdate !== undefined
            ? { onUpdate: fk.onUpdate as OqlFkConstraint['onDelete'] }
            : {}),
        };
      }
    }

    // Index churn brackets the ALTER: drops FIRST (SQLite refuses to
    // drop a column an index still references), creates after.
    const idxDrops: DdlQuery[] = [];
    const idxCreates: DdlQuery[] = [];

    const alter: {
      type: 'ALTER_TABLE';
      table: string;
      schema?: string;
      renameColumns?: Record<string, string>;
      addColumns?: Record<string, OqlColumnDef>;
      dropColumns?: string[];
      alterColumns?: Record<string, OqlColumnDef>;
      addForeignKeys?: Record<string, OqlFkConstraint>;
    } = {
      type: 'ALTER_TABLE',
      table: cur.name,
      ...(cur.dbSchema !== undefined ? { schema: cur.dbSchema } : {}),
    };
    if (Object.keys(renameColumns).length > 0) {
      alter.renameColumns = renameColumns;
    }
    if (Object.keys(addColumns).length > 0) alter.addColumns = addColumns;
    if (dropColumns.length > 0) alter.dropColumns = dropColumns;
    if (Object.keys(alterColumns).length > 0) {
      alter.alterColumns = alterColumns;
    }
    if (Object.keys(addForeignKeys).length > 0) {
      alter.addForeignKeys = addForeignKeys;
    }

    // Index diffs (regular + unique — all plain indexes physically).
    const stranded = dialect === 'sqlite' && pre.dbSchema !== cur.dbSchema;
    const idxSchema = stranded ? pre.dbSchema : cur.dbSchema;
    const emitIdx = (
      curIdx: Record<string, readonly string[]>,
      preIdx: Record<string, readonly string[]>,
      namer: (t: string, k: string) => string,
      unique: boolean,
    ) => {
      // Index physical names embed the table name; a table rename
      // strands them (indexes keep their names through RENAME TO), so
      // force drop-under-old-name + create-under-new-name. SQLite also
      // folds the `dbSchema` into the index name, so a move strands
      // them there the same way.
      const tableRenamed = pre.name !== cur.name || stranded;
      for (const [key, cols] of Object.entries(curIdx)) {
        const old = preIdx[key];
        const nullable = unique ? nullableOf(cur, cols) : [];
        // On MongoDB the nullable columns shape a unique index, so a
        // change in them builds it again.
        const same = !tableRenamed && old !== undefined &&
          JSON.stringify([...old]) === JSON.stringify([...cols]) &&
          (dialect !== 'mongo' ||
            JSON.stringify(unique ? nullableOf(pre, old) : []) ===
              JSON.stringify(nullable));
        if (same) continue;
        if (old !== undefined) {
          idxDrops.push(
            {
              type: 'DROP_INDEX',
              index: namer(pre.name, key),
              table: cur.name,
              ...(idxSchema !== undefined ? { schema: idxSchema } : {}),
              ifExists: true,
            },
          );
        }
        idxCreates.push(
          {
            type: 'CREATE_INDEX',
            index: namer(cur.name, key),
            table: cur.name,
            ...(cur.dbSchema !== undefined ? { schema: cur.dbSchema } : {}),
            columns: cols.map((c): `@${string}` => `@${c}`),
            ...(unique ? { unique: true } : {}),
            ...(nullable.length > 0 ? { nullable } : {}),
            ifNotExists: true,
          },
        );
      }
      for (const key of Object.keys(preIdx)) {
        if (curIdx[key] !== undefined) continue;
        idxDrops.push(
          {
            type: 'DROP_INDEX',
            index: namer(pre.name, key),
            table: cur.name,
            ...(idxSchema !== undefined ? { schema: idxSchema } : {}),
            ifExists: true,
          },
        );
      }
    };
    emitIdx(cur.indexes ?? {}, pre.indexes ?? {}, indexName, false);
    emitIdx(cur.uniques ?? {}, pre.uniques ?? {}, uniqueIndexName, true);
    if (dialect === 'mongo') {
      emitIdx(lookupIndexes(cur), lookupIndexes(pre), lookupIndexName, false);
    }

    // A rebuild subsumes EVERY per-table change: crypto flips and pk
    // changes force one on all dialects; type/nullability/FK changes
    // force one when the dialect cannot alter in place (SQLite).
    addAfterRebuilds(cur, afterRebuilds);
    if (analysis.rebuild) {
      const deferredFks = Object.keys(curFks).filter((alias) =>
        addsLate(cur, curFks[alias]!)
      );
      const referencedBy = inPlaceAlter ? [] : [
        ...Object.entries(curr.entities),
        ...Object.entries(prevEntities).filter(([k]) => prevTaken.has(k)),
      ].filter(([, e]) =>
        e.kind === 'TABLE' && physId(e) !== physId(pre) &&
        physId(e) !== physId(cur) &&
        Object.values(e.foreignKeys ?? {}).some((fk) =>
          fkTarget(fk) === physId(pre) || fkTarget(fk) === physId(cur)
        )
      ).map(([k]) => k);
      const rebuild: RebuildTable = {
        kind: 'REBUILD_TABLE',
        entityKey: currKey,
        from: pre,
        to: cur,
        pairs: [...pairs.entries()],
        transform: analysis.cryptoChanged,
        ...(deferredFks.length > 0 ? { deferredFks } : {}),
        ...(referencedBy.length > 0
          ? { referencedBy: [...new Set(referencedBy)].sort() }
          : {}),
      };
      (inPlaceAlter ? actions : lateRebuilds).push(rebuild);
      continue;
    }

    actions.push(...idxDrops);
    if (Object.keys(alter).length > (cur.dbSchema !== undefined ? 3 : 2)) {
      actions.push(alter);
    }
    actions.push(...idxCreates);
  }
  actions.push(...lateRebuilds);

  actions.push(...dropsAfterRebuilds);

  // ── Pass 4.5: FKs that pin a rebuilt table, back on once every
  //    rebuild is done ───────────────────────────────────────────────
  actions.push(...fksAfterRebuilds);

  // ── Pass 5: views — new + changed recreate (last), each after the
  //    views it reads ─────────────────────────────────────────────
  const viewCreates = [
    ...newKeys.filter((k) => curr.entities[k]!.kind === 'VIEW'),
    ...changedViews,
  ];
  for (const k of orderViews(viewCreates, curr.entities)) {
    actions.push(createViewAction(curr.entities[k]!));
  }

  return {
    actions: withFksInKeyOrder(actions, curr.entities),
    blockedDrops,
    warnings,
  };
}
