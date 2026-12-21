/**
 * @fileoverview `generateModels` — the norm model files a parsed design
 * describes, as text: one `<key>.ts` per entity holding its `Entity()`
 * call, and a `mod.ts` barrel holding the `Schema()`. Code snippets are
 * pasted as written. The output is deterministic.
 * @module
 */
import { CATALOGUE_FLAGS, catalogueFactory } from './catalogue.ts';
import { withGeneratedHeader } from './header.ts';
import type {
  Design,
  DesignCode,
  DesignColumn,
  DesignDefault,
  DesignEntity,
  DesignImport,
  GeneratedModels,
} from './types/mod.ts';

type Json = Record<string, unknown>;

const LINE_WIDTH = 80;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
const INTEGER_LIKE = /^(0|[1-9]\d*)$/;

/** Source text emitted as it is. */
class Raw {
  constructor(public readonly text: string) {}
}

/** An object literal whose keys keep the given order. */
class Obj {
  constructor(public readonly entries: readonly [string, unknown][]) {}
}

const isJson = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** `o`'s keys in `order`, so the design's own key order never shows. */
const ordered = (o: Json, order: readonly string[]): Obj =>
  new Obj(order.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

const FK_KEYS = [
  'model',
  'on',
  'onDelete',
  'onUpdate',
  'reverseAs',
  'reverseCardinality',
  'project',
  'reverseProject',
  'nullSafe',
];
const TIME_KEYS = [
  'EffectiveFromColumn',
  'EffectiveToColumn',
  'asOfColumn',
  'sentinel',
];
const HOOK_KEYS = ['beforeInsert', 'beforeUpdate', 'afterRead', 'beforeDelete'];

/** `s` as a single-quoted literal, escaped so it reads back the same. */
function quote(s: string): string {
  let out = "'";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    const unit = s.charCodeAt(i);
    if (ch === '\\' || ch === "'") out += `\\${ch}`;
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += ch + s[i + 1];
        i++;
      } else out += `\\u${unit.toString(16)}`;
    } else if (
      unit < 0x20 || unit === 0x7f || unit === 0x2028 || unit === 0x2029 ||
      (unit >= 0xdc00 && unit <= 0xdfff)
    ) {
      out += `\\u${unit.toString(16).padStart(4, '0')}`;
    } else out += ch;
  }
  return `${out}'`;
}

/** An object key: bare when it is an identifier. `__proto__` is computed,
 * since any other spelling sets the prototype instead of a key. */
const propKey = (k: string): string =>
  k === '__proto__' ? `['__proto__']` : IDENTIFIER.test(k) ? k : quote(k);

/** The entries of a container, keyed for objects. */
function entriesOf(v: object): [string | undefined, unknown][] {
  return Array.isArray(v)
    ? v.map((x) => [undefined, x])
    : v instanceof Obj
    ? [...v.entries]
    : Object.entries(v as Json);
}

const entryHead = (k: string | undefined): string =>
  k === undefined ? '' : `${propKey(k)}: `;

/**
 * `v` on one line, whatever its length. Each container's text is built
 * once from its children's, so the cost is linear in the size of `v`.
 */
function flat(v: unknown, cache: Map<object, string>): string {
  if (v instanceof Raw) return v.text;
  if (typeof v === 'string') return quote(v);
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'boolean' || v === null) return String(v);
  const container = v as object;
  const known = cache.get(container);
  if (known !== undefined) return known;
  const entries = entriesOf(container);
  const inner = entries.map(([k, x]) => entryHead(k) + flat(x, cache))
    .join(', ');
  const text = Array.isArray(v)
    ? `[${inner}]`
    : entries.length === 0
    ? '{}'
    : `{ ${inner} }`;
  cache.set(container, text);
  return text;
}

/**
 * `v` as source, at `indent` columns, after `used` columns of the same
 * line. Arrays and objects stay on one line when they fit, and break
 * one entry per line, with trailing commas, when they do not.
 */
function emit(
  v: unknown,
  indent: number,
  used: number,
  cache: Map<object, string> = new Map(),
): string {
  const one = flat(v, cache);
  if (
    typeof v !== 'object' || v === null || v instanceof Raw ||
    (!one.includes('\n') && used + one.length <= LINE_WIDTH)
  ) return one;
  const entries = entriesOf(v);
  if (entries.length === 0) return one;
  const [open, close] = Array.isArray(v) ? ['[', ']'] : ['{', '}'];
  const at = indent + 2;
  const lines = entries.map(([k, x]) => {
    const head = entryHead(k);
    return `${' '.repeat(at)}${head}${emit(x, at, at + head.length, cache)},`;
  });
  return `${open}\n${lines.join('\n')}\n${' '.repeat(indent)}${close}`;
}

const code = (c: DesignCode): Raw => new Raw(c.code);

function defaultSource(d: DesignDefault): Raw {
  if ('value' in d) return new Raw(emit(d.value, 2, 40));
  if ('bigint' in d) return new Raw(`${d.bigint}n`);
  if ('date' in d) return new Raw(`new Date(${quote(d.date)})`);
  if ('expression' in d) {
    return new Raw(emit(
      new Obj([
        ['$$_expression', d.expression],
        ...(d.args !== undefined
          ? [['args', d.args] as [string, unknown]]
          : []),
      ]),
      2,
      40,
    ));
  }
  return code(d);
}

/** `Column.<factory>(…)` and its chain, in the canonical flag order. */
function columnSource(col: Omit<DesignColumn, 'name'>): string {
  const factory = catalogueFactory(col.use)!;
  const design = col as Json;
  const args: unknown[] = [];
  let typeArg = '';
  for (const p of factory.params) {
    const v = design[p.name];
    if (v === undefined) continue;
    if (p.position === null) {
      typeArg = `<${v as string}>`;
      continue;
    }
    const value = p.kind === 'code'
      ? code(v as DesignCode)
      : p.kind === 'values' && isJson(v)
      ? new Raw(`[${(v.bigint as string[]).map((t) => `${t}n`).join(', ')}]`)
      : v;
    args[p.position] = p.inOptions === true
      ? new Obj([
        ...((args[p.position] as Obj | undefined)?.entries ?? []),
        [p.name, value],
      ])
      : value;
  }
  const argText = Array.from(args, (a, i) => {
    if (a !== undefined) return emit(a, 2, 40);
    const fill = factory.params.find((p) => p.position === i && !p.inOptions);
    return emit(fill?.default, 2, 40);
  }).join(', ');
  let out = `Column.${factory.name}${typeArg}(${argText})`;
  for (const flag of CATALOGUE_FLAGS) {
    const v = design[flag.name];
    if (v === undefined || v === false) continue;
    const arg = flag.kind === 'boolean'
      ? ''
      : flag.kind === 'string'
      ? quote(v as string)
      : flag.kind === 'default'
      ? defaultSource(v as DesignDefault).text
      : (v as DesignCode).code;
    out += `.${flag.name}(${arg})`;
  }
  return out;
}

function importSource(imp: DesignImport): string {
  const bindings = [
    ...(imp.default !== undefined ? [imp.default] : []),
    ...(imp.namespace !== undefined ? [`* as ${imp.namespace}`] : []),
    ...(imp.names !== undefined ? [`{ ${imp.names.join(', ')} }`] : []),
  ].join(', ');
  return `import ${imp.typeOnly === true ? 'type ' : ''}${bindings} from ${
    quote(imp.from)
  };`;
}

/** The `Entity()` options, keys in one canonical order. */
function entityOptions(e: DesignEntity): Obj {
  const d = e as DesignEntity & Json;
  const entries: [string, unknown][] = [];
  const put = (key: string, value: unknown) => {
    if (value !== undefined) entries.push([key, value]);
  };
  put('type', d.type === 'TABLE' ? undefined : d.type);
  put('dbSchema', d.dbSchema);
  put('comment', d.comment);
  put('renamedFrom', d.renamedFrom);
  put('pk', d.pk);
  if (d.query !== undefined) {
    const q = d.query as Json;
    put(
      'query',
      Object.keys(q).length === 1 && 'code' in q ? code(q as DesignCode) : q,
    );
  }
  put('materialized', d.materialized);
  const fk = d.fk as Json[] | undefined;
  put(
    'fk',
    fk && new Obj(fk.map((f) => [f.alias as string, ordered(f, FK_KEYS)])),
  );
  for (const list of ['index', 'unique']) {
    const entries = d[list] as
      | { name: string; columns: string[] }[]
      | undefined;
    put(list, entries && new Obj(entries.map((i) => [i.name, i.columns])));
  }
  put('insert', d.insert);
  put('update', d.update);
  const temporal = d.temporal as Json | undefined;
  put(
    'temporal',
    temporal && ordered(temporal, ['key', ...TIME_KEYS, 'replaceScheduled']),
  );
  const audit = d.audit as Json | undefined;
  put(
    'audit',
    audit && ordered({
      ...audit,
      ...(audit.AuditPK !== undefined
        ? { AuditPK: new Raw(columnSource(audit.AuditPK as DesignColumn)) }
        : {}),
    }, ['name', 'AuditPK', ...TIME_KEYS]),
  );
  const hooks = d.hooks as Record<string, DesignCode> | undefined;
  put(
    'hooks',
    hooks &&
      new Obj(
        HOOK_KEYS.filter((k) => hooks[k] !== undefined).map((
          k,
        ) => [k, code(hooks[k]!)]),
      ),
  );
  put('defaultPageSize', d.defaultPageSize);
  put(
    'cache',
    isJson(d.cache) ? ordered(d.cache, ['minutes', 'sliding']) : d.cache,
  );
  return new Obj(entries);
}

function entitySource(e: DesignEntity): string {
  const lines = [
    `import { Column, Entity } from '@tundralibs/norm/definition';`,
    ...(e.imports ?? []).map(importSource),
    '',
    `export const ${e.key} = Entity(${quote(e.name)}, {`,
    ...e.columns.map((c) => `  ${propKey(c.name)}: ${columnSource(c)},`),
    `}, ${emit(entityOptions(e), 0, 5)});`,
  ];
  return `${lines.join('\n')}\n`;
}

function barrelSource(design: Design): string {
  const keys = design.entities.map((e) => e.key);
  const head = `export const ${design.name}Schema = Schema(${
    quote(design.name)
  }, `;
  const flat = keys.length === 0 ? '{}' : `{ ${keys.join(', ')} }`;
  const schema = head.length + flat.length + 2 <= LINE_WIDTH
    ? `${head}${flat});`
    : `${head}{\n${keys.map((k) => `  ${k},`).join('\n')}\n});`;
  return [
    `import { Schema } from '@tundralibs/norm/definition';`,
    ...keys.map((k) => `import { ${k} } from './${k}.ts';`),
    '',
    schema,
    '',
  ].join('\n');
}

/** How many code snippets, json shapes included, `e` holds. */
function snippetCount(e: DesignEntity): number {
  const d = e as DesignEntity & Json;
  const isCode = (v: unknown) =>
    isJson(v) && Object.keys(v).length === 1 && 'code' in v;
  const columns = [
    ...e.columns,
    ...((d.audit as Json | undefined)?.AuditPK !== undefined
      ? [(d.audit as Json).AuditPK as DesignColumn]
      : []),
  ];
  return columns.flatMap((c) => Object.values(c)).filter(isCode).length +
    columns.filter((c) => c.shape !== undefined).length +
    Object.values((d.hooks as Json | undefined) ?? {}).length +
    (isCode(d.query) ? 1 : 0);
}

/**
 * Render `design` (a result of `parseDesign`) as norm model files. Each
 * file carries the generator header with a hash of its body; see
 * `generatedState`.
 *
 * @returns `<key>.ts` per entity and `mod.ts`, plus notes worth telling
 *   the person generating.
 */
export function generateModels(design: Design): GeneratedModels {
  const files: Record<string, string> = {};
  const notes: string[] = [];
  let snippets = 0;
  for (const e of design.entities) {
    files[`${e.key}.ts`] = withGeneratedHeader(entitySource(e));
    snippets += snippetCount(e);
    const numeric = e.columns.map((c) => c.name).filter((n) =>
      INTEGER_LIKE.test(n)
    );
    if (numeric.length > 0) {
      notes.push(
        `${e.key}: column names ${
          numeric.map((n) => `'${n}'`).join(', ')
        } look like integers, so JavaScript orders them first, by value, ` +
          `in the entity's columns.`,
      );
    }
  }
  files['mod.ts'] = withGeneratedHeader(barrelSource(design));
  if (snippets > 0) {
    notes.push(
      `${snippets} code snippet${snippets === 1 ? ' was' : 's were'} pasted ` +
        `as written and not checked: type-check the generated files.`,
    );
  }
  return { files, notes };
}
