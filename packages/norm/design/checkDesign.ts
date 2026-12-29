/**
 * @fileoverview `checkDesign` — whether norm accepts a parsed design.
 * It builds the real definitions: the real `Column` factories and chain
 * methods, then `Entity()`, `Schema()` and `use()`, so every rule is
 * norm's own. Code snippets are never evaluated; inert stand-ins take
 * their place. Each issue is placed at the design path that caused it.
 * @module
 */
import {
  type BaseGuardian,
  Guardian,
  GuardianError,
} from '@tundralibs/guardian';
import { assertExpressions, assertQuery } from '@tundralibs/oql/asserts';
import {
  type AnyColumnBuilder,
  type AnyDefinition,
  Column,
  type ColumnSpec,
  Entity,
  Schema,
  use,
} from '../definition/mod.ts';
// Not in the definition barrel: the columns whose update default
// `Entity()` dropped.
import { droppedUpdateDefaults } from '../definition/entity.ts';
import { type DefinitionIssue, NormDefinitionError } from '../errors/mod.ts';
import { buildCellGuardian, rehydrateDefault } from '../guardians.ts';
import { CATALOGUE_FLAGS, catalogueFactory } from './catalogue.ts';
import type {
  CatalogueFactory,
  Design,
  DesignColumn,
  DesignDefault,
  DesignEntity,
  DesignIssue,
} from './types/mod.ts';

type Json = Record<string, unknown>;

/** A `.guard()` stand-in of the class norm expects for each value kind,
 * so `buildCellGuardian` can still layer its own checks on it. */
const GUARD_STAND_INS: Record<
  CatalogueFactory['valueKind'],
  () => BaseGuardian<unknown>
> = {
  string: () => Guardian.string(),
  time: () => Guardian.string(),
  number: () => Guardian.number(),
  bigint: () => Guardian.bigint(),
  boolean: () => Guardian.boolean(),
  date: () => Guardian.date(),
  json: () => Guardian.unknown(),
  binary: () => Guardian.unknown(),
  enum: () => Guardian.unknown(),
};

const identity = (v: unknown): unknown => v;

/** Norm's column sub-paths that the design spells differently. */
const COLUMN_SUBPATHS: Record<string, string> = {
  'default.insert': 'default',
  'default.update': 'defaultOnUpdate',
  'masked.source': 'source',
  'masked.fn': 'fn',
  'masked': '',
  'hashed': 'algorithm',
  'type': 'use',
};

/** What a built design yields: the definitions norm accepted, by entity
 * key, and the issues found. */
export type BuiltDesign = {
  readonly definitions: Record<string, AnyDefinition>;
  readonly issues: DesignIssue[];
};

const isJson = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isCode = (v: unknown): boolean =>
  isJson(v) && Object.keys(v).length === 1 && 'code' in v;

/** The name of the audit replica's own key column, read from norm. */
let replicaKeyColumn: string | undefined;
function replicaKey(): string {
  replicaKeyColumn ??= Entity('probe', { id: Column.integer() }, {
    pk: ['id'],
    audit: { name: 'Probe' },
  }).audit.definition.primaryKeys[0];
  return replicaKeyColumn;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

class Collector {
  public readonly issues: DesignIssue[] = [];

  public error(path: string, message: string, code?: string): void {
    this.issues.push({
      path,
      message,
      ...(code !== undefined ? { code } : {}),
      severity: 'error',
    });
  }

  /** Every issue of a thrown error at `path`, or the error itself. */
  public thrown(path: string, e: unknown): void {
    if (e instanceof NormDefinitionError) {
      for (const i of e.context.issues) {
        this.error(path, i.message, i.code ?? e.code);
      }
    } else this.error(path, messageOf(e));
  }
}

function defaultValue(d: DesignDefault): unknown {
  if ('value' in d) return d.value;
  if ('bigint' in d) return BigInt(d.bigint);
  if ('date' in d) return new Date(d.date);
  if ('expression' in d) {
    return {
      $$_expression: d.expression,
      ...(d.args !== undefined ? { args: d.args } : {}),
    };
  }
  return () => undefined;
}

/** The real builder for `col`, or `undefined` once a step failed. */
function buildColumn(
  c: Collector,
  path: string,
  col: Omit<DesignColumn, 'name'>,
): AnyColumnBuilder | undefined {
  const factory = catalogueFactory(col.use);
  if (factory === undefined) {
    c.error(`${path}.use`, `'${col.use}' is not a Column factory`);
    return undefined;
  }
  const design = col as Json;
  const args: unknown[] = [];
  for (const p of factory.params) {
    let v = design[p.name];
    if (p.position === null || v === undefined) continue;
    if (p.kind === 'code') {
      v = p.name === 'schema' ? Guardian.object({}) : (x: unknown) => String(x);
    } else if (p.kind === 'values' && isJson(v)) {
      v = (v.bigint as string[]).map((t) => BigInt(t));
    }
    args[p.position] = p.inOptions === true
      ? { ...(args[p.position] as Json | undefined), [p.name]: v }
      : v;
  }
  let builder: unknown;
  try {
    builder =
      (Column as unknown as Record<string, (...a: unknown[]) => unknown>)[
        factory.name
      ]!(...args);
  } catch (e) {
    // Norm does not say which parameter a factory refused.
    c.thrown(path, e);
    return undefined;
  }
  for (const flag of CATALOGUE_FLAGS) {
    const v = design[flag.name];
    if (v === undefined || v === false) continue;
    const arg = flag.kind === 'boolean'
      ? []
      : flag.kind === 'string'
      ? [v]
      : flag.kind === 'default'
      ? [defaultValue(v as DesignDefault)]
      : [
        flag.name === 'guard' ? GUARD_STAND_INS[factory.valueKind]() : identity,
      ];
    if (flag.kind === 'default' && 'expression' in (v as DesignDefault)) {
      // norm passes it on, and oql would refuse it at the first insert.
      try {
        assertExpressions(arg[0]);
      } catch (e) {
        c.error(`${path}.${flag.name}.expression`, messageOf(e));
        return undefined;
      }
    }
    const method = (builder as Record<string, unknown>)[flag.name];
    if (typeof method !== 'function') {
      c.error(
        `${path}.${flag.name}`,
        `.${flag.name}() does not exist on this column at this point of ` +
          `the chain`,
      );
      return undefined;
    }
    try {
      builder = (method as (...a: unknown[]) => unknown).apply(builder, arg);
    } catch (e) {
      c.thrown(`${path}.${flag.name}`, e);
      return undefined;
    }
  }
  return builder as AnyColumnBuilder;
}

/** The `Entity()` options a design entity describes, stand-ins in place
 * of its code. */
function entityOptions(
  e: DesignEntity,
  auditPK: AnyColumnBuilder | undefined,
): Json {
  const {
    key: _key,
    name: _name,
    columns: _columns,
    imports: _imports,
    fk,
    index,
    unique,
    hooks,
    audit,
    query,
    ...rest
  } = e as DesignEntity & Json;
  const byName = (list: unknown) =>
    Object.fromEntries(
      (list as { name: string; columns: string[] }[]).map((
        i,
      ) => [i.name, i.columns]),
    );
  return {
    ...rest,
    ...(fk !== undefined
      ? {
        fk: Object.fromEntries(
          (fk as { alias: string }[]).map(({ alias, ...def }) => [alias, def]),
        ),
      }
      : {}),
    ...(index !== undefined ? { index: byName(index) } : {}),
    ...(unique !== undefined ? { unique: byName(unique) } : {}),
    ...(hooks !== undefined
      ? {
        hooks: Object.fromEntries(
          Object.keys(hooks as Json).map((k) => [k, identity]),
        ),
      }
      : {}),
    ...(audit !== undefined
      ? {
        audit: {
          ...(audit as Json),
          ...(auditPK !== undefined ? { AuditPK: auditPK } : {}),
        },
      }
      : {}),
    ...(query !== undefined
      ? {
        query: isCode(query)
          ? { type: 'SELECT', table: '', projection: {} }
          : query,
      }
      : {}),
  };
}

/** Design path of one of norm's paths into a definition of `entity`. */
function designPath(entity: DesignEntity, path: string): string {
  const at = `entities.${entity.key}`;
  if (!path.startsWith('columns.')) return path === '' ? at : `${at}.${path}`;
  const col = entity.columns
    .map((c) => c.name)
    .filter((n) => path === `columns.${n}` || path.startsWith(`columns.${n}.`))
    .sort((a, b) => b.length - a.length)[0];
  if (col === undefined) return `${at}.${path}`;
  const sub = path.slice(`columns.${col}`.length + 1);
  const design = entity.columns.find((c) => c.name === col)!;
  return `${at}.columns.${col}${columnSubpath(design, sub)}`;
}

/** The design's spelling of norm's sub-path `sub` into `col`, as a
 * suffix. An insert default the design never wrote is the factory's own
 * generator, so its problem belongs to the factory's parameter. */
function columnSubpath(col: Omit<DesignColumn, 'name'>, sub: string): string {
  if (sub === '') return '';
  const params = catalogueFactory(col.use)?.params ?? [];
  const param = params.find((p) => (p.specField ?? p.name) === sub);
  if (param !== undefined) return `.${param.name}`;
  if (sub === 'default.insert' && col.default === undefined) {
    // The factory's own generator: its parameter when it has exactly one,
    // the column otherwise.
    const positional = params.filter((p) => p.position !== null);
    return positional.length === 1 ? `.${positional[0]!.name}` : '';
  }
  const mapped = COLUMN_SUBPATHS[sub] ?? sub;
  return mapped === '' ? '' : `.${mapped}`;
}

/** The message of a definition issue without its `Entity('…')…: ` prefix. */
const tail = (i: DefinitionIssue): string =>
  i.message.replace(/^Entity\('[^']*'\)[^:]*: /, '');

/**
 * Report a failed `Entity()` call against `entity`. Norm validates an
 * audit replica before its source, so a source problem can surface under
 * the replica's name: replica issues are re-asked of the source alone,
 * and a replica issue that repeats a source issue is dropped.
 */
function reportEntityFailure(
  c: Collector,
  entity: DesignEntity,
  error: unknown,
  columns: Record<string, AnyColumnBuilder>,
  options: Json,
): void {
  const at = `entities.${entity.key}`;
  if (!(error instanceof NormDefinitionError)) {
    c.error(at, messageOf(error));
    return;
  }
  const own = (i: DefinitionIssue) =>
    i.model === entity.name || i.model === '<anonymous>';
  const replica = error.context.issues.filter((i) => !own(i));
  let source = error.context.issues.filter(own);
  if (replica.length > 0 && source.length === 0) {
    try {
      Entity(entity.name, columns, { ...options, audit: undefined } as never);
    } catch (e) {
      if (!(e instanceof NormDefinitionError)) c.error(at, messageOf(e));
      else source = [...e.context.issues];
    }
  }
  for (const i of source) {
    c.error(designPath(entity, i.path), i.message, i.code ?? error.code);
  }
  const key = replicaKey();
  const auditPK = (entity as { audit?: { AuditPK?: DesignColumn } }).audit
    ?.AuditPK;
  for (const i of replica) {
    const repeats = source.some((s) =>
      s.path === i.path || tail(s) === tail(i)
    );
    if (repeats) continue;
    // The replica's own key column is the AuditPK, and its pk is that
    // column; everything else of the replica comes from `audit`.
    const sub = i.path === 'pk'
      ? ''
      : i.path === `columns.${key}` || i.path.startsWith(`columns.${key}.`)
      ? i.path.slice(`columns.${key}`.length + 1)
      : undefined;
    const path = sub === undefined
      ? `${at}.audit`
      : `${at}.audit.AuditPK${
        auditPK === undefined ? '' : columnSubpath(auditPK, sub)
      }`;
    c.error(path, i.message, i.code ?? error.code);
  }
}

/** Literal defaults (`value`, `bigint`, `date`) through the column's real
 * cell guardian: every column of `entity`, and its AuditPK. Skipped where
 * code (a guard, a json schema, a beforeWrite) would see the value first. */
function checkLiteralDefaults(
  c: Collector,
  entity: DesignEntity,
  def: AnyDefinition,
): void {
  const at = `entities.${entity.key}`;
  const columns = def.columns as Record<string, ColumnSpec>;
  const checks: [Omit<DesignColumn, 'name'>, ColumnSpec, string][] = entity
    .columns.map((
      col,
    ) => [col, columns[col.name]!, `${at}.columns.${col.name}`]);
  const auditPK = (entity as { audit?: { AuditPK?: DesignColumn } }).audit
    ?.AuditPK;
  const replica = (def as { audit?: { definition: AnyDefinition } }).audit
    ?.definition;
  if (auditPK !== undefined && replica !== undefined) {
    const spec = (replica.columns as Record<string, ColumnSpec>)[replicaKey()]!;
    checks.push([auditPK, spec, `${at}.audit.AuditPK`]);
  }
  for (const [col, spec, path] of checks) {
    if (
      col.guard !== undefined || col.beforeWrite !== undefined ||
      col.schema !== undefined
    ) continue;
    for (
      const [slot, stored] of [
        ['default', spec.default?.insert],
        ['defaultOnUpdate', spec.default?.update],
      ] as const
    ) {
      const d = col[slot];
      if (d === undefined || stored === undefined) continue;
      if (!('value' in d || 'bigint' in d || 'date' in d)) continue;
      try {
        buildCellGuardian(spec).parse(rehydrateDefault(spec, stored));
      } catch (e) {
        const messages = e instanceof GuardianError
          ? [...e.leafErrors()].map(({ error }) => error.message)
          : [messageOf(e)];
        for (const m of messages) {
          c.error(
            `${path}.${slot}`,
            `the default does not fit the column: ${m}`,
          );
        }
      }
    }
  }
}

/** One entity's definition, or `undefined` when norm refused it. */
function buildEntity(
  c: Collector,
  entity: DesignEntity,
): AnyDefinition | undefined {
  const at = `entities.${entity.key}`;
  const columns: Record<string, AnyColumnBuilder> = {};
  let built = true;
  for (const col of entity.columns) {
    const b = buildColumn(c, `${at}.columns.${col.name}`, col);
    if (b === undefined) built = false;
    else columns[col.name] = b;
  }
  const audit = (entity as { audit?: { AuditPK?: DesignColumn } }).audit;
  let auditPK: AnyColumnBuilder | undefined;
  if (audit?.AuditPK !== undefined) {
    auditPK = buildColumn(c, `${at}.audit.AuditPK`, audit.AuditPK);
    if (auditPK === undefined) built = false;
  }
  if (!built) return undefined;
  // A broken query is reported, and `Entity()` still asked: it has rules
  // of its own about the query.
  let queryOk = true;
  const query = (entity as { query?: unknown }).query;
  // Only a SELECT: Entity() refuses any other kind itself.
  if (isJson(query) && !isCode(query) && query.type === 'SELECT') {
    try {
      assertQuery(query);
    } catch (e) {
      c.thrown(`${at}.query`, e);
      queryOk = false;
    }
  }
  const options = entityOptions(entity, auditPK);
  let def: AnyDefinition;
  try {
    def = Entity(entity.name, columns, options as never) as AnyDefinition;
  } catch (e) {
    reportEntityFailure(c, entity, e, columns, options);
    return undefined;
  }
  checkLiteralDefaults(c, entity, def);
  for (const col of droppedUpdateDefaults(def)) {
    c.issues.push({
      path: `${at}.columns.${col}.defaultOnUpdate`,
      message: 'insertOnly wins: norm drops this update default',
      severity: 'warning',
    });
  }
  return queryOk ? def : undefined;
}

/**
 * Build every definition `design` describes with norm's real builders,
 * `Entity()`, `Schema()` and `use()`. Never throws: whatever norm raises
 * becomes an issue. The registry checks run only when every entity built.
 *
 * @returns The accepted definitions, by entity key, and the issues.
 */
export function buildDesign(design: Design): BuiltDesign {
  const c = new Collector();
  const definitions: Record<string, AnyDefinition> = {};
  let failed = false;
  for (const entity of design.entities) {
    const def = buildEntity(c, entity);
    if (def === undefined) failed = true;
    else definitions[entity.key] = def;
  }
  if (!failed) {
    try {
      use(Schema(design.name, definitions));
    } catch (e) {
      const norm = e instanceof NormDefinitionError ? e : undefined;
      const issues: readonly DefinitionIssue[] = norm?.context.issues ??
        [{ model: '<anonymous>', path: '', message: messageOf(e) }];
      for (const i of issues) {
        const owner = design.entities.find((x) => x.key === i.model);
        const auditor = design.entities.find((x) =>
          (x as { audit?: { name: string } }).audit?.name === i.model
        );
        const path = owner !== undefined
          ? designPath(owner, i.path)
          : auditor !== undefined
          ? `entities.${auditor.key}.audit.${i.path}`
          : 'name';
        c.error(path, i.message, i.code ?? norm?.code);
      }
    }
  }
  return { definitions, issues: c.issues };
}

/**
 * Whether norm accepts `design` (a result of `parseDesign`): every issue
 * norm reports, placed at its design path. Norm stops at the first
 * problem of each entity.
 */
export function checkDesign(design: Design): DesignIssue[] {
  return buildDesign(design).issues;
}
