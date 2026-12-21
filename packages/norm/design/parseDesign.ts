/**
 * @fileoverview `parseDesign` — the structural reading of a norm design
 * file: every key known and typed (strict, with `@tundralibs/guardian`),
 * plus the format's own rules: key patterns and reserved names, unique
 * names, one default form, flags the catalogue allows. Whether norm
 * accepts the definitions is `checkDesign`'s question.
 * @module
 */
import {
  type FinishedGuardian,
  Guardian,
  GuardianError,
  StringGuardian,
} from '@tundralibs/guardian';
import {
  CATALOGUE_FLAGS,
  catalogueFactory,
  COLUMN_CATALOGUE,
} from './catalogue.ts';
import type {
  CatalogueFactory,
  Design,
  DesignIssue,
  DesignParseResult,
} from './types/mod.ts';

type Json = Record<string, unknown>;

/** What an entity key and the schema name must match. */
export const KEY_PATTERN = /^[A-Z][A-Za-z0-9]*$/;
/** The longest entity key. */
export const MAX_KEY_LENGTH = 64;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/** A canonical integer: `007n` does not parse. */
const BIGINT_TEXT = /^(0|-?[1-9]\d*)$/;
/** Date text with seconds and an explicit zone, so it never reads as
 * local time. */
const DATE_TEXT =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/;
/** How deep a JSON value (a default, expression args, a query) may nest:
 * the checks and the generator walk it. */
const MAX_DEPTH = 64;

/** Words an import may not bind: reserved, or reserved in strict mode
 * (a module is strict). */
const RESERVED_WORDS: ReadonlySet<string> = new Set([
  'arguments',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'debugger',
  'default',
  'delete',
  'do',
  'else',
  'enum',
  'eval',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'instanceof',
  'interface',
  'let',
  'new',
  'null',
  'package',
  'private',
  'protected',
  'public',
  'return',
  'static',
  'super',
  'switch',
  'this',
  'throw',
  'true',
  'try',
  'typeof',
  'var',
  'void',
  'while',
  'with',
  'yield',
]);

/** Bindings the generated file itself uses. */
const GENERATED_BINDINGS: readonly string[] = ['Column', 'Entity', 'Date'];

/** Names an entity key may not take, compared case-insensitively: the
 * generated code's own identifiers and file names, and Windows device
 * names (a file `Con.ts` cannot be created there). */
export const RESERVED_KEYS: readonly string[] = [
  'column',
  'entity',
  'schema',
  'mod',
  // A `{ date }` default writes `new Date(…)` in the entity's own file.
  'date',
  'con',
  'prn',
  'aux',
  'nul',
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n) => [`com${n}`, `lpt${n}`]),
];

const DEFAULT_FORMS = ['value', 'bigint', 'date', 'expression', 'code'];
const FK_ACTIONS = ['CASCADE', 'RESTRICT', 'NO_ACTION', 'SET_NULL'] as const;

const isJson = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Whether `v` is date text naming an instant that exists. */
function isDateText(v: unknown): boolean {
  const m = typeof v === 'string' ? DATE_TEXT.exec(v) : null;
  if (m === null) return false;
  const [y, mo, d, h, mi, sec, oh = 0, om = 0] = m.slice(1).map((x) =>
    x === undefined ? undefined : Number(x)
  ) as number[];
  const leap = y! % 4 === 0 && (y! % 100 !== 0 || y! % 400 === 0);
  const days = mo === 2 && leap ? 29 : DAYS_IN_MONTH[mo! - 1];
  return days !== undefined && d! >= 1 && d! <= days && h! <= 23 &&
    mi! <= 59 && sec! <= 59 && oh <= 23 && om <= 59;
}

/** Whether `v` nests containers deeper than `MAX_DEPTH`. Iterative, so a
 * value nested past the stack limit is still measured. */
function tooDeep(v: unknown): boolean {
  const stack: [unknown, number][] = [[v, 1]];
  while (stack.length > 0) {
    const [x, depth] = stack.pop()!;
    if (typeof x !== 'object' || x === null) continue;
    if (depth > MAX_DEPTH) return true;
    for (const child of Object.values(x)) stack.push([child, depth + 1]);
  }
  return false;
}

const DATE_RULE =
  'must be date text such as 2024-01-31T09:30:00Z: seconds, and Z or an offset such as +05:30, on a day that exists';

const str = (): StringGuardian =>
  Guardian.unknown()
    .refine((v) => typeof v === 'string', 'must be a string')
    .process((v) => v as string, StringGuardian);
const num = () => Guardian.number().strict();
const bool = () => Guardian.boolean().strict();
const strings = () => Guardian.array(str());
const any = () => Guardian.unknown();
const code = () =>
  Guardian.object({
    code: str().refine((v) => v.trim() !== '', 'must not be empty'),
  }).strict();

const TOP = Guardian.object({
  format: Guardian.literal(1),
  name: str(),
  entities: Guardian.array(any()),
  layout: Guardian.record(Guardian.object({ x: num(), y: num() }).strict())
    .optional(),
}).strict();

const COMMON = {
  key: str(),
  name: str(),
  type: Guardian.enum(['TABLE', 'VIEW', 'QUERY']).optional(),
  comment: str().optional(),
  columns: Guardian.array(any()).minLength(1),
  defaultPageSize: num().optional(),
  cache: any().optional(),
  imports: Guardian.array(any()).optional(),
  hooks: any().optional(),
};

const ENTITY = {
  TABLE: Guardian.object({
    ...COMMON,
    dbSchema: str().optional(),
    renamedFrom: str().optional(),
    pk: strings().minLength(1),
    fk: Guardian.array(any()).optional(),
    index: Guardian.array(any()).optional(),
    unique: Guardian.array(any()).optional(),
    insert: strings().optional(),
    update: strings().optional(),
    temporal: any().optional(),
    audit: any().optional(),
  }).strict(),
  VIEW: Guardian.object({
    ...COMMON,
    dbSchema: str().optional(),
    query: any(),
    materialized: Guardian.literal(true).optional(),
    fk: Guardian.array(any()).optional(),
  }).strict(),
  QUERY: Guardian.object({ ...COMMON, query: any() }).strict(),
};

const FK_VIEW = {
  alias: str(),
  model: str(),
  on: Guardian.record(str()),
  reverseAs: str().optional(),
  reverseCardinality: Guardian.enum(['hasOne', 'hasMany']).optional(),
  project: bool().optional(),
  reverseProject: bool().optional(),
  nullSafe: bool().optional(),
};
const FK = {
  TABLE: Guardian.object({
    ...FK_VIEW,
    onDelete: Guardian.enum(FK_ACTIONS).optional(),
    onUpdate: Guardian.enum(FK_ACTIONS).optional(),
  }).strict(),
  VIEW: Guardian.object(FK_VIEW).strict(),
};

const INDEX = Guardian.object({ name: str(), columns: strings() }).strict();

const TIME_COLUMNS = {
  EffectiveFromColumn: str().optional(),
  EffectiveToColumn: str().optional(),
  asOfColumn: str().optional(),
  sentinel: str().optional(),
};
const TEMPORAL = Guardian.object({
  key: strings(),
  ...TIME_COLUMNS,
  replaceScheduled: bool().optional(),
}).strict();
const AUDIT = Guardian.object({
  name: str(),
  AuditPK: any().optional(),
  ...TIME_COLUMNS,
}).strict();

const HOOKS = {
  TABLE: Guardian.object({
    beforeInsert: code().optional(),
    beforeUpdate: code().optional(),
    afterRead: code().optional(),
    beforeDelete: code().optional(),
  }).strict(),
  READ: Guardian.object({ afterRead: code().optional() }).strict(),
};

const CACHE = Guardian.object({ minutes: num(), sliding: bool().optional() })
  .strict();

const IMPORT = Guardian.object({
  from: str().minLength(1),
  names: strings().optional(),
  default: str().optional(),
  namespace: str().optional(),
  typeOnly: bool().optional(),
}).strict();

/** Per factory: the strict shape of a column (`named`) or an AuditPK. */
const COLUMN_SHAPES = new Map<string, FinishedGuardian<unknown>>();

function columnShape(
  factory: CatalogueFactory,
  named: boolean,
): FinishedGuardian<unknown> {
  const id = `${factory.name}:${named}`;
  let shape = COLUMN_SHAPES.get(id);
  if (shape !== undefined) return shape;
  const fields: Record<string, FinishedGuardian<unknown>> = named
    ? { name: str(), use: str() }
    : { use: str() };
  for (const p of factory.params) {
    const g = p.kind === 'integer'
      ? num()
      : p.kind === 'choice'
      ? Guardian.enum(p.choices ?? [])
      : p.kind === 'boolean'
      ? bool()
      : p.kind === 'code'
      ? code()
      : p.kind === 'values'
      ? any()
      : str();
    fields[p.name] = p.required ? g : g.optional();
  }
  for (const f of CATALOGUE_FLAGS) {
    fields[f.name] = (f.kind === 'boolean'
      ? bool()
      : f.kind === 'string'
      ? str()
      : f.kind === 'code'
      ? code()
      : any()).optional();
  }
  shape = Guardian.object(fields).strict();
  COLUMN_SHAPES.set(id, shape);
  return shape;
}

/** Collects issues; `shape` runs a guardian and reports its leaves. */
class Reader {
  public readonly issues: DesignIssue[] = [];

  public error(path: string, message: string): void {
    this.issues.push({ path, message, severity: 'error' });
  }

  public warn(path: string, message: string): void {
    this.issues.push({ path, message, severity: 'warning' });
  }

  /** Whether `value` fits `guardian`; each failure becomes an issue under
   * `path`. Array positions go into the message, never the path. */
  public shape(
    path: string,
    value: unknown,
    guardian: FinishedGuardian<unknown>,
  ): boolean {
    try {
      guardian.parse(value);
      return true;
    } catch (e) {
      if (!(e instanceof GuardianError)) {
        this.error(path, 'is not valid');
        return false;
      }
      for (const { path: leaf, error } of e.leafErrors()) {
        const keys = leaf.filter((k) => typeof k === 'string');
        const item = leaf.find((k) => typeof k === 'number');
        const at = [path, ...keys].filter((k) => k !== '').join('.');
        const context = error.context as { type?: string };
        const message = context.type === 'unknown_property'
          ? 'is not a known key'
          : valueAt(value, leaf) === undefined
          ? 'is required'
          : item !== undefined
          ? `item ${item + 1}: ${error.message.replace(/^.*?: /, '')}`
          : error.message;
        this.error(at, message);
      }
      return false;
    }
  }
}

const valueAt = (v: unknown, path: readonly (string | number)[]): unknown =>
  path.reduce<unknown>(
    (at, k) =>
      (typeof at === 'object' && at !== null)
        ? (at as Json)[k as string]
        : undefined,
    v,
  );

/** `names`' entries that repeat an earlier one, or are `__proto__`. */
function checkNames(
  r: Reader,
  path: string,
  names: readonly unknown[],
  what: string,
  caseless = false,
): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (typeof name !== 'string') continue;
    if (name === '__proto__') {
      r.error(`${path}.${name}`, `'__proto__' cannot be a ${what} name`);
    }
    const id = caseless ? name.toLowerCase() : name;
    if (seen.has(id)) {
      r.error(
        `${path}.${name}`,
        `repeats the ${what} name '${name}'` +
          (caseless ? ' (names are compared ignoring case)' : ''),
      );
    }
    seen.add(id);
  }
}

/** `__proto__` where a column is named: `value` is a name or a list. */
function refuseProto(r: Reader, path: string, value: unknown): void {
  const names = Array.isArray(value) ? value : [value];
  if (names.includes('__proto__')) {
    r.error(path, "'__proto__' cannot name a column");
  }
}

function checkDefault(
  r: Reader,
  path: string,
  d: unknown,
  factory: CatalogueFactory,
  col: Json,
): void {
  if (!isJson(d)) {
    r.error(path, 'must be an object holding one default form');
    return;
  }
  const forms = DEFAULT_FORMS.filter((k) => k in d);
  if (forms.length !== 1) {
    r.error(
      path,
      `must hold exactly one of ${DEFAULT_FORMS.join(', ')}` +
        (forms.length > 1 ? ` (found ${forms.join(', ')})` : ''),
    );
    return;
  }
  const form = forms[0]!;
  for (const k of Object.keys(d)) {
    if (k !== form && !(form === 'expression' && k === 'args')) {
      r.error(`${path}.${k}`, 'is not a known key');
    }
  }
  const v = d[form];
  if (form === 'value') {
    if (v === null) {
      r.error(
        `${path}.value`,
        'cannot be null: omit the default, or declare the column nullable',
      );
      return;
    }
    if (tooDeep(v)) {
      r.error(`${path}.value`, `nests deeper than ${MAX_DEPTH} levels`);
      return;
    }
  } else if (form === 'bigint') {
    if (typeof v !== 'string' || !BIGINT_TEXT.test(v)) {
      r.error(
        `${path}.bigint`,
        'must be a whole number written as a string, without leading zeros',
      );
      return;
    }
  } else if (form === 'date') {
    if (!isDateText(v)) {
      r.error(`${path}.date`, DATE_RULE);
      return;
    }
  } else {
    if (typeof v !== 'string' || v.trim() === '') {
      r.error(`${path}.${form}`, 'must be a non-empty string');
    }
    if (form === 'expression' && tooDeep(d.args)) {
      r.error(`${path}.args`, `nests deeper than ${MAX_DEPTH} levels`);
    }
    return;
  }
  checkLiteral(r, path, form, v, factory, col);
}

/** What a literal default must be on each kind of column: the form, and
 * for `value` the JavaScript type, the column's TypeScript type allows. */
export const LITERALS: Record<
  Exclude<CatalogueFactory['valueKind'], 'enum'>,
  { form: string; fits?: (v: unknown) => boolean; label?: string } | undefined
> = {
  string: {
    form: 'value',
    fits: (v) => typeof v === 'string',
    label: 'a string',
  },
  time: {
    form: 'value',
    fits: (v) => typeof v === 'string',
    label: 'a string',
  },
  number: {
    form: 'value',
    fits: (v) => typeof v === 'number' && Number.isFinite(v),
    label: 'a number',
  },
  boolean: {
    form: 'value',
    fits: (v) => typeof v === 'boolean',
    label: 'true or false',
  },
  bigint: { form: 'bigint' },
  date: { form: 'date' },
  json: { form: 'value', fits: isJson, label: 'an object' },
  binary: undefined,
};

/** A literal default (`value`, `bigint` or `date`) against its column. */
function checkLiteral(
  r: Reader,
  path: string,
  form: string,
  v: unknown,
  factory: CatalogueFactory,
  col: Json,
): void {
  const use = `Column.${factory.name}()`;
  if (factory.valueKind === 'enum') {
    const values = col.values;
    const allowed = Array.isArray(values)
      ? values
      : isJson(values) && Array.isArray(values.bigint)
      ? values.bigint
      : undefined;
    if (allowed === undefined) return;
    const want = Array.isArray(values) ? 'value' : 'bigint';
    if (form !== want) {
      r.error(path, `${use} with these values takes { ${want} }`);
    } else if (!allowed.includes(v)) {
      r.error(
        `${path}.${form}`,
        `must be one of the enum's values: ${
          allowed.map((x) => JSON.stringify(x)).join(', ')
        }`,
      );
    }
    return;
  }
  const rule = LITERALS[factory.valueKind];
  if (rule === undefined) {
    r.error(
      path,
      `${use} takes no literal default; use { code } or { expression }`,
    );
  } else if (form !== rule.form) {
    r.error(path, `${use} takes { ${rule.form} } as a literal default`);
  } else if (rule.fits !== undefined && !rule.fits(v)) {
    r.error(`${path}.value`, `must be ${rule.label} for ${use}`);
  }
}

function checkValues(r: Reader, path: string, v: unknown): void {
  if (Array.isArray(v)) {
    if (
      !v.every((x) => typeof x === 'string') &&
      !v.every((x) => typeof x === 'number' && Number.isFinite(x))
    ) {
      r.error(path, 'must be all strings or all numbers');
    }
    return;
  }
  if (r.shape(path, v, Guardian.object({ bigint: strings() }).strict())) {
    const texts = (v as { bigint: string[] }).bigint;
    if (!texts.every((t) => BIGINT_TEXT.test(t))) {
      r.error(
        `${path}.bigint`,
        'must hold whole numbers written as strings, without leading zeros',
      );
    }
  }
}

/**
 * One column (`named`), or an AuditPK (no name). `kind` is the entity's
 * kind, for the flags a VIEW or QUERY refuses.
 */
function readColumn(
  r: Reader,
  path: string,
  col: Json,
  kind: string,
  named: boolean,
): void {
  const use = col.use;
  const factory = typeof use === 'string' ? catalogueFactory(use) : undefined;
  if (factory === undefined) {
    r.error(
      `${path}.use`,
      typeof use === 'string'
        ? `'${use}' is not a Column factory; known: ${
          COLUMN_CATALOGUE.map((f) => f.name).join(', ')
        }`
        : 'is required, and must name a Column factory',
    );
    return;
  }
  if (!r.shape(path, col, columnShape(factory, named))) return;

  if (col.values !== undefined) checkValues(r, `${path}.values`, col.values);
  if (col.schema !== undefined && col.shape !== undefined) {
    r.error(`${path}.shape`, 'give schema or shape, not both');
  }
  for (const slot of ['default', 'defaultOnUpdate']) {
    if (col[slot] !== undefined) {
      checkDefault(r, `${path}.${slot}`, col[slot], factory, col);
    }
  }
  for (const field of ['source', 'renamedFrom']) {
    refuseProto(r, `${path}.${field}`, col[field]);
  }
  if (kind !== 'TABLE' && factory.presetDefault === true) {
    r.error(
      `${path}.use`,
      `Column.${factory.name}() carries an insert default, which a ${kind} ` +
        `refuses`,
    );
  }
  const refuses = { ...factory.refuses };
  for (const form of factory.forms ?? []) {
    if (col[form.param] !== undefined) Object.assign(refuses, form.refuses);
  }
  for (const flag of CATALOGUE_FLAGS) {
    const v = col[flag.name];
    if (v === undefined || v === false) continue;
    const reason = refuses[flag.name];
    if (reason !== undefined) {
      r.error(`${path}.${flag.name}`, `Column.${factory.name}(): ${reason}`);
    } else if (flag.requires !== undefined && col[flag.requires] !== true) {
      r.error(`${path}.${flag.name}`, `needs ${flag.requires}: true`);
    } else if (flag.tableOnly === true && kind !== 'TABLE') {
      r.error(`${path}.${flag.name}`, `is refused on a ${kind} column`);
    }
  }
}

function readImports(
  r: Reader,
  path: string,
  imports: unknown[],
  key: string,
): void {
  const bound = new Set<string>();
  imports.forEach((imp, i) => {
    if (!r.shape(path, imp, IMPORT)) return;
    const { names, default: def, namespace, typeOnly } = imp as {
      names?: string[];
      default?: string;
      namespace?: string;
      typeOnly?: boolean;
    };
    const at = `import ${i + 1}`;
    if (names === undefined && def === undefined && namespace === undefined) {
      r.error(path, `${at} binds nothing: give names, default or namespace`);
    }
    if (names !== undefined && namespace !== undefined) {
      r.error(path, `${at}: namespace cannot be combined with names`);
    }
    if (typeOnly === true && def !== undefined && (names ?? namespace)) {
      r.error(
        path,
        `${at}: a type-only import binds a default or the rest, not both`,
      );
    }
    for (const id of [...(names ?? []), def, namespace]) {
      if (id === undefined) continue;
      if (!IDENTIFIER.test(id) || RESERVED_WORDS.has(id)) {
        r.error(path, `${at}: '${id}' is not a name an import can bind`);
      } else if ([...GENERATED_BINDINGS, key].includes(id)) {
        r.error(path, `${at}: '${id}' is a name the generated file uses`);
      } else if (bound.has(id)) {
        r.error(path, `${at}: '${id}' is already bound by another import`);
      }
      bound.add(id);
    }
  });
}

function readEntity(
  r: Reader,
  path: string,
  e: Json,
  kind: string,
  key: string,
): void {
  const shape = ENTITY[kind as keyof typeof ENTITY];
  r.shape(path, e, shape);
  for (const list of ['pk', 'insert', 'update']) {
    refuseProto(r, `${path}.${list}`, e[list]);
  }

  if (Array.isArray(e.columns)) {
    const names: unknown[] = [];
    e.columns.forEach((col, i) => {
      const name = isJson(col) ? col.name : undefined;
      if (typeof name !== 'string' || name === '') {
        r.error(`${path}.columns`, `column ${i + 1} has no name`);
        return;
      }
      names.push(name);
      readColumn(r, `${path}.columns.${name}`, col as Json, kind, true);
    });
    checkNames(r, `${path}.columns`, names, 'column');
  }

  if (Array.isArray(e.fk) && kind !== 'QUERY') {
    const fkShape = FK[kind as keyof typeof FK];
    const aliases: unknown[] = [];
    e.fk.forEach((fk, i) => {
      const alias = isJson(fk) ? fk.alias : undefined;
      if (typeof alias !== 'string' || alias === '') {
        r.error(`${path}.fk`, `foreign key ${i + 1} has no alias`);
        return;
      }
      aliases.push(alias);
      const at = `${path}.fk.${alias}`;
      if (r.shape(at, fk, fkShape)) {
        const on = (fk as Json).on as Json;
        checkNames(r, `${at}.on`, Object.keys(on), 'column');
        refuseProto(r, `${at}.on`, Object.values(on));
      }
    });
    checkNames(r, `${path}.fk`, aliases, 'foreign key');
  }

  for (const list of ['index', 'unique']) {
    const entries = e[list];
    if (!Array.isArray(entries) || kind !== 'TABLE') continue;
    const names: unknown[] = [];
    entries.forEach((entry, i) => {
      const name = isJson(entry) ? entry.name : undefined;
      if (typeof name !== 'string' || name === '') {
        r.error(`${path}.${list}`, `${list} ${i + 1} has no name`);
        return;
      }
      names.push(name);
      r.shape(`${path}.${list}.${name}`, entry, INDEX);
      refuseProto(r, `${path}.${list}.${name}.columns`, entry.columns);
    });
    checkNames(r, `${path}.${list}`, names, list);
  }

  if (kind === 'TABLE') {
    if (
      e.temporal !== undefined &&
      r.shape(`${path}.temporal`, e.temporal, TEMPORAL)
    ) {
      readTimeColumns(r, `${path}.temporal`, e.temporal as Json);
      refuseProto(r, `${path}.temporal.key`, (e.temporal as Json).key);
    }
    if (e.audit !== undefined && r.shape(`${path}.audit`, e.audit, AUDIT)) {
      readTimeColumns(r, `${path}.audit`, e.audit as Json);
      const pk = (e.audit as Json).AuditPK;
      if (pk !== undefined) {
        if (isJson(pk)) {
          readColumn(r, `${path}.audit.AuditPK`, pk, 'TABLE', false);
        } else r.error(`${path}.audit.AuditPK`, 'must be a column object');
      }
    }
  }

  if (e.hooks !== undefined) {
    r.shape(
      `${path}.hooks`,
      e.hooks,
      kind === 'TABLE' ? HOOKS.TABLE : HOOKS.READ,
    );
  }
  if (e.cache !== undefined && typeof e.cache !== 'number') {
    if (isJson(e.cache)) r.shape(`${path}.cache`, e.cache, CACHE);
    else r.error(`${path}.cache`, 'must be minutes, or { minutes, sliding }');
  }
  if (kind !== 'TABLE' && e.query !== undefined) {
    const q = e.query;
    const isCode = isJson(q) && Object.keys(q).length === 1 && 'code' in q;
    if (isCode) r.shape(`${path}.query`, q, code());
    else if (!isJson(q)) {
      r.error(`${path}.query`, 'must be an OQL SELECT object, or { code }');
    } else if (tooDeep(q)) {
      r.error(`${path}.query`, `nests deeper than ${MAX_DEPTH} levels`);
    }
  }
  if (Array.isArray(e.imports)) {
    readImports(r, `${path}.imports`, e.imports, key);
  }
}

/** The column names and the sentinel of `temporal` or `audit`. */
function readTimeColumns(r: Reader, path: string, o: Json): void {
  for (
    const field of ['EffectiveFromColumn', 'EffectiveToColumn', 'asOfColumn']
  ) {
    refuseProto(r, `${path}.${field}`, o[field]);
  }
  if (o.sentinel !== undefined && !isDateText(o.sentinel)) {
    r.error(`${path}.sentinel`, DATE_RULE);
  }
}

/**
 * Read `input` (the JSON-parsed design file) as format 1. Never throws:
 * every problem is an issue, located by keys and names.
 *
 * @returns The design, when no issue is an error, and every issue found.
 */
export function parseDesign(input: unknown): DesignParseResult {
  const r = new Reader();
  if (!r.shape('', input, TOP)) {
    if (!isJson(input)) return { issues: r.issues };
  }
  const top = input as Json;
  const schemaName = top.name;
  if (typeof schemaName === 'string' && !KEY_PATTERN.test(schemaName)) {
    r.error(
      'name',
      'must start with an uppercase letter and hold only letters and digits',
    );
  }

  const keys: unknown[] = [];
  const entities = Array.isArray(top.entities) ? top.entities : [];
  entities.forEach((e, i) => {
    const key = isJson(e) ? e.key : undefined;
    if (typeof key !== 'string' || key === '') {
      r.error('entities', `entity ${i + 1} has no key`);
      return;
    }
    keys.push(key);
    const path = `entities.${key}`;
    if (key.length > MAX_KEY_LENGTH) {
      r.error(`${path}.key`, `must be at most ${MAX_KEY_LENGTH} characters`);
    } else if (!KEY_PATTERN.test(key)) {
      r.error(
        `${path}.key`,
        'must start with an uppercase letter and hold only letters and digits',
      );
    }
    const reserved = typeof schemaName === 'string'
      ? [...RESERVED_KEYS, `${schemaName}Schema`.toLowerCase()]
      : RESERVED_KEYS;
    if (reserved.includes(key.toLowerCase())) {
      r.error(`${path}.key`, `'${key}' is reserved; choose another key`);
    }
    const kind = (e as Json).type ?? 'TABLE';
    if (kind !== 'TABLE' && kind !== 'VIEW' && kind !== 'QUERY') {
      r.error(`${path}.type`, 'must be TABLE, VIEW or QUERY');
      return;
    }
    readEntity(r, path, e as Json, kind, key);
  });
  checkNames(r, 'entities', keys, 'entity', true);

  if (isJson(top.layout)) {
    for (const k of Object.keys(top.layout)) {
      if (!keys.includes(k)) {
        r.warn(`layout.${k}`, 'names no entity of the design');
      }
    }
  }

  const failed = r.issues.some((i) => i.severity === 'error');
  return failed
    ? { issues: r.issues }
    : { design: input as Design, issues: r.issues };
}
