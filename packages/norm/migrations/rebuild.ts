/**
 * @module
 *
 * `REBUILD_TABLE` — the composite migration action for changes no
 * in-place ALTER can express: crypto-marker flips (decrypt/re-encrypt
 * data rewrite, every dialect), a move out of every `dbSchema` (every
 * dialect) and, on dialects without in-place
 * column/constraint ALTERs (SQLite), type/nullability/PK/FK changes.
 *
 * The Migrator executes it as: drop the table's own foreign keys (on
 * MariaDB all of them, on Postgres those to its own unique columns) →
 * drop old indexes → rename the table
 * aside (`<name>__pre_migrate`) → create the new shape (+ indexes) →
 * copy rows (single `INSERT … SELECT` when structural; streamed
 * decrypt/re-encrypt/digest-backfill when crypto changes) → verify
 * row counts → on MariaDB and Postgres, add the foreign keys from the
 * table to itself → drop the aside table.
 *
 * NOT crash-safe on MariaDB (DDL implicitly commits); a failed run
 * leaves `<name>__pre_migrate` behind for manual recovery — the next
 * apply fails on it rather than guessing.
 *
 * @since 1.0.0
 */

import type { Query } from '@tundralibs/oql/types';
import type { DdlQuery } from '../executor.ts';
import type { SnapEntity } from './snapshot.ts';
import {
  createTableAction,
  fkName,
  indexActions,
  indexName,
  uniqueIndexName,
} from './diff.ts';

/** Composite rebuild — executed by the Migrator, not the executor. */
export type RebuildTable = {
  readonly kind: 'REBUILD_TABLE';
  readonly entityKey: string;
  /** Physical shape the table has NOW (pre-version). */
  readonly from: SnapEntity;
  /** Target shape. */
  readonly to: SnapEntity;
  /** Copy mapping: `[toColumn, fromColumn]` (renames resolved).
   * Synthesized `_hash` siblings are handled separately. */
  readonly pairs: ReadonlyArray<readonly [string, string]>;
  /** Rows need per-row JS work (crypto flips / sibling backfill) —
   * otherwise a single INSERT…SELECT copies everything. */
  readonly transform: boolean;
  /** FK aliases left off the new table's CREATE because they point at
   * another table rebuilt in the same version; the diff adds them back
   * once every rebuild is done. */
  readonly deferredFks?: readonly string[];
  /** Entity keys of OTHER tables holding a FK to this one, on dialects
   * that cannot drop and re-add a constraint in place. The Migrator
   * refuses the rebuild where it cannot suspend FK enforcement. */
  readonly referencedBy?: readonly string[];
};

/** What a migration step may execute. */
export type MigrationAction = DdlQuery | RebuildTable;

/** Whether `fk` points at the table `e`. */
function refersTo(
  fk: { readonly references: { readonly table: string; schema?: string } },
  e: SnapEntity,
): boolean {
  return fk.references.table === e.name && fk.references.schema === e.dbSchema;
}

/** Columns in a form that compares equal whatever their order. */
function sorted(columns: readonly string[]): string {
  return JSON.stringify([...columns].sort());
}

/** Narrow a {@link MigrationAction} to a full table rebuild (vs. a
 * plain DDL query). */
export function isRebuild(a: MigrationAction): a is RebuildTable {
  return (a as RebuildTable).kind === 'REBUILD_TABLE';
}

/** The DDL around a rebuild's copy step — THE single spelling of the
 * sequence, consumed by the Migrator's executor loop AND the stored
 * plan-artifact renderer (they must never drift). */
export type RebuildPlan = {
  readonly aside: string;
  /** Drop the table's own foreign keys (on MariaDB all of them, on
   * Postgres those to its own unique columns) → drop old indexes
   * (names embed the OLD table name) → rename the table aside → create
   * the new shape → create its indexes. */
  readonly preCopy: DdlQuery[];
  /** Single INSERT…SELECT for structural rebuilds; null when the
   * copy needs per-row JS (crypto transform). */
  readonly structuralCopy: Query<'INSERT_FROM_QUERY'> | null;
  /** Runs AFTER row-count verification: on MariaDB and Postgres, add
   * the foreign keys from the table to itself, then drop the aside
   * table. */
  readonly postCopy: DdlQuery[];
  /** FK constraints skipped because `dialect` can't physically honor
   * them (see `diff.ts`'s `fkPhysicalSkipReason`) — the rebuilt table
   * still gets them logically (joins/eager projection unaffected). */
  readonly warnings: readonly string[];
};

/** Expand a rebuild into its ordered DDL: rename the old table aside,
 * create the new shape, copy, then drop the aside. The single spelling
 * shared by the executor loop and the stored plan artifact.
 * @param actions - The version's actions `r` is one of. A foreign key
 *   of the table that one of them already drops is not dropped again. */
export function rebuildDdlPlan(
  r: RebuildTable,
  dialect?: 'sqlite' | 'postgres' | 'maria' | 'mongo',
  actions: ReadonlyArray<MigrationAction> = [],
): RebuildPlan {
  const aside = `${r.to.name}__pre_migrate`;
  const schema = r.from.dbSchema !== undefined
    ? { schema: r.from.dbSchema }
    : {};
  const preCopy: DdlQuery[] = [];
  // MariaDB refuses to drop an index a foreign key of the table needs,
  // and an older server (11.4 does, 13.1 does not) refuses the new
  // table's constraints while the aside table still holds their names:
  // the table's own foreign keys go first. Postgres refuses to drop a
  // unique index that a foreign key of the table to itself references:
  // those keys go first. The new table gets them back.
  if (dialect === 'maria' || dialect === 'postgres') {
    const dropped = new Set<string>();
    for (const a of actions) {
      if (
        !isRebuild(a) && a.type === 'ALTER_TABLE' && a.table === r.from.name &&
        a.schema === r.from.dbSchema
      ) {
        for (const name of a.dropForeignKeys ?? []) dropped.add(name);
      }
    }
    const pk = sorted(r.from.primaryKeys ?? []);
    const dropForeignKeys = Object.entries(r.from.foreignKeys ?? {})
      .filter(([, fk]) =>
        dialect === 'maria' ||
        (refersTo(fk, r.from) && sorted(fk.references.columns) !== pk)
      )
      .map(([alias]) => fkName(r.from.name, alias))
      .filter((name) => !dropped.has(name));
    if (dropForeignKeys.length > 0) {
      preCopy.push({
        type: 'ALTER_TABLE',
        table: r.from.name,
        ...schema,
        dropForeignKeys,
      });
    }
  }
  for (
    const [kind, namer] of [
      ['indexes', indexName],
      ['uniques', uniqueIndexName],
    ] as const
  ) {
    for (const key of Object.keys(r.from[kind] ?? {})) {
      preCopy.push({
        type: 'DROP_INDEX',
        index: namer(r.from.name, key),
        table: r.from.name,
        ...schema,
        ifExists: true,
      });
    }
  }
  preCopy.push({
    type: 'ALTER_TABLE',
    table: r.from.name,
    ...schema,
    renameTo: aside,
  });
  const created = createTableAction(
    r.to,
    r.deferredFks !== undefined ? new Set(r.deferredFks) : undefined,
    dialect,
  );
  // On MariaDB and Postgres a foreign key to the table itself is added
  // once the rows are copied. One to a unique column needs that column's
  // index, which comes after the CREATE. And a copy that writes a child
  // row before its parent fails: InnoDB checks each row as it inserts
  // it, Postgres each statement, and a crypto copy is one INSERT per
  // page. The ADD checks every row at once, at a cost: InnoDB copies the
  // table once more to add it, Postgres scans it.
  const { foreignKeys = {}, ...create } = created
    .action as Query<'CREATE_TABLE'>;
  const selfFks: typeof foreignKeys = {};
  if (dialect === 'maria' || dialect === 'postgres') {
    for (const [name, fk] of Object.entries(foreignKeys)) {
      if (refersTo(fk, r.to)) {
        selfFks[name] = fk;
        delete foreignKeys[name];
      }
    }
  }
  preCopy.push(
    Object.keys(foreignKeys).length > 0 ? { ...create, foreignKeys } : create,
  );
  preCopy.push(...indexActions(r.to, dialect));

  let structuralCopy: Query<'INSERT_FROM_QUERY'> | null = null;
  if (!r.transform) {
    // A renamed column is selected under its new name. The SQL engines
    // insert by position and ignore the alias; MongoDB's `$merge` writes
    // each field under the name the projection gives it.
    const projection: Record<`@${string}`, true | string> = {};
    for (const [cur, prev] of r.pairs) {
      projection[`@${prev}`] = cur === prev ? true : cur;
    }
    structuralCopy = {
      type: 'INSERT_FROM_QUERY',
      table: r.to.name,
      ...(r.to.dbSchema !== undefined ? { schema: r.to.dbSchema } : {}),
      columns: r.pairs.map(([cur]) => cur),
      query: {
        type: 'SELECT',
        table: aside,
        ...schema,
        columns: r.pairs.map(([, prev]) => prev),
        projection,
      },
    };
  }

  const postCopy: DdlQuery[] = [];
  if (Object.keys(selfFks).length > 0) {
    postCopy.push({
      type: 'ALTER_TABLE',
      table: r.to.name,
      ...(r.to.dbSchema !== undefined ? { schema: r.to.dbSchema } : {}),
      addForeignKeys: selfFks,
    });
  }
  postCopy.push({ type: 'DROP_TABLE', table: aside, ...schema });
  return {
    aside,
    preCopy,
    structuralCopy,
    postCopy,
    warnings: created.warnings,
  };
}
