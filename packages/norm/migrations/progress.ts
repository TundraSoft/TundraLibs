/**
 * @module
 *
 * `_norm_migration_progress` — the resume checkpoint for engines whose
 * DDL does NOT roll back (MariaDB/MySQL implicitly COMMIT on every DDL
 * statement; Mongo has no transaction surface at all).
 *
 * On those engines a version's plan cannot be applied atomically, so the
 * Migrator makes the RETRY safe instead: after each statement succeeds
 * it records how far the version got, and a later `apply()` resumes
 * from that point rather than re-emitting statements that already
 * landed (`ADD COLUMN` / `ADD CONSTRAINT` are not emitted with `IF NOT
 * EXISTS`, so re-emitting them fails with "already exists").
 *
 * The row is deleted the moment the version is recorded in
 * `_norm_migrations`, so the table is empty on a healthy database. Its
 * own schema is FIXED and never migrates; do not register a model under
 * the reserved name.
 *
 * @since 1.0.0
 */

import type { Query } from '@tundralibs/oql/types';
import type { DdlQuery } from '../executor.ts';
import { isRebuild, type MigrationAction } from './rebuild.ts';

/** Reserved physical table name. */
export const PROGRESS_TABLE_NAME = '_norm_migration_progress';

/** How far one version got before it failed. */
export type ProgressRow = {
  version: number;
  /** Hash of the {@linkcode checkpointUnits} list that produced
   * `completed` — a resume is only safe against the SAME plan. */
  planHash: string;
  /** Number of leading units that completed. */
  completed: number;
  updatedAt: string;
};

/** Idempotent CREATE for the checkpoint table. */
export function progressCreateQuery(): Query<'CREATE_TABLE'> {
  return {
    type: 'CREATE_TABLE',
    table: PROGRESS_TABLE_NAME,
    columns: {
      version: { type: 'INTEGER', nullable: false },
      planHash: { type: 'VARCHAR', length: 16, nullable: false },
      completed: { type: 'INTEGER', nullable: false },
      updatedAt: { type: 'VARCHAR', length: 32, nullable: false },
    },
    primaryKey: ['version'],
    ifNotExists: true,
  };
}

/** The changes one `ALTER_TABLE` can carry, in the order every SQL
 * translator emits their statements; `renameTo` and `moveToSchema`
 * come last. */
const ALTER_CHANGES = [
  'dropForeignKeys',
  'renameColumns',
  'alterColumns',
  'addColumns',
  'dropColumns',
  'addForeignKeys',
] as const;

/**
 * `actions` as the units a checkpoint counts. The engine runs an
 * `ALTER_TABLE` that carries several changes as several statements, and
 * a checkpoint after the whole action cannot say which of them landed.
 * Such an action becomes one `ALTER_TABLE` per change, in the engine's
 * own statement order, so each unit is one statement (or, for a
 * Postgres `alterColumns` entry, statements that are safe to repeat).
 * Every other action is one unit already.
 */
export function checkpointUnits(
  actions: ReadonlyArray<MigrationAction>,
): MigrationAction[] {
  const out: MigrationAction[] = [];
  for (const action of actions) {
    if (isRebuild(action) || action.type !== 'ALTER_TABLE') {
      out.push(action);
      continue;
    }
    const base = {
      type: action.type,
      table: action.table,
      ...(action.schema !== undefined ? { schema: action.schema } : {}),
    };
    const units: Record<string, unknown>[] = [];
    for (const change of ALTER_CHANGES) {
      const value = action[change];
      if (Array.isArray(value)) {
        for (const item of value) units.push({ ...base, [change]: [item] });
      } else {
        for (const [key, item] of Object.entries(value ?? {})) {
          units.push({ ...base, [change]: { [key]: item } });
        }
      }
    }
    // One unit: where checkpoints are used, a rename and a move given
    // together are one statement.
    const { renameTo, moveToSchema } = action;
    if (renameTo !== undefined || moveToSchema !== undefined) {
      units.push({
        ...base,
        ...(renameTo !== undefined ? { renameTo } : {}),
        ...(moveToSchema !== undefined ? { moveToSchema } : {}),
      });
    }
    if (units.length > 1) out.push(...(units as DdlQuery[]));
    else out.push(action);
  }
  return out;
}
