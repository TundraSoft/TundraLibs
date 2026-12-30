/**
 * @module
 *
 * Definition → Guardian generation. Every entity's column specs
 * compile into insert/update `ObjectGuardian`s exactly once (at
 * `use()`-time compile); repos validate payloads against them.
 *
 * - The cell's real validator is `spec.guard` — an already-built
 *   Guardian from `.guard(g)` — falling back to the bare primitive
 *   guardian for the column's kind when absent. Physical guards norm
 *   itself owns (declared VARCHAR width, INTEGER integer-ness) still
 *   layer on top either way, since those protect a constraint the
 *   FACTORY declared independently of whatever `.guard()` says.
 * - DEFAULTS are applied BY the generated Guardian via
 *   `.optional(default)` — norm generates them at write time; they
 *   are never DDL. Function defaults are called per parse; literals
 *   pass through rehydration. DB-side expression defaults cannot live
 *   in a Guardian — the repo injects those after validation.
 * - Write scoping falls out structurally: `disableInsert` /
 *   `disableUpdate` columns (hash siblings, scope-excluded columns)
 *   are absent from the shape, and `.strict()` rejects unknown keys —
 *   passing an out-of-scope column is a loud validation error.
 *
 * @since 1.0.0
 */

import {
  type BigIntGuardian,
  type BooleanGuardian,
  DateGuardian,
  EnumGuardian,
  type FinishedGuardian,
  Guardian,
  GuardianError,
  type NumberGuardian,
  type ObjectGuardian,
  StringGuardian,
} from '@tundralibs/guardian';
import { asUtc, isDateText, rollsOver, toTimeOfDay } from './calendar.ts';
import type { ColumnSpec } from './definition/mod.ts';
import { BINARY_TYPES, isExpressionValue } from './definition/Column.ts';
import { NormValidationError, type ValidationIssue } from './errors/mod.ts';

// Re-exported for the runtime importers (compile.ts / Repo.ts) that
// have historically pulled it from here — the ONE definition lives in
// `definition/Column.ts` (leaf; owns `ExpressionDefault`).
export { isExpressionValue };

const STRING_TYPES: ReadonlySet<string> = new Set([
  'CHAR',
  'VARCHAR',
  'TEXT',
  'CLOB',
  'UUID',
  'XML',
]);
/** Column types whose JS value is `Date`. Exported for reuse by
 * {@link Repo}'s read-path date decode — SQLite has no native
 * date/time storage, so these come back as the ISO string norm wrote,
 * not a `Date` instance. `TIME` is not one: its value is an
 * `HH:MM:SS` string. */
export const DATE_TYPES: ReadonlySet<string> = new Set([
  'DATE',
  'DATETIME',
  'TIMESTAMP',
  'TIMESTAMPTZ',
]);

/**
 * Build the guardian for one column CELL from its spec: `spec.guard`
 * when the column declared one (`.guard(g)`), wrapped in norm's own
 * physical guards (declared width, integer-ness); the bare primitive
 * guardian for the kind otherwise. `nullable: true` closes the chain
 * with `.nullable()`.
 */
export function buildCellGuardian(spec: ColumnSpec): FinishedGuardian<unknown> {
  const base = buildBase(spec);
  return spec.nullable === true ? base.nullable() : base;
}

function buildBase(spec: ColumnSpec) {
  // Column.enum(values) already computed the right physical width from
  // the values themselves — an EnumGuardian is never the concrete class
  // (StringGuardian/NumberGuardian/…) the per-kind branches below
  // assume, so it short-circuits BEFORE any of them cast and call a
  // method the class doesn't have.
  if (spec.guard instanceof EnumGuardian) return spec.guard;

  const type = spec.type;

  if (STRING_TYPES.has(type)) {
    let g = (spec.guard as StringGuardian | undefined) ?? Guardian.string();
    // Digest columns: `length` is the DIGEST's storage size, not a
    // plaintext cap — a `.guard()` constrains the caller-supplied
    // plaintext instead. Otherwise the declared VARCHAR width is
    // enforced regardless of what `.guard()` says, so a looser guard
    // can never let a value through the physical column can't hold.
    if (typeof spec.length === 'number' && spec.hashed === undefined) {
      g = g.maxLength(spec.length);
    }
    return g;
  }

  if (
    type === 'INTEGER' || type === 'INT' || type === 'TINYINT' ||
    type === 'SMALLINT' || type === 'BIT'
  ) {
    return ((spec.guard as NumberGuardian | undefined) ?? Guardian.number())
      .integer();
  }

  if (
    type === 'DECIMAL' || type === 'NUMERIC' || type === 'FLOAT' ||
    type === 'DOUBLE' || type === 'REAL'
  ) {
    return (spec.guard as NumberGuardian | undefined) ?? Guardian.number();
  }

  if (type === 'BIGINT') {
    return (spec.guard as BigIntGuardian | undefined) ?? Guardian.bigint();
  }

  if (DATE_TYPES.has(type)) {
    // An offset-less date-time string is marked UTC before the guard
    // parses it.
    const guard = (spec.guard as DateGuardian | undefined) ?? Guardian.date();
    return Guardian.unknown()
      .process((v) => {
        const marked = asUtc(v);
        // Report the string the caller sent, without the added `Z`. A
        // day the runtime would roll over is refused, not stored shifted,
        // and so is text that is not ISO 8601.
        if (
          typeof v === 'string' &&
          (!isDateText(v) || rollsOver(v) ||
            (marked !== v && Number.isNaN(Date.parse(marked as string))))
        ) {
          throw new GuardianError(`Cannot coerce "${v}" to Date`, {
            expected: 'ISO 8601 date-time',
            got: v,
            comparison: 'coerce',
            type: 'date',
          });
        }
        return guard.parse(marked);
      }, DateGuardian);
  }

  if (type === 'TIME') {
    // A time-of-day string or a Date, canonicalized to `HH:MM:SS` before
    // any `.guard()` rule sees it.
    const time = Guardian.unknown()
      .refine(
        (v) => toTimeOfDay(v) !== undefined,
        "must be a time of day ('HH:MM', 'HH:MM:SS[.ffffff]') or a Date",
      )
      .process((v) => toTimeOfDay(v)!, StringGuardian);
    const guard = spec.guard as StringGuardian | undefined;
    return guard === undefined
      ? time
      : time.process((v) => guard.parse(v), StringGuardian);
  }

  if (type === 'BOOLEAN') {
    return (spec.guard as BooleanGuardian | undefined) ?? Guardian.boolean();
  }

  if (type === 'JSON' || type === 'JSONB') {
    // Column.json(schema) — the schema IS the real per-key validator;
    // no forced .strict()/.strip(), the caller's own guardian already
    // chose that.
    if (spec.jsonSchema !== undefined) return spec.jsonSchema;
    if (spec.guard !== undefined) return spec.guard;
    return Guardian.unknown().refine(
      (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
      'must be a non-array object',
    );
  }

  if (BINARY_TYPES.has(type)) {
    if (spec.guard !== undefined) return spec.guard;
    return Guardian.unknown().refine(
      (v) => v instanceof Uint8Array,
      'must be a Uint8Array',
    );
  }

  // Unrecognised — the definition layer only emits the types above,
  // but be defensive for hand-built specs.
  return spec.guard ?? Guardian.unknown();
}

/**
 * Rehydrate a stored literal default to the column's JS value type
 * (bigint-as-string → BigInt, ISO string → Date, hex → a generator of
 * a fresh `Uint8Array` per use, so a row that changes its bytes cannot
 * change the default). Functions pass through untouched (called by the
 * Guardian per parse).
 */
export function rehydrateDefault(spec: ColumnSpec, v: unknown): unknown {
  if (typeof v === 'function') return v;
  if (spec.type === 'BIGINT' && typeof v === 'string') return BigInt(v);
  if (DATE_TYPES.has(spec.type) && typeof v === 'string') {
    return new Date(asUtc(v));
  }
  if (BINARY_TYPES.has(spec.type) && typeof v === 'string') {
    return () =>
      Uint8Array.from(
        { length: v.length / 2 },
        (_, i) => Number.parseInt(v.slice(i * 2, i * 2 + 2), 16),
      );
  }
  return v;
}

/** The pair of write guardians compiled per TABLE entity. */
export type WriteGuardians = {
  readonly insert: ObjectGuardian<Record<string, unknown>>;
  readonly update: ObjectGuardian<Record<string, unknown>>;
};

/**
 * Compose per-column guardians into the entity's insert and update
 * guardians.
 *
 * - Insert: `disableInsert` columns excluded. A column is optional
 *   when nullable or defaulted; JS defaults (literal / function) ride
 *   on `.optional(default)` so THE GUARDIAN fills them; expression
 *   defaults leave the column plain-optional (repo injects the marker
 *   after validation).
 * - Update: `disableUpdate` columns excluded; everything optional.
 *   `defaultOnUpdate` rides on `.optional(default)` — the auto-touch
 *   IS the guardian filling the missing value.
 * - Both `.strict()`: unknown keys (out-of-scope columns included)
 *   are loud errors.
 */
export function buildWriteGuardians(
  columns: Record<string, ColumnSpec>,
): WriteGuardians {
  const insertShape: Record<string, FinishedGuardian<unknown>> = {};
  const updateShape: Record<string, FinishedGuardian<unknown>> = {};

  for (const [name, spec] of Object.entries(columns)) {
    if (spec.disableInsert !== true) {
      const cell = buildCellGuardian(spec);
      const d = spec.default?.insert;
      if (d !== undefined && !isExpressionValue(d)) {
        insertShape[name] = cell.optional(
          rehydrateDefault(spec, d) as never,
        );
      } else if (spec.nullable === true || d !== undefined) {
        insertShape[name] = cell.optional();
      } else {
        insertShape[name] = cell;
      }
    }
    if (spec.disableUpdate !== true) {
      const cell = buildCellGuardian(spec);
      const d = spec.default?.update;
      updateShape[name] = d !== undefined && !isExpressionValue(d)
        ? cell.optional(rehydrateDefault(spec, d) as never)
        : cell.optional();
    }
  }

  return {
    insert: Guardian.object(insertShape).strict() as ObjectGuardian<
      Record<string, unknown>
    >,
    update: Guardian.object(updateShape).strict() as ObjectGuardian<
      Record<string, unknown>
    >,
  };
}

/** The text of a failed rule. A default message can quote the value it
 * was given; an encrypted column's gets that value redacted. */
const issueMessage = (error: GuardianError, encrypted: boolean): string =>
  encrypted ? error.toJSON().message : error.message;

/**
 * Validate one or more row payloads against `guardian`, translating
 * failures into a {@link NormValidationError} with structured
 * per-field issues. Returns the PARSED rows — Guardian-applied
 * defaults included.
 *
 * For batched inserts the leaf path is prefixed `[<i>].` so callers
 * can locate the bad row. A failure on one of the `encrypted` columns
 * leaves the `GuardianError` off as the cause, since it holds the value.
 */
export function validateRows(
  guardian: ObjectGuardian<Record<string, unknown>>,
  rows: ReadonlyArray<Record<string, unknown>>,
  meta: { model: string; op: 'insert' | 'update' | 'upsert' },
  isBatch: boolean,
  encrypted: ReadonlySet<string> = new Set(),
): Record<string, unknown>[] {
  const issues: ValidationIssue[] = [];
  let holdsPlaintext = false;
  let firstError: GuardianError | undefined;
  const parsed: Record<string, unknown>[] = [];
  for (let i = 0; i < rows.length; i++) {
    try {
      parsed.push(guardian.parse(rows[i]) as Record<string, unknown>);
    } catch (e) {
      if (!(e instanceof GuardianError)) throw e;
      firstError ??= e;
      const prefix = isBatch ? `[${i}].` : '';
      for (const { path, error } of e.leafErrors()) {
        const isEncrypted = encrypted.has(String(path[0]));
        holdsPlaintext ||= isEncrypted;
        issues.push({
          model: meta.model,
          op: meta.op,
          path: prefix + path.join('.'),
          message: issueMessage(error, isEncrypted),
        });
      }
    }
  }
  if (issues.length > 0) {
    throw new NormValidationError(
      { issues },
      holdsPlaintext ? undefined : firstError,
    );
  }
  return parsed;
}

/**
 * Parse one system-filled default with its column's cell guardian. A
 * default on a column outside the write pick-list never passes through
 * the entity guardian, so the repo parses it here.
 *
 * @returns The parsed value, which is what a written value is stored
 *   as. When a rule fails, `value` as it came, and `issues` gains one
 *   issue per failed rule, at `path`.
 */
export function parseDefault(
  guard: FinishedGuardian<unknown>,
  value: unknown,
  meta: { model: string; op: 'insert' | 'update' | 'upsert' },
  path: string,
  issues: ValidationIssue[],
  encrypted: boolean,
): unknown {
  try {
    return guard.parse(value);
  } catch (e) {
    if (!(e instanceof GuardianError)) throw e;
    for (const { path: leaf, error } of e.leafErrors()) {
      issues.push({
        ...meta,
        path: [path, ...leaf].join('.'),
        message: issueMessage(error, encrypted),
      });
    }
    return value;
  }
}
