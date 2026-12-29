// The designer's design logic: pure functions over a design object (the
// JSON `norm generate` reads), with no DOM access. Every function returns
// a new design and leaves its input alone. Norm knowledge (factories,
// flags, refusals) comes from the catalogue the server sends.

/** The sidebar group of entities without a database schema. */
export const DEFAULT_GROUP = '';

/** The keys each entity kind may hold besides the common ones. */
const KIND_KEYS = {
  TABLE: [
    'dbSchema',
    'renamedFrom',
    'pk',
    'fk',
    'index',
    'unique',
    'insert',
    'update',
    'temporal',
    'audit',
    'hooks',
  ],
  VIEW: ['dbSchema', 'query', 'materialized', 'fk', 'hooks'],
  QUERY: ['query', 'hooks'],
};
const COMMON_KEYS = [
  'key',
  'name',
  'type',
  'comment',
  'columns',
  'defaultPageSize',
  'cache',
  'imports',
];
const READ_HOOKS = ['afterRead'];

export const emptyDesign = () => ({ format: 1, name: 'App', entities: [] });

const copy = (v) => structuredClone(v);

/** The kind of an entity: its `type`, `TABLE` when absent. */
export const kindOf = (entity) => entity.type ?? 'TABLE';

export const findEntity = (design, key) =>
  design.entities.find((e) => e.key === key);

/** Whether the page can draw `design`: the shape every renderer relies on. */
export function isRenderable(design) {
  const isObject = (v) =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  return isObject(design) && typeof design.name === 'string' &&
    Array.isArray(design.entities) &&
    design.entities.every((e) =>
      isObject(e) && typeof e.key === 'string' && e.key !== '' &&
      Array.isArray(e.columns) &&
      e.columns.every((c) => isObject(c) && typeof c.name === 'string')
    );
}

/** `base` followed by the first number that makes it unused in `taken`. */
export function freshName(base, taken) {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  for (let n = 1;; n++) {
    if (!used.has(`${base}${n}`.toLowerCase())) return `${base}${n}`;
  }
}

/** Apply `fn` to a copy of the entity `key`; the design is copied too. */
export function editEntity(design, key, fn) {
  const next = copy(design);
  const entity = findEntity(next, key);
  if (entity !== undefined) fn(entity, next);
  return next;
}

/** Set `obj[k]`, or delete it when `v` is undefined or an empty string. */
export function assign(obj, k, v) {
  if (v === undefined || v === '') delete obj[k];
  else obj[k] = v;
}

const catalogueFactory = (catalogue, name) =>
  catalogue.factories.find((f) => f.name === name);

/** A parameter's catalogue example as a design value: code params hold
 * `{ code }`. */
export const exampleOf = (param) =>
  param.kind === 'code' ? { code: param.example } : copy(param.example);

/** A new column holding `use`'s required parameters, prefilled. */
function newColumn(catalogue, name, use) {
  const col = { name, use };
  for (const p of catalogueFactory(catalogue, use)?.params ?? []) {
    if (p.required) col[p.name] = exampleOf(p);
  }
  return col;
}

/**
 * Add an entity of `type` with one column, in the database schema `schema`
 * (none: the default one). TABLE takes that column as its primary key; VIEW
 * and QUERY get an empty OQL SELECT to fill in.
 */
export function addEntity(design, type, catalogue, schema) {
  const next = copy(design);
  const base = { TABLE: 'Table', VIEW: 'View', QUERY: 'Query' }[type];
  const key = freshName(base, next.entities.map((e) => e.key));
  const firstFactory =
    catalogue.factories.find((f) =>
      f.valueKind === 'number' && f.params.length === 0
    )?.name ?? catalogue.factories[0].name;
  const entity = {
    key,
    name: key.toLowerCase(),
    ...(type === 'TABLE' ? {} : { type }),
    ...(schema ? { dbSchema: schema } : {}),
    columns: [newColumn(catalogue, 'id', firstFactory)],
  };
  if (type === 'TABLE') entity.pk = ['id'];
  else entity.query = { type: 'SELECT', table: '', projection: {} };
  next.entities.push(entity);
  return { design: next, key };
}

/** Remove an entity, the foreign keys that target it, and its layout. */
export function removeEntity(design, key) {
  const next = copy(design);
  next.entities = next.entities.filter((e) => e.key !== key);
  for (const e of next.entities) {
    if (!Array.isArray(e.fk)) continue;
    e.fk = e.fk.filter((fk) => fk.model !== key);
    if (e.fk.length === 0) delete e.fk;
  }
  if (next.layout !== undefined) {
    delete next.layout[key];
    if (Object.keys(next.layout).length === 0) delete next.layout;
  }
  return next;
}

/** `OrderItems` as a table is named: `order_items`. */
const snakeCase = (key) =>
  key.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();

/**
 * Rename an entity key, with the foreign keys that target it and its
 * layout. The name in the database follows only while both are still the
 * ones `addEntity` gave.
 */
export function renameEntity(design, from, to) {
  if (from === to) return design;
  const next = copy(design);
  const placeholder = /^(Table|View|Query)\d+$/.test(from);
  for (const e of next.entities) {
    if (e.key === from) {
      e.key = to;
      if (placeholder && e.name === from.toLowerCase()) e.name = snakeCase(to);
    }
    for (const fk of e.fk ?? []) if (fk.model === from) fk.model = to;
  }
  if (next.layout?.[from] !== undefined) {
    next.layout[to] = next.layout[from];
    delete next.layout[from];
  }
  return next;
}

/** Move an entity `delta` places in the list. */
export function moveEntity(design, key, delta) {
  const next = copy(design);
  move(next.entities, next.entities.findIndex((e) => e.key === key), delta);
  return next;
}

function move(list, i, delta) {
  const j = i + delta;
  if (i < 0 || j < 0 || j >= list.length) return;
  const [item] = list.splice(i, 1);
  list.splice(j, 0, item);
}

/**
 * Change an entity's kind: keys the new kind does not hold are dropped,
 * a TABLE gets a primary key, a VIEW or QUERY a query, and a VIEW's
 * foreign keys lose their referential actions.
 */
export function setEntityType(design, key, type) {
  return editEntity(design, key, (e) => {
    const allowed = new Set([...COMMON_KEYS, ...KIND_KEYS[type]]);
    for (const k of Object.keys(e)) if (!allowed.has(k)) delete e[k];
    assign(e, 'type', type === 'TABLE' ? undefined : type);
    if (type === 'TABLE') {
      e.pk = e.columns.length > 0 ? [e.columns[0].name] : [];
    } else e.query ??= { type: 'SELECT', table: '', projection: {} };
    if (type === 'VIEW') {
      for (const fk of e.fk ?? []) {
        delete fk.onDelete;
        delete fk.onUpdate;
      }
    }
    if (type !== 'TABLE' && e.hooks !== undefined) {
      for (const h of Object.keys(e.hooks)) {
        if (!READ_HOOKS.includes(h)) delete e.hooks[h];
      }
      if (Object.keys(e.hooks).length === 0) delete e.hooks;
    }
  });
}

/** The keys of `before` that `after` no longer holds (`type` aside: a
 * table drops it), and the foreign-key actions it dropped. */
export function droppedKeys(before, after) {
  const gone = Object.keys(before).filter((k) => k !== 'type' && !(k in after));
  const actions = (before.fk ?? []).some((fk, i) =>
    (fk.onDelete !== undefined || fk.onUpdate !== undefined) &&
    after.fk?.[i] !== undefined && after.fk[i].onDelete === undefined &&
    after.fk[i].onUpdate === undefined
  );
  return actions ? [...gone, 'foreign-key actions'] : gone;
}

/** Add a column to `key`, named `column<n>`. */
export function addColumn(design, key, catalogue) {
  let name = '';
  const next = editEntity(design, key, (e) => {
    name = freshName('column', e.columns.map((c) => c.name));
    const text = catalogue.factories.find((f) => f.valueKind === 'string');
    e.columns.push(newColumn(catalogue, name, text?.name ?? e.columns[0].use));
  });
  return { design: next, name };
}

/** Move column `name` of `key` `delta` places. */
export function moveColumn(design, key, name, delta) {
  return editEntity(design, key, (e) => {
    move(e.columns, e.columns.findIndex((c) => c.name === name), delta);
  });
}

/** Put column `name` of table `key` in its primary key (last), or out of it. */
export function setPrimaryKey(design, key, name, on) {
  return editEntity(design, key, (e) => {
    const pk = Array.isArray(e.pk) ? e.pk : [];
    e.pk = on ? appendName(pk, name) : pk.filter((n) => n !== name);
  });
}

/**
 * Wrap `task` so its runs never overlap. A call while a run is going waits
 * for it and is passed that run's result (`false` when it threw); a call
 * while another call is already waiting joins that one. A call with
 * nothing running is passed `undefined`.
 */
export function oneAtATime(task) {
  let tail = Promise.resolve(undefined);
  let pending = 0;
  let waiting;
  return () => {
    if (waiting !== undefined) return waiting;
    const waited = pending > 0;
    pending++;
    const run = tail.then((previous) => {
      if (waiting === run) waiting = undefined;
      return task(waited ? previous : undefined);
    });
    if (waited) waiting = run;
    const settle = (result) => {
      pending--;
      return result;
    };
    tail = run.then(settle, () => settle(false));
    return run;
  };
}

/** Enum values as a row shows them: `a, b`, `1, 2` or `1n, 2n`. */
export function valuesText(values) {
  if (Array.isArray(values)) return values.join(', ');
  if (values && Array.isArray(values.bigint)) {
    return values.bigint.map((v) => `${v}n`).join(', ');
  }
  return '';
}

/** Enum values from the row's text: all `<int>n` → bigint, all numbers →
 * numbers, else strings. */
export function parseValues(text) {
  const items = text.split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (items.length > 0 && items.every((s) => /^-?\d+n$/.test(s))) {
    return { bigint: items.map((s) => s.slice(0, -1)) };
  }
  if (items.length > 0 && items.every((s) => /^-?\d+(\.\d+)?$/.test(s))) {
    return items.map(Number);
  }
  return items;
}

/** `list` with `name` added at the end; unchanged when empty or listed. */
export const appendName = (list, name) =>
  name === '' || list.includes(name) ? list : [...list, name];

/** `list` with entry `i` moved `delta` places; unchanged past either end. */
export function moveName(list, i, delta) {
  const next = [...list];
  move(next, i, delta);
  return next;
}

/** The `choices` not in `list` yet, in order. */
export const remainingChoices = (choices, list) =>
  choices.filter((c) => !list.includes(c));

/**
 * The `<col>_hash` digest column an index may list for column `name`:
 * only when that column is both encrypted and hashed and no real column
 * already carries the name.
 */
export function hashSiblingOf(entity, name) {
  const sibling = `${name}_hash`;
  const column = entity.columns.find((c) => c.name === name);
  return column?.encrypt === true && column.hash === true &&
      !entity.columns.some((c) => c.name === sibling)
    ? sibling
    : undefined;
}

/** Names an index may list: every column, plus each digest sibling. */
export function keyColumnChoices(entity) {
  const out = [];
  for (const c of entity.columns) {
    out.push(c.name);
    const sibling = hashSiblingOf(entity, c.name);
    if (sibling !== undefined) out.push(sibling);
  }
  return out;
}

const replaceIn = (list, from, to) =>
  Array.isArray(list) ? list.map((n) => (n === from ? to : n)) : list;

/** `on` with its local column `from` renamed to `to`, order kept. */
const renameLocal = (on, from, to) =>
  Object.fromEntries(
    Object.entries(on).map(([l, r]) => [l === from ? to : l, r]),
  );

/**
 * Rename column `from` of entity `key` to `to`, and every reference to it:
 * the primary key, indexes and unique constraints (with its digest
 * sibling, see {@link hashSiblingOf}), the insert and update lists, the temporal key, mask sources,
 * this entity's foreign-key pairs, and the pairs of every foreign key
 * (in any entity) that targets it.
 */
export function renameColumn(design, key, from, to) {
  if (from === to) return design;
  const next = copy(design);
  const entity = findEntity(next, key);
  if (entity === undefined) return design;
  const sibling = hashSiblingOf(entity, from);
  for (const c of entity.columns) {
    if (c.name === from) c.name = to;
    if (c.source === from) c.source = to;
  }
  for (const k of ['pk', 'insert', 'update']) {
    if (entity[k] !== undefined) entity[k] = replaceIn(entity[k], from, to);
  }
  if (entity.temporal?.key !== undefined) {
    entity.temporal.key = replaceIn(entity.temporal.key, from, to);
  }
  for (const list of [entity.index, entity.unique]) {
    for (const idx of list ?? []) {
      idx.columns = replaceIn(idx.columns, from, to);
      if (sibling !== undefined) {
        idx.columns = replaceIn(idx.columns, sibling, `${to}_hash`);
      }
    }
  }
  for (const fk of entity.fk ?? []) fk.on = renameLocal(fk.on, from, to);
  for (const e of next.entities) {
    for (const fk of e.fk ?? []) {
      if (fk.model !== key) continue;
      for (const [l, r] of Object.entries(fk.on)) {
        if (r === from) fk.on[l] = to;
      }
    }
  }
  return next;
}

/**
 * Remove column `name` of entity `key` and the references a removal can
 * drop: key and index entries (an index also loses the column's digest
 * sibling; one left empty goes), insert and update entries, the temporal key entry, and the
 * foreign-key pairs on either side (a foreign key left without pairs
 * goes). A mask whose source it was is left for the check to flag.
 */
export function removeColumn(design, key, name) {
  const next = copy(design);
  const entity = findEntity(next, key);
  if (entity === undefined) return design;
  const sibling = hashSiblingOf(entity, name);
  const gone = (n) => n !== name;
  const goneFromIndex = (n) => n !== name && n !== sibling;
  entity.columns = entity.columns.filter((c) => c.name !== name);
  for (const k of ['pk', 'insert', 'update']) {
    if (Array.isArray(entity[k])) entity[k] = entity[k].filter(gone);
  }
  if (Array.isArray(entity.temporal?.key)) {
    entity.temporal.key = entity.temporal.key.filter(gone);
  }
  for (const k of ['index', 'unique']) {
    if (!Array.isArray(entity[k])) continue;
    for (const idx of entity[k]) {
      idx.columns = idx.columns.filter(goneFromIndex);
    }
    entity[k] = entity[k].filter((idx) => idx.columns.length > 0);
    if (entity[k].length === 0) delete entity[k];
  }
  for (const e of next.entities) {
    if (!Array.isArray(e.fk)) continue;
    for (const fk of e.fk) {
      if (e === entity) delete fk.on[name];
      if (fk.model === key) {
        for (const [l, r] of Object.entries(fk.on)) {
          if (r === name) delete fk.on[l];
        }
      }
    }
    e.fk = e.fk.filter((fk) => Object.keys(fk.on).length > 0);
    if (e.fk.length === 0) delete e.fk;
  }
  return next;
}

/** What else changes when column `name` of entity `key` is removed, in
 * words: the keys, relations and indexes that use it. */
export function usesOf(design, key, name) {
  const after = removeColumn(design, key, name);
  const uses = [];
  for (const e of design.entities) {
    const left = findEntity(after, e.key);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const lists = [['fk', 'relation', 'alias']];
    if (e.key === key) {
      if (!same(e.pk, left.pk)) uses.push('the primary key');
      lists.push(['index', 'index', 'name'], ['unique', 'unique key', 'name']);
    }
    for (const [list, noun, id] of lists) {
      for (const item of e[list] ?? []) {
        const now = left[list]?.find((x) => x[id] === item[id]);
        if (same(item, now)) continue;
        uses.push(
          `${noun} ${item[id]}${e.key === key ? '' : ` of ${e.key}`}`,
        );
      }
    }
    if (!same(e.temporal, left.temporal)) uses.push('the temporal key');
    if (!same([e.insert, e.update], [left.insert, left.update])) {
      uses.push('the columns set on insert or update');
    }
  }
  return uses;
}

/** The refusals of `factory` for `column`, with its forms applied. */
function refusalsOf(factory, column) {
  const refuses = { ...factory.refuses };
  for (const form of factory.forms ?? []) {
    if (column[form.param] !== undefined) Object.assign(refuses, form.refuses);
  }
  return refuses;
}

/**
 * Every flag with whether `column` (in an entity of `kind`) may set it,
 * and why not: refused by the factory, table-only, or needing another
 * flag first.
 */
export function flagStates(catalogue, column, kind) {
  const factory = catalogueFactory(catalogue, column.use);
  const refuses = factory === undefined ? {} : refusalsOf(factory, column);
  return catalogue.flags.map((flag) => {
    const refused = refuses[flag.name];
    const reason = refused !== undefined
      ? refused
      : flag.tableOnly === true && kind !== 'TABLE'
      ? `not on a ${kind} column`
      : flag.requires !== undefined && column[flag.requires] !== true
      ? `needs ${flag.requires}`
      : undefined;
    return { ...flag, allowed: reason === undefined, reason };
  });
}

/**
 * How the page names and explains the flags. `help(column)` is one plain
 * sentence; `mark` is the kit icon a column row shows while it is set.
 */
export const FLAGS = {
  nullable: { label: 'Nullable' },
  encrypt: {
    label: 'Encrypt',
    help: () =>
      'Stored encrypted, read back as normal. It cannot be filtered without a search column.',
    mark: 'lock',
  },
  hash: {
    label: 'Search column',
    help: (name) =>
      `Adds ${name}_hash, so the encrypted value can still be found by an exact match.`,
    mark: 'search',
  },
  insertOnly: {
    label: 'Insert only',
    help: () => 'Set once, on insert. Updates refuse it.',
    mark: 'edit',
  },
  hidden: {
    label: 'Hidden',
    help: () => 'Left out of reads unless a query names it.',
    mark: 'eyeOff',
  },
  unfilterable: {
    label: 'Unfilterable',
    help: () => 'Refused in filters and in ordering.',
    mark: 'filter',
  },
  default: { label: 'Default', mark: 'star' },
  defaultOnUpdate: { label: 'Update default', mark: 'refresh' },
  guard: { label: 'Guard', mark: 'shield' },
  beforeWrite: { label: 'Before write', mark: 'code' },
  afterRead: { label: 'After read', mark: 'code' },
  comment: { label: 'Comment', mark: 'quote' },
  renamedFrom: { label: 'Renamed from', mark: 'tag' },
};

/**
 * The marks of `column`'s row, `{ icon, label }`: its relations, then each
 * flag set that the row has no control for, in the catalogue's order.
 */
export const columnMarks = (catalogue, entity, column) => [
  ...(entity.fk ?? []).filter((fk) => column.name in (fk.on ?? {})).map(
    (fk) => ({ icon: 'link', label: `Relation to ${fk.model}` }),
  ),
  ...catalogue.flags
    .filter((f) => column[f.name] !== undefined && FLAGS[f.name]?.mark)
    .map((f) => ({ icon: FLAGS[f.name].mark, label: FLAGS[f.name].label })),
];

/** A column's type as one word: `varchar(255)`, `decimal(12,2)`, `enum(a, b)`. */
export function typeLabel(column) {
  const args = [column.length, column.size, column.precision, column.scale]
    .filter((v) => typeof v === 'number');
  const inside = args.length > 0
    ? args.join(',')
    : valuesText(column.values) || column.algorithm || column.source;
  return inside ? `${column.use}(${inside})` : column.use;
}

/** The type picker's groups: `{ label, names }`, every factory once. */
export function typeGroups(catalogue) {
  const groups = new Map();
  for (const f of catalogue.factories) {
    const label = f.params.some((p) => p.name === 'algorithm')
      ? 'Digest only, cannot be read back'
      : f.params.some((p) => p.kind === 'column')
      ? 'Computed, never stored'
      : f.presetDefault === true
      ? 'Generated ids'
      : TYPE_GROUPS[f.valueKind] ?? 'Other';
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(f.name);
  }
  return [...groups].map(([label, names]) => ({ label, names }));
}

const TYPE_GROUPS = {
  string: 'Text',
  number: 'Numbers',
  bigint: 'Numbers',
  date: 'Date and time',
  time: 'Date and time',
  binary: 'Binary',
};

/** Turn on `encrypt` and its search column (`hash`), together. */
export const encryptWithHash = (design, key, name) =>
  editColumn(design, key, name, (c) => {
    c.encrypt = true;
    c.hash = true;
  });

/** The first parameter `setColumnType` would fill with an example, as
 * `column` has none that carries over: `values` for an enum, say. */
export const paramToFill = (catalogue, column, use) =>
  catalogueFactory(catalogue, use)?.params
    .find((p) => p.required && column[p.name] === undefined)?.name;

/**
 * Give column `name` the factory `use`: parameters the new factory shares
 * are kept, its other required ones prefilled from the catalogue's
 * example, and flags it refuses dropped.
 */
export function setColumnType(design, key, name, use, catalogue) {
  const factory = catalogueFactory(catalogue, use);
  if (factory === undefined) return design;
  return editEntity(design, key, (e) => {
    const i = e.columns.findIndex((c) => c.name === name);
    if (i < 0) return;
    const old = e.columns[i];
    const col = { name, use };
    for (const p of factory.params) {
      if (old[p.name] !== undefined) col[p.name] = old[p.name];
      else if (p.required) col[p.name] = exampleOf(p);
    }
    const refuses = refusalsOf(factory, col);
    for (const flag of catalogue.flags) {
      if (old[flag.name] !== undefined && refuses[flag.name] === undefined) {
        col[flag.name] = old[flag.name];
      }
    }
    if (col.hash === true && col.encrypt !== true) delete col.hash;
    e.columns[i] = col;
  });
}

/** The literal forms the catalogue knows (`value`, `bigint`, `date`). */
const literalForms = (catalogue) =>
  new Set(
    Object.values(catalogue.literalDefaults).filter(Boolean).map((r) => r.form),
  );

/** The literal default form of `column`: its value kind's, or for an enum
 * the one its values take; undefined when it takes none. */
function literalFormOf(catalogue, column) {
  const factory = catalogueFactory(catalogue, column.use);
  if (factory === undefined) return undefined;
  if (factory.valueKind === 'enum') {
    return Array.isArray(column.values?.bigint) ? 'bigint' : 'value';
  }
  return catalogue.literalDefaults[factory.valueKind]?.form;
}

/** The default forms `column` may take: its literal form first, then the
 * non-literal ones (`expression`, `code`). */
export function defaultFormsFor(catalogue, column) {
  const literal = literalFormOf(catalogue, column);
  const others = catalogue.defaultForms.filter((f) =>
    !literalForms(catalogue).has(f)
  );
  return literal === undefined ? others : [literal, ...others];
}

const BLANK_VALUES = {
  string: '',
  time: '00:00:00',
  number: 0,
  boolean: false,
  json: {},
};

/** A starting default of `form` for `column`, one parseDesign accepts. */
export function blankDefault(catalogue, column, form) {
  if (form === 'code') return { code: '() => undefined' };
  if (form === 'expression') return { expression: 'NOW' };
  if (form === 'date') return { date: '1970-01-01T00:00:00Z' };
  const kind = catalogueFactory(catalogue, column.use)?.valueKind;
  if (kind === 'enum') {
    const values = Array.isArray(column.values)
      ? column.values
      : column.values?.bigint ?? [];
    return { [form]: values[0] ?? '' };
  }
  if (form === 'bigint') return { bigint: '0' };
  return { value: copy(BLANK_VALUES[kind] ?? '') };
}

/** Text typed for a `value` default, as the value `column` takes. Text
 * that does not convert is kept, for the check to report. */
export function literalFromText(catalogue, column, text) {
  const kind = catalogueFactory(catalogue, column.use)?.valueKind;
  const numeric = kind === 'number' ||
    (kind === 'enum' && column.values?.every?.((v) => typeof v === 'number'));
  if (numeric && text.trim() !== '' && Number.isFinite(Number(text))) {
    return Number(text);
  }
  if (kind === 'boolean' && (text === 'true' || text === 'false')) {
    return text === 'true';
  }
  if (kind === 'json') {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

/** Apply `fn` to a copy of column `name` of entity `key`. */
export function editColumn(design, key, name, fn) {
  return editEntity(design, key, (e) => {
    const col = e.columns.find((c) => c.name === name);
    if (col !== undefined) fn(col, e);
  });
}

/** The database schemas the design uses, sorted. */
export function schemasOf(design) {
  return [
    ...new Set(
      design.entities.map((e) => e.dbSchema).filter((s) =>
        typeof s === 'string' && s !== ''
      ),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

/** Whether a table name says no more than the key: the same letters and
 * digits, whatever the case and the separators. */
export const sameName = (key, name) => {
  const plain = (v) => String(v).toLowerCase().replace(/[^a-z0-9]/g, '');
  return plain(key) === plain(name);
};

/**
 * The entities `text` finds, by key: in the key or the table name (value
 * undefined), else by column (value: the names of the columns that hold
 * it). Case is ignored; an empty text finds every entity.
 */
export function filterEntities(design, text) {
  const wanted = text.trim().toLowerCase();
  const holds = (v) => String(v).toLowerCase().includes(wanted);
  const found = new Map();
  for (const e of design.entities) {
    if (holds(e.key) || holds(e.name)) found.set(e.key, undefined);
    else {
      const names = e.columns.map((c) => c.name).filter(holds);
      if (names.length > 0) found.set(e.key, names);
    }
  }
  return found;
}

/** Entities grouped by database schema: named schemas sorted, then the
 * default group. Entity order within a group is the design's. */
export function groupBySchema(design) {
  const groups = new Map();
  for (const s of schemasOf(design)) groups.set(s, []);
  groups.set(DEFAULT_GROUP, []);
  for (const e of design.entities) {
    groups.get(typeof e.dbSchema === 'string' ? e.dbSchema : DEFAULT_GROUP)
      ?.push(e);
  }
  return [...groups].filter(([, list]) => list.length > 0).map((
    [schema, entities],
  ) => ({ schema, entities }));
}

/**
 * The rows of the sidebar's tree, top to bottom: each schema, its entities,
 * and the columns of the entities in `opened` (keys). The schemas in
 * `closed` show nothing under them. With a filter `text` only what it finds
 * is left, every schema is open, and an entity found by its columns shows
 * those (`open: undefined`, as it cannot be folded).
 */
export function treeRows(design, { text = '', opened, closed }) {
  const found = filterEntities(design, text);
  return groupBySchema(design).flatMap(({ schema, entities }) => {
    const shown = entities.filter((e) => found.has(e.key));
    if (shown.length === 0) return [];
    const open = text.trim() !== '' || !closed.has(schema);
    const head = { kind: 'schema', schema, count: shown.length, open };
    return !open ? [head] : [
      head,
      ...shown.flatMap((entity) => {
        const names = found.get(entity.key);
        const unfolded = names === undefined
          ? opened.has(entity.key)
          : undefined;
        const columns = names !== undefined
          ? entity.columns.filter((c) => names.includes(c.name))
          : unfolded
          ? entity.columns
          : [];
        return [
          { kind: 'entity', entity, open: unfolded },
          ...columns.map((column) => ({ kind: 'column', entity, column })),
        ];
      }),
    ];
  });
}

/** The keys column `name` is part of: `pk`, `fk`, both or none. */
export const keysOf = (entity, name) => [
  ...(Array.isArray(entity.pk) && entity.pk.includes(name) ? ['pk'] : []),
  ...((entity.fk ?? []).some((fk) => name in (fk.on ?? {})) ? ['fk'] : []),
];

/** The column of `entity` to pair with `remote`, the key of `target`: one
 * in no relation yet that is named after it (`customerId`, `customer_id`,
 * `billingCustomerId`), else the first outside the primary key. */
function columnFor(entity, target, remote) {
  const plain = (v) => v.toLowerCase().replace(/[^a-z0-9]/g, '');
  const many = plain(target.key);
  const ends = [
    many,
    many.replace(/ies$/, 'y'),
    many.replace(/es$/, ''),
    many.replace(/s$/, ''),
  ].map((n) => n + plain(remote));
  const free = entity.columns.filter((c) =>
    !keysOf(entity, c.name).includes('fk')
  );
  const named = (test) => free.find((c) => ends.some((n) => test(c.name, n)));
  return named((name, n) => plain(name) === n) ??
    named((name, n) => plain(name).endsWith(n)) ??
    free.find((c) => !keysOf(entity, c.name).includes('pk')) ??
    entity.columns[0];
}

/**
 * Add a foreign key from `key` to `target`, named after the target (with a
 * number when that alias is taken). It pairs `pair` (`[local, remote]`), or
 * the target's primary key with the column that looks made for it.
 */
export function addForeignKey(design, key, target, pair) {
  return editEntity(design, key, (e) => {
    const taken = (e.fk ?? []).map((fk) => fk.alias);
    const alias = taken.includes(target) ? freshName(target, taken) : target;
    const targetEntity = findEntity(design, target);
    const key = targetEntity?.pk?.[0] ?? targetEntity?.columns[0]?.name ?? '';
    const [local, remote] = pair ??
      [columnFor(e, targetEntity, key)?.name ?? '', key];
    (e.fk ??= []).push({ alias, model: target, on: { [local]: remote } });
  });
}

/** Add an index or unique constraint (`list`) on the first column outside
 * the primary key, which has an index already. */
export function addIndex(design, key, list) {
  return editEntity(design, key, (e) => {
    const taken = (e[list] ?? []).map((i) => i.name);
    const name = freshName(
      `${e.name}_${list === 'index' ? 'idx' : 'uq'}`,
      taken,
    );
    const first = e.columns.find((c) => !keysOf(e, c.name).includes('pk')) ??
      e.columns[0];
    (e[list] ??= []).push({ name, columns: [first?.name ?? ''] });
  });
}

/**
 * Split an issue path into the entity it names (when it names one) and
 * the rest: `entities.Users.columns.email.length` gives
 * `{ entity: 'Users', rest: ['columns', 'email', 'length'] }`.
 */
export function parseIssuePath(path) {
  const parts = path === '' ? [] : path.split('.');
  return parts[0] === 'entities' && parts.length > 1
    ? { entity: parts[1], rest: parts.slice(2) }
    : { entity: undefined, rest: parts };
}

/**
 * What an issue says, in the words of the page where norm's name parts of
 * its own API.
 *
 * @param {any} design
 * @param {{ path: string, message: string, code?: string }} issue
 */
export function issueText(design, { path, code, message }) {
  const { entity: key, rest } = parseIssuePath(path);
  const entity = key === undefined ? undefined : findEntity(design, key);
  const fk = entity?.fk?.find((f) => f.alias === rest[1]);
  if (code === 'REVERSE_COLLISION' && fk !== undefined) {
    return `${fk.model} has a column or relation named ${
      fk.reverseAs ?? key
    } already. Give relation ${fk.alias} another “Name on ${fk.model}”.`;
  }
  if (rest.join() === 'pk' && entity?.pk?.length === 0) {
    return 'A table needs a primary key: pick at least one column.';
  }
  return message.replace(/^use\(\): /, '');
}

/** The inspector tab an issue belongs to, from the rest of its path. */
export function tabOfIssue([part]) {
  if (part === 'columns') return 'columns';
  return ['pk', 'fk', 'index', 'unique'].includes(part) ? 'keys' : 'settings';
}

/** The inspector's sections, in page order. */
export const SECTIONS = ['head', 'columns', 'keys', 'general', 'options'];

const NOTHING = Object.freeze({
  sidebar: false,
  diagram: false,
  sections: Object.freeze([]),
  row: undefined,
  detail: false,
  structural: false,
});

const VALUE_CHANGES = {
  // The diagram's position, or the arrangement.
  layout: { diagram: true },
  'design-name': {},
  // The sidebar lists keys and names by schema, and columns with their type
  // and keys; the head shows the key and foreign keys choose among keys.
  'entity-key': { sidebar: true, diagram: true, sections: ['head', 'keys'] },
  'entity-name': { sidebar: true, diagram: true },
  'entity-schema': { sidebar: true, diagram: true },
  'entity-field': {},
  // Keys and options choose among column names; the diagram prints
  // names, types and their sizes.
  'column-name': {
    sidebar: true,
    diagram: true,
    sections: ['keys', 'options'],
  },
  'column-value': { diagram: true, sections: ['keys', 'options'] },
  'column-key': { sidebar: true, diagram: true, sections: ['keys'] },
  // Decides which defaults and flags the open column may have.
  'column-param': { sidebar: true, diagram: true, detail: true },
  'column-detail': {},
  'key-name': { diagram: true },
  'key-value': { sidebar: true, diagram: true },
};

const STRUCTURAL_CHANGES = {
  'column-type': {
    sidebar: true,
    diagram: true,
    sections: ['keys', 'options'],
  },
  'column-detail-form': { detail: true },
  'column-flags': {
    diagram: true,
    sections: ['keys', 'options'],
    detail: true,
  },
  columns: {
    sidebar: true,
    diagram: true,
    sections: ['columns', 'keys', 'options'],
  },
  keys: { sidebar: true, diagram: true, sections: ['keys'] },
  options: { sections: ['options'] },
  'entity-type': { sidebar: true, diagram: true, sections: SECTIONS },
  entity: { sidebar: true, diagram: true, sections: SECTIONS },
};

/**
 * The parts of the page that show what `change` changed. A change of
 * value (`structural: false`) never rebuilds the section it was made in,
 * so the control being edited and its neighbours stay; the editor patches
 * what that section shows itself. A structural change (an explicit add,
 * remove, move, a type that reshapes a row, another entity) rebuilds the
 * sections listed, `row` (a column row by index) or the `detail` of the
 * open column row. `change.what` names the change; `change.i` the row.
 */
export function regionsFor(change) {
  const value = VALUE_CHANGES[change.what];
  const shape = value ?? STRUCTURAL_CHANGES[change.what];
  if (shape === undefined) throw new Error(`unknown change: ${change.what}`);
  return {
    ...NOTHING,
    ...shape,
    sections: [...(shape.sections ?? [])],
    row: change.what === 'column-type' ? change.i : undefined,
    structural: value === undefined,
  };
}

/** Both sets of regions: what is waiting to be shown, and a new change. */
export function mergeRegions(a, b) {
  return {
    sidebar: a.sidebar || b.sidebar,
    diagram: a.diagram || b.diagram,
    sections: SECTIONS.filter((s) =>
      a.sections.includes(s) || b.sections.includes(s)
    ),
    rows: [
      ...new Set([
        ...a.rows,
        ...(b.rows ?? []),
        ...(b.row === undefined ? [] : [b.row]),
      ]),
    ],
    detail: a.detail || b.detail,
    structural: a.structural || b.structural,
  };
}

/** Nothing waiting to be shown. */
export const noRegions = () => ({
  sidebar: false,
  diagram: false,
  sections: [],
  rows: [],
  detail: false,
  structural: false,
});

/**
 * `path` with the prefix `from` (a whole path step) swapped for `to`:
 * how a control's issue path follows a rename.
 */
export function renamePath(path, from, to) {
  if (path === from) return to;
  return path.startsWith(`${from}.`) ? to + path.slice(from.length) : path;
}
