// The entity editor: every field of the design format for one entity,
// built from the catalogue, in sections (see SECTIONS in model.js). Each
// control reports through `ctx.commit(design, change)`; `change.what`
// says which regions show it (regionsFor in model.js). A change of value
// leaves its section standing: the editor patches what that section shows
// (labels, flags, choices) here, and the app rebuilds only other regions.
// Controls read the design when they act, never what it was when built.
import {
  badge,
  button,
  card,
  el,
  field,
  input,
  keepFocus,
  relabel,
  segmented,
  select,
  setOptions,
  suggestInput,
  switchControl,
  textarea,
} from './kit.js';
import {
  addColumn,
  addForeignKey,
  addIndex,
  appendName,
  assign,
  blankDefault,
  defaultFormsFor,
  droppedKeys,
  editColumn,
  editEntity,
  exampleOf,
  findEntity,
  flagStates,
  keyColumnChoices,
  kindOf,
  literalFromText,
  moveColumn,
  moveName,
  parseValues,
  remainingChoices,
  removeColumn,
  removeEntity,
  renameColumn,
  renameEntity,
  schemasOf,
  SECTIONS,
  setColumnType,
  setEntityType,
  valuesText,
} from './model.js';

/** Flags edited in the column details instead of the row. */
const DETAIL_KINDS = new Set(['code', 'default', 'string']);
const HOOKS = {
  TABLE: ['beforeInsert', 'beforeUpdate', 'afterRead', 'beforeDelete'],
  VIEW: ['afterRead'],
  QUERY: ['afterRead'],
};
const TIME_COLUMNS = [
  'EffectiveFromColumn',
  'EffectiveToColumn',
  'asOfColumn',
  'sentinel',
];

const NONE = { value: '', label: '(none)' };

const factoryOf = (ctx, name) =>
  ctx.catalogue.factories.find((f) => f.name === name);

const intOrUndefined = (text) => {
  const t = text.trim();
  return t === '' || !Number.isFinite(Number(t)) ? undefined : Number(t);
};

/** A value as a field shows it. */
const shown = (v) => (v === undefined || v === null ? '' : String(v));

/** The entity being edited, as the design holds it now. */
const live = (ctx) => findEntity(ctx.design, ctx.entityKey);
const liveColumn = (ctx, i) => live(ctx)?.columns[i];

/** Edit the entity being edited. */
const editLive = (ctx, fn) => editEntity(ctx.design, ctx.entityKey, fn);

/** A code snippet field: `{ code }`, removed when emptied. */
function codeField(id, label, read, path, onValue) {
  return field(
    label,
    id,
    textarea({
      id,
      code: true,
      rows: 3,
      value: read()?.code ?? '',
      read: () => read()?.code ?? '',
      path,
      placeholder: 'A TypeScript expression',
      onCommit: (v) => onValue(v.trim() === '' ? undefined : { code: v }),
    }),
  );
}

/**
 * An ordered list of column names: chips that move and go, and a Select
 * that adds one of the remaining `choices`. Every change is structural:
 * `onChange(next, focus)` names the control to focus after.
 */
function orderedColumns(opts) {
  const { id, list, choices, onChange } = opts;
  const rest = remainingChoices(choices, list);
  // Where focus goes after each change: the moved chip, the chip that
  // took the removed one's place, or the add control.
  const after = (next, i) =>
    next.length === 0
      ? `${id}-add`
      : `${id}-${Math.min(i, next.length - 1)}-remove`;
  const chips = list.map((name, i) =>
    el(
      'span',
      { class: 'nd-chip' },
      el('span', { text: name }),
      button(`Move ${name} earlier in ${opts.label}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'chevronLeft',
        id: `${id}-${i}-left`,
        disabled: i === 0,
        onClick: () =>
          onChange(moveName(list, i, -1), {
            id: i - 1 === 0 ? `${id}-0-remove` : `${id}-${i - 1}-left`,
          }),
      }),
      button(`Remove ${name} from ${opts.label}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'x',
        id: `${id}-${i}-remove`,
        onClick: () => {
          const next = list.filter((_, j) => j !== i);
          onChange(next, { id: after(next, i) });
        },
      }),
    )
  );
  return el(
    'div',
    { class: 'nd-chips' },
    chips.length === 0
      ? el('span', { class: 'nd-muted', text: 'none' })
      : chips,
    rest.length > 0
      ? select({
        id: `${id}-add`,
        size: 'sm',
        fit: true,
        placeholder: 'Add column…',
        ariaLabel: `Add a column to ${opts.label}`,
        path: opts.path,
        options: rest.map((c) => ({ value: c, label: c })),
        onChange: (v) => {
          const next = appendName(list, v);
          onChange(next, {
            id: rest.length > 1
              ? `${id}-add`
              : `${id}-${next.length - 1}-remove`,
          });
        },
      })
      : null,
  );
}

// ------------------------------------------------------------- column rows

/** Per row: the labels that carry the column's name, to follow a rename. */
const ROW_NAMES = new WeakMap();

/** The options of a column-valued parameter: the row's sibling columns. */
const siblingOptions = (entity, name) =>
  entity.columns.filter((c) => c.name !== name).map((c) => ({
    value: c.name,
    label: c.name,
  }));

/** The boolean flags a row shows for `col`, with their states. */
function rowFlags(ctx, col) {
  return flagStates(ctx.catalogue, col, kindOf(live(ctx)))
    .filter((f) => f.kind === 'boolean')
    .filter((f) =>
      f.allowed || f.requires !== undefined || col[f.name] !== undefined
    );
}

const countBadge = (ctx, col) => {
  const n =
    ctx.catalogue.flags.filter((f) =>
      DETAIL_KINDS.has(f.kind) && col[f.name] !== undefined
    ).length;
  return n > 0 ? [badge(`${n} set`, 'accent')] : [];
};

/** A column value changed: commit it and patch row `i` to show it. */
function commitColumn(ctx, i, fn) {
  ctx.commit(
    editColumn(ctx.design, ctx.entityKey, liveColumn(ctx, i).name, fn),
    { what: 'column-value', i },
  );
  patchRow(ctx, i);
}

/** The parameters a row edits inline: everything but code and type text. */
function paramControls(ctx, entity, col, i, base, named) {
  const factory = factoryOf(ctx, col.use);
  const out = [];
  for (const p of factory?.params ?? []) {
    const id = `ed-col-${i}-p-${p.name}`;
    const path = `${base}.${p.name}`;
    const set = (v) => commitColumn(ctx, i, (c) => assign(c, p.name, v));
    const read = () => liveColumn(ctx, i)?.[p.name];
    if (p.kind === 'integer') {
      const node = input({
        id,
        type: 'number',
        size: 'sm',
        value: shown(col[p.name]),
        read: () => shown(read()),
        placeholder: p.default !== undefined ? String(p.default) : p.name,
        ariaLabel: `${col.name} ${p.name}`,
        path,
        onCommit: (v) => set(intOrUndefined(v)),
      });
      node.classList.add('nd-row__param');
      named(node, 'aria-label', (n) => `${n} ${p.name}`);
      out.push(node);
    } else if (p.kind === 'choice') {
      const node = select({
        id,
        size: 'sm',
        fit: true,
        value: col[p.name] ?? '',
        ariaLabel: `${col.name} ${p.name}`,
        path,
        options: [
          { value: '', label: `${p.name}: ${p.default ?? 'default'}` },
          ...(p.choices ?? []).map((c) => ({ value: c, label: c })),
        ],
        onChange: (v) => set(v === '' ? undefined : v),
      });
      named(node, 'select', (n) => `${n} ${p.name}`);
      out.push(node);
    } else if (p.kind === 'boolean') {
      out.push(switchControl({
        id,
        label: p.name,
        checked: col[p.name] === true,
        path,
        onChange: (v) => set(v ? true : undefined),
      }));
    } else if (p.kind === 'values') {
      const node = input({
        id,
        size: 'sm',
        value: valuesText(col[p.name]),
        read: () => valuesText(read()),
        placeholder: 'a, b, c',
        ariaLabel: `${col.name} values, separated by commas`,
        path,
        onCommit: (v) => set(parseValues(v)),
      });
      node.classList.add('nd-row__wide');
      named(node, 'aria-label', (n) => `${n} values, separated by commas`);
      out.push(node);
    } else if (p.kind === 'column') {
      const node = select({
        id,
        size: 'sm',
        fit: true,
        value: col[p.name] ?? '',
        placeholder: `${p.name}…`,
        ariaLabel: `${col.name} ${p.name} column`,
        path,
        options: siblingOptions(entity, col.name),
        onChange: (v) => set(v),
      });
      node.setAttribute('data-column-param', p.name);
      named(node, 'select', (n) => `${n} ${p.name} column`);
      out.push(node);
    }
  }
  return out;
}

function flagSwitch(ctx, i, base, col, f) {
  return switchControl({
    id: `ed-col-${i}-f-${f.name}`,
    label: f.name,
    checked: col[f.name] === true,
    disabled: !f.allowed && col[f.name] === undefined,
    reason: f.reason,
    path: `${base}.${f.name}`,
    onChange: (on) =>
      commitColumn(ctx, i, (c) => {
        assign(c, f.name, on ? true : undefined);
        if (f.name === 'encrypt' && !on) delete c.hash;
      }),
  });
}

const flagsBox = (ctx, i, base, col) =>
  el(
    'div',
    { class: 'nd-row__flags' },
    rowFlags(ctx, col).map((f) => flagSwitch(ctx, i, base, col, f)),
  );

/**
 * Show row `i`'s column as the design holds it now, in place: the flags'
 * states, and the details count. Only when the set of flags shown changes
 * (a parameter that refuses some) are the flags rebuilt, focus kept.
 */
function patchRow(ctx, i) {
  const row = document.getElementById(`ed-col-${i}`);
  const col = liveColumn(ctx, i);
  if (row === null || col === undefined) return;
  const box = row.querySelector('.nd-row__flags');
  const flags = rowFlags(ctx, col);
  const want = flags.map((f) => `ed-col-${i}-f-${f.name}`);
  const have = [...box.querySelectorAll('.switch__input')].map((n) => n.id);
  if (want.join() === have.join()) {
    for (const f of flags) {
      const node = document.getElementById(`ed-col-${i}-f-${f.name}`);
      node.checked = col[f.name] === true;
      node.disabled = !f.allowed && col[f.name] === undefined;
      const label = node.closest('.switch');
      if (f.reason === undefined) label.removeAttribute('title');
      else label.title = f.reason;
    }
  } else {
    const base = row.querySelector(`#ed-col-${i}-name`).getAttribute(
      'data-path',
    );
    keepFocus(box, () => box.replaceWith(flagsBox(ctx, i, base, col)));
  }
  row.querySelector(`#ed-col-${i}-count`)?.replaceChildren(
    ...countBadge(ctx, col),
  );
}

/** Row `i`'s column was renamed: its labels follow, and so do the
 * choices of the other rows' column-valued parameters. */
function renameRow(ctx, i, name) {
  const row = document.getElementById(`ed-col-${i}`);
  for (const [node, attr, fmt] of ROW_NAMES.get(row) ?? []) {
    if (attr === 'label') relabel(node, fmt(name));
    else node.setAttribute(attr, fmt(name));
  }
  const entity = live(ctx);
  for (const sel of document.querySelectorAll('[data-column-param]')) {
    const j = Number(sel.closest('.nd-row').id.slice('ed-col-'.length));
    const col = entity.columns[j];
    const p = sel.getAttribute('data-column-param');
    if (col !== undefined) {
      setOptions(sel, siblingOptions(entity, col.name), col[p] ?? '');
    }
  }
}

const removeQuestion = (name) =>
  `Remove column ${name} and the keys, indexes and foreign-key pairs that use it?`;

function columnRow(ctx, entity, i) {
  const col = entity.columns[i];
  const count = entity.columns.length;
  const base = `entities.${entity.key}.columns.${col.name}`;
  const names = [];
  const named = (node, attr, fmt) => {
    if (attr === 'select') {
      for (
        const n of node.querySelectorAll('.select__native, [role="combobox"]')
      ) {
        names.push([n, 'aria-label', fmt]);
      }
    } else names.push([node, attr, fmt]);
    return node;
  };
  const nameInput = input({
    id: `ed-col-${i}-name`,
    size: 'sm',
    value: col.name,
    read: () => liveColumn(ctx, i)?.name ?? '',
    ariaLabel: `Column ${i + 1} name`,
    path: base,
    onCommit: (v) => {
      const to = v.trim();
      const from = liveColumn(ctx, i).name;
      if (to === '' || to === from) return;
      if (live(ctx).columns.some((c) => c.name === to)) {
        ctx.fail(`${ctx.entityKey} already has a column named ${to}`);
        return false;
      }
      const at = `entities.${ctx.entityKey}.columns.`;
      ctx.commit(renameColumn(ctx.design, ctx.entityKey, from, to), {
        what: 'column-name',
        i,
        rename: [at + from, at + to],
      });
      renameRow(ctx, i, to);
    },
  });
  nameInput.classList.add('nd-row__name');
  const type = named(
    select({
      id: `ed-col-${i}-use`,
      size: 'sm',
      fit: true,
      value: col.use,
      ariaLabel: `${col.name} type`,
      path: `${base}.use`,
      options: ctx.catalogue.factories.map((f) => ({
        value: f.name,
        label: f.name,
      })),
      onChange: (v) =>
        ctx.commit(
          setColumnType(
            ctx.design,
            ctx.entityKey,
            liveColumn(ctx, i).name,
            v,
            ctx.catalogue,
          ),
          { what: 'column-type', i, focus: { id: `ed-col-${i}-use` } },
        ),
    }),
    'select',
    (n) => `${n} type`,
  );
  const move = (delta, focus) => () =>
    ctx.commit(
      moveColumn(ctx.design, ctx.entityKey, liveColumn(ctx, i).name, delta),
      { what: 'columns', focus: { id: focus } },
    );
  const remove = button(`Remove ${col.name}`, {
    variant: 'ghost',
    size: 'sm',
    iconOnly: true,
    icon: 'trash',
    id: `ed-col-${i}-remove`,
    attrs: {
      'data-confirm': removeQuestion(col.name),
      'data-confirm-label': 'Remove',
      'data-confirm-tone': 'danger',
    },
    onClick: () =>
      ctx.commit(
        removeColumn(ctx.design, ctx.entityKey, liveColumn(ctx, i).name),
        {
          what: 'columns',
          focus: {
            id: count > 1
              ? `ed-col-${Math.min(i, count - 2)}-remove`
              : 'ed-add-column',
          },
        },
      ),
  });
  named(remove, 'label', (n) => `Remove ${n}`);
  named(remove, 'data-confirm', removeQuestion);
  const row = el(
    'div',
    { class: 'nd-row', id: `ed-col-${i}` },
    nameInput,
    type,
    ...paramControls(ctx, entity, col, i, base, named),
    flagsBox(ctx, i, base, col),
    el(
      'div',
      { class: 'nd-row__end' },
      el('span', { id: `ed-col-${i}-count` }, countBadge(ctx, col)),
      named(
        button(`Details of ${col.name}`, {
          variant: 'ghost',
          size: 'sm',
          iconOnly: true,
          icon: 'edit',
          id: `ed-col-${i}-details`,
          attrs: { 'data-sheet-open': '#nd-column-sheet' },
          onClick: () => ctx.openColumn(liveColumn(ctx, i).name),
        }),
        'label',
        (n) => `Details of ${n}`,
      ),
      named(
        button(`Move ${col.name} up`, {
          variant: 'ghost',
          size: 'sm',
          iconOnly: true,
          icon: 'arrowUp',
          id: `ed-col-${i}-up`,
          disabled: i === 0,
          onClick: move(-1, `ed-col-${i - 1}-${i - 1 === 0 ? 'down' : 'up'}`),
        }),
        'label',
        (n) => `Move ${n} up`,
      ),
      named(
        button(`Move ${col.name} down`, {
          variant: 'ghost',
          size: 'sm',
          iconOnly: true,
          icon: 'arrowDown',
          id: `ed-col-${i}-down`,
          disabled: i === count - 1,
          onClick: move(
            1,
            `ed-col-${i + 1}-${i + 1 === count - 1 ? 'up' : 'down'}`,
          ),
        }),
        'label',
        (n) => `Move ${n} down`,
      ),
      remove,
    ),
  );
  ROW_NAMES.set(row, names);
  return row;
}

// ---------------------------------------------------------------- sections

function headSection(ctx, entity) {
  return el(
    'div',
    { class: 'nd-editor-head' },
    el('h2', { text: entity.key }),
    badge(kindOf(entity), 'accent'),
    el(
      'span',
      { class: 'nd-row__end' },
      button(`Delete ${entity.key}`, {
        variant: 'danger',
        size: 'sm',
        icon: 'trash',
        id: 'ed-delete',
        attrs: {
          'data-confirm':
            `Delete ${entity.key}, the foreign keys that target it and its diagram position?`,
          'data-confirm-label': 'Delete',
          'data-confirm-tone': 'danger',
        },
        onClick: () =>
          ctx.commit(removeEntity(ctx.design, ctx.entityKey), {
            what: 'entity',
            select: null,
            focus: { id: 'nd-add-table' },
          }),
      }),
    ),
  );
}

function generalCard(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const read = (k) => () => shown(live(ctx)?.[k]);
  const set = (k, what) => (v) =>
    ctx.commit(editLive(ctx, (e) => assign(e, k, v.trim())), { what });
  const keyInput = input({
    id: 'ed-key',
    value: entity.key,
    read: () => ctx.entityKey ?? '',
    path: `${base}.key`,
    onCommit: (v) => {
      const to = v.trim();
      const from = ctx.entityKey;
      if (to === '' || to === from) return;
      if (
        ctx.design.entities.some((e) =>
          e.key !== from && e.key.toLowerCase() === to.toLowerCase()
        )
      ) {
        ctx.fail(`an entity with the key ${to} already exists`);
        return false;
      }
      ctx.commit(renameEntity(ctx.design, from, to), {
        what: 'entity-key',
        select: to,
        rename: [`entities.${from}`, `entities.${to}`],
      });
    },
  });
  keyInput.maxLength = ctx.catalogue.maxKeyLength;
  const fields = [
    field('Key (name in code)', 'ed-key', keyInput),
    field(
      'Name (in the database)',
      'ed-name',
      input({
        id: 'ed-name',
        value: entity.name,
        read: read('name'),
        path: `${base}.name`,
        onCommit: set('name', 'entity-name'),
      }),
    ),
    field(
      'Type',
      'ed-type',
      select({
        id: 'ed-type',
        value: kind,
        path: `${base}.type`,
        options: ctx.catalogue.entityTypes.map((t) => ({ value: t, label: t })),
        onChange: (v) => {
          const before = live(ctx);
          const next = setEntityType(ctx.design, ctx.entityKey, v);
          const gone = droppedKeys(before, findEntity(next, ctx.entityKey));
          ctx.commit(next, { what: 'entity-type', focus: { id: 'ed-type' } });
          if (gone.length > 0) {
            ctx.note(
              `${ctx.entityKey} is a ${v} now; removed: ${gone.join(', ')}`,
            );
          }
        },
      }),
    ),
  ];
  if (kind !== 'QUERY') {
    fields.push(field(
      'Database schema',
      'ed-dbschema',
      suggestInput({
        id: 'ed-dbschema',
        value: entity.dbSchema ?? '',
        read: read('dbSchema'),
        placeholder: 'default',
        ariaLabel: 'Schemas in use',
        path: `${base}.dbSchema`,
        suggestions: schemasOf(ctx.design),
        onCommit: (v) =>
          ctx.commit(editLive(ctx, (e) => assign(e, 'dbSchema', v)), {
            what: 'entity-schema',
          }),
      }),
    ));
  }
  if (kind === 'TABLE') {
    fields.push(field(
      'Renamed from',
      'ed-renamed',
      input({
        id: 'ed-renamed',
        value: entity.renamedFrom ?? '',
        read: read('renamedFrom'),
        placeholder: 'the previous table name',
        path: `${base}.renamedFrom`,
        onCommit: set('renamedFrom', 'entity-field'),
      }),
    ));
  }
  return card(
    'General',
    el(
      'div',
      { class: 'stack' },
      el('div', { class: 'nd-grid' }, fields),
      field(
        'Comment',
        'ed-comment',
        textarea({
          id: 'ed-comment',
          rows: 2,
          value: entity.comment ?? '',
          read: read('comment'),
          path: `${base}.comment`,
          onCommit: set('comment', 'entity-field'),
        }),
      ),
    ),
  );
}

function columnsCard(ctx, entity) {
  return card(
    `Columns (${entity.columns.length})`,
    el(
      'div',
      { class: 'nd-rows' },
      entity.columns.map((_, i) => columnRow(ctx, entity, i)),
    ),
    button('Add column', {
      size: 'sm',
      variant: 'outline',
      icon: 'plus',
      id: 'ed-add-column',
      onClick: () => {
        const n = live(ctx).columns.length;
        const { design } = addColumn(ctx.design, ctx.entityKey, ctx.catalogue);
        ctx.commit(design, {
          what: 'columns',
          focus: { id: `ed-col-${n}-name`, select: true },
        });
      },
    }),
  );
}

function foreignKeyBlock(ctx, entity, fk, i) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}.fk.${fk.alias}`;
  const id = `ed-fk-${i}`;
  const target = findEntity(ctx.design, fk.model);
  const liveFk = () => live(ctx)?.fk?.[i];
  const edit = (fn, change) =>
    ctx.commit(editLive(ctx, (e) => fn(e.fk[i], e)), change);
  const VALUE = { what: 'key-value' };
  const pairs = () => Object.entries(liveFk()?.on ?? {});
  const setPairs = (next, change) =>
    edit((f) => (f.on = Object.fromEntries(next)), change);
  const columnOptions = (list) => list.map((n) => ({ value: n, label: n }));
  const actionSelect = (k) =>
    field(
      k,
      `${id}-${k}`,
      select({
        id: `${id}-${k}`,
        size: 'sm',
        value: fk[k] ?? '',
        path: `${base}.${k}`,
        options: [
          NONE,
          ...ctx.catalogue.fkActions.map((a) => ({ value: a, label: a })),
        ],
        onChange: (v) => edit((f) => assign(f, k, v), VALUE),
      }),
    );
  const pairCount = Object.keys(fk.on ?? {}).length;
  return el(
    'div',
    { class: 'nd-block stack stack--sm' },
    el(
      'div',
      { class: 'nd-grid' },
      field(
        'Alias',
        `${id}-alias`,
        input({
          id: `${id}-alias`,
          size: 'sm',
          value: fk.alias,
          read: () => liveFk()?.alias ?? '',
          path: base,
          onCommit: (v) => {
            const to = v.trim();
            const from = liveFk().alias;
            if (to === '' || to === from) return;
            if ((live(ctx).fk ?? []).some((f) => f.alias === to)) {
              ctx.fail(
                `${ctx.entityKey} already has a foreign key named ${to}`,
              );
              return false;
            }
            const at = `entities.${ctx.entityKey}.fk.`;
            edit((f) => (f.alias = to), {
              what: 'key-name',
              rename: [at + from, at + to],
            });
            relabel(
              document.getElementById(`${id}-remove`),
              `Remove foreign key ${to}`,
            );
          },
        }),
      ),
      field(
        'Target entity',
        `${id}-model`,
        select({
          id: `${id}-model`,
          size: 'sm',
          value: fk.model,
          path: `${base}.model`,
          options: ctx.design.entities.map((e) => ({
            value: e.key,
            label: e.key,
          })),
          onChange: (v) =>
            edit((f) => (f.model = v), {
              what: 'keys',
              focus: { id: `${id}-model` },
            }),
        }),
      ),
      ...(kind === 'TABLE'
        ? [actionSelect('onDelete'), actionSelect('onUpdate')]
        : []),
      field(
        'Reverse name',
        `${id}-reverseAs`,
        input({
          id: `${id}-reverseAs`,
          size: 'sm',
          value: fk.reverseAs ?? '',
          read: () => shown(liveFk()?.reverseAs),
          path: `${base}.reverseAs`,
          onCommit: (v) => edit((f) => assign(f, 'reverseAs', v.trim()), VALUE),
        }),
      ),
      field(
        'Reverse cardinality',
        `${id}-card`,
        select({
          id: `${id}-card`,
          size: 'sm',
          value: fk.reverseCardinality ?? '',
          path: `${base}.reverseCardinality`,
          options: [
            NONE,
            ...ctx.catalogue.reverseCardinalities.map((c) => ({
              value: c,
              label: c,
            })),
          ],
          onChange: (v) =>
            edit((f) => assign(f, 'reverseCardinality', v), VALUE),
        }),
      ),
    ),
    el('div', { class: 'nd-subhead', text: 'Columns (local → target)' }),
    el(
      'div',
      { class: 'nd-rows' },
      Object.entries(fk.on ?? {}).map(([local, remote], p) =>
        el(
          'div',
          { class: 'cluster' },
          select({
            id: `${id}-pair-${p}-local`,
            size: 'sm',
            fit: true,
            value: local,
            ariaLabel: `Local column of pair ${p + 1}`,
            path: `${base}.on`,
            options: columnOptions(entity.columns.map((c) => c.name)),
            onChange: (v) =>
              setPairs(
                pairs().map((pair, q) => (q === p ? [v, pair[1]] : pair)),
                VALUE,
              ),
          }),
          el('span', { text: '→', attrs: { 'aria-hidden': 'true' } }),
          select({
            id: `${id}-pair-${p}-remote`,
            size: 'sm',
            fit: true,
            value: remote,
            ariaLabel: `Target column of pair ${p + 1}`,
            options: columnOptions(
              target ? target.columns.map((c) => c.name) : [remote],
            ),
            onChange: (v) =>
              setPairs(
                pairs().map((pair, q) => (q === p ? [pair[0], v] : pair)),
                VALUE,
              ),
          }),
          button(`Remove pair ${p + 1}`, {
            variant: 'ghost',
            size: 'sm',
            iconOnly: true,
            icon: 'x',
            id: `${id}-pair-${p}-remove`,
            onClick: () =>
              setPairs(pairs().filter((_, q) => q !== p), {
                what: 'keys',
                focus: {
                  id: pairCount > 1
                    ? `${id}-pair-${Math.min(p, pairCount - 2)}-remove`
                    : `${id}-pair-add`,
                },
              }),
          }),
        )
      ),
    ),
    el(
      'div',
      { class: 'cluster' },
      button('Add pair', {
        size: 'sm',
        variant: 'outline',
        icon: 'plus',
        id: `${id}-pair-add`,
        onClick: () => {
          const now = pairs();
          const taken = new Set(now.map(([l]) => l));
          const local = live(ctx).columns.find((c) => !taken.has(c.name))
            ?.name;
          if (local === undefined) {
            return ctx.fail('every column is already paired');
          }
          setPairs([...now, [
            local,
            target?.pk?.[0] ?? target?.columns[0]?.name ?? '',
          ]], {
            what: 'keys',
            focus: { id: `${id}-pair-${now.length}-local` },
          });
        },
      }),
      ...['project', 'reverseProject', 'nullSafe'].map((k) =>
        switchControl({
          id: `${id}-${k}`,
          label: k,
          checked: fk[k] === true,
          path: `${base}.${k}`,
          onChange: (on) =>
            edit((f) => assign(f, k, on ? true : undefined), VALUE),
        })
      ),
      el(
        'span',
        { class: 'nd-row__end' },
        button(`Remove foreign key ${fk.alias}`, {
          variant: 'ghost',
          size: 'sm',
          icon: 'trash',
          id: `${id}-remove`,
          onClick: () =>
            ctx.commit(
              editLive(ctx, (e) => {
                e.fk.splice(i, 1);
                if (e.fk.length === 0) delete e.fk;
              }),
              { what: 'keys', focus: { id: 'ed-fk-add' } },
            ),
        }),
      ),
    ),
  );
}

function indexBlocks(ctx, entity, list) {
  const noun = list === 'index' ? 'index' : 'unique constraint';
  const edit = (fn, change) => ctx.commit(editLive(ctx, fn), change);
  const choices = keyColumnChoices(entity);
  const count = entity[list]?.length ?? 0;
  return [
    el('div', {
      class: 'nd-subhead',
      text: list === 'index' ? 'Indexes' : 'Unique constraints',
    }),
    ...(entity[list] ?? []).map((idx, i) => {
      const id = `ed-${list}-${i}`;
      const label = `${noun} ${i + 1}`;
      const base = `entities.${entity.key}.${list}.${idx.name}`;
      return el(
        'div',
        { class: 'nd-block cluster' },
        input({
          id: `${id}-name`,
          size: 'sm',
          value: idx.name,
          read: () => live(ctx)?.[list]?.[i]?.name ?? '',
          ariaLabel: `${label} name`,
          path: base,
          onCommit: (v) => {
            const to = v.trim();
            const from = live(ctx)[list][i].name;
            if (to === '' || to === from) return;
            const at = `entities.${ctx.entityKey}.${list}.`;
            edit((e) => (e[list][i].name = to), {
              what: 'key-name',
              rename: [at + from, at + to],
            });
          },
        }),
        orderedColumns({
          id: `${id}-cols`,
          label,
          list: idx.columns,
          choices,
          path: `${base}.columns`,
          onChange: (next, focus) =>
            edit((e) => (e[list][i].columns = next), { what: 'keys', focus }),
        }),
        el(
          'span',
          { class: 'nd-row__end' },
          button(`Remove ${label}`, {
            variant: 'ghost',
            size: 'sm',
            iconOnly: true,
            icon: 'trash',
            id: `${id}-remove`,
            onClick: () =>
              edit((e) => {
                e[list].splice(i, 1);
                if (e[list].length === 0) delete e[list];
              }, {
                what: 'keys',
                focus: {
                  id: count > 1
                    ? `ed-${list}-${Math.min(i, count - 2)}-remove`
                    : `ed-${list}-add`,
                },
              }),
          }),
        ),
      );
    }),
    button(list === 'index' ? 'Add index' : 'Add unique constraint', {
      size: 'sm',
      variant: 'outline',
      icon: 'plus',
      id: `ed-${list}-add`,
      onClick: () =>
        ctx.commit(addIndex(ctx.design, ctx.entityKey, list), {
          what: 'keys',
          focus: { id: `ed-${list}-${count}-name`, select: true },
        }),
    }),
  ];
}

function keysCard(ctx, entity) {
  const kind = kindOf(entity);
  if (kind === 'QUERY') return null;
  const base = `entities.${entity.key}`;
  const parts = [];
  if (kind === 'TABLE') {
    parts.push(
      el('div', { class: 'nd-subhead', text: 'Primary key' }),
      orderedColumns({
        id: 'ed-pk',
        label: 'the primary key',
        list: Array.isArray(entity.pk) ? entity.pk : [],
        choices: entity.columns.map((c) => c.name),
        path: `${base}.pk`,
        onChange: (next, focus) =>
          ctx.commit(editLive(ctx, (e) => (e.pk = next)), {
            what: 'keys',
            focus,
          }),
      }),
    );
  }
  const fks = entity.fk ?? [];
  parts.push(
    el('div', { class: 'nd-subhead', text: 'Foreign keys' }),
    ...fks.map((fk, i) => foreignKeyBlock(ctx, entity, fk, i)),
    select({
      id: 'ed-fk-add',
      size: 'sm',
      fit: true,
      placeholder: 'Add a foreign key to…',
      ariaLabel: 'Add a foreign key to an entity',
      path: `${base}.fk`,
      options: ctx.design.entities.map((e) => ({ value: e.key, label: e.key })),
      onChange: (v) =>
        v !== '' &&
        ctx.commit(addForeignKey(ctx.design, ctx.entityKey, v), {
          what: 'keys',
          focus: { id: `ed-fk-${fks.length}-alias`, select: true },
        }),
    }),
  );
  if (kind === 'TABLE') {
    parts.push(
      ...indexBlocks(ctx, entity, 'index'),
      ...indexBlocks(ctx, entity, 'unique'),
    );
  }
  return card(
    'Keys and relations',
    el('div', { class: 'stack stack--sm' }, parts),
  );
}

/** A switch that adds `k` (as `initial()`) or removes it. */
function optionalBlock(ctx, entity, k, label, initial, body) {
  const on = entity[k] !== undefined;
  return el(
    'div',
    { class: 'nd-block stack stack--sm' },
    switchControl({
      id: `ed-opt-${k}`,
      label,
      checked: on,
      path: `entities.${entity.key}.${k}`,
      onChange: (v) =>
        ctx.commit(
          editLive(ctx, (e) => assign(e, k, v ? initial() : undefined)),
          { what: 'options', focus: { id: `ed-opt-${k}` } },
        ),
    }),
    on ? body() : null,
  );
}

const FIELD = { what: 'entity-field' };

function timeColumnFields(ctx, entity, k) {
  return el(
    'div',
    { class: 'nd-grid' },
    TIME_COLUMNS.map((t) =>
      field(
        t,
        `ed-${k}-${t}`,
        input({
          id: `ed-${k}-${t}`,
          size: 'sm',
          value: entity[k][t] ?? '',
          read: () => shown(live(ctx)?.[k]?.[t]),
          path: `entities.${entity.key}.${k}.${t}`,
          onCommit: (v) =>
            ctx.commit(editLive(ctx, (e) => assign(e[k], t, v.trim())), FIELD),
        }),
      )
    ),
  );
}

/** The AuditPK: a column without a name. */
function auditPkFields(ctx, entity) {
  const pk = entity.audit.AuditPK;
  const base = `entities.${entity.key}.audit.AuditPK`;
  const edit = (fn, change = FIELD) =>
    ctx.commit(editLive(ctx, (e) => fn(e.audit.AuditPK, e)), change);
  const factory = factoryOf(ctx, pk.use);
  const params = (factory?.params ?? []).filter((p) =>
    ['integer', 'choice', 'boolean'].includes(p.kind)
  );
  return el(
    'div',
    { class: 'cluster' },
    select({
      id: 'ed-auditpk-use',
      size: 'sm',
      fit: true,
      value: pk.use,
      ariaLabel: 'AuditPK type',
      path: `${base}.use`,
      options: ctx.catalogue.factories.map((f) => ({
        value: f.name,
        label: f.name,
      })),
      onChange: (v) =>
        edit((c) => {
          const f = factoryOf(ctx, v);
          for (const k of Object.keys(c)) delete c[k];
          c.use = v;
          for (const p of f.params) {
            if (p.required) c[p.name] = exampleOf(p);
          }
        }, { what: 'options', focus: { id: 'ed-auditpk-use' } }),
    }),
    params.map((p) =>
      p.kind === 'boolean'
        ? switchControl({
          id: `ed-auditpk-${p.name}`,
          label: p.name,
          checked: pk[p.name] === true,
          path: `${base}.${p.name}`,
          onChange: (on) =>
            edit((c) => assign(c, p.name, on ? true : undefined)),
        })
        : p.kind === 'choice'
        ? select({
          id: `ed-auditpk-${p.name}`,
          size: 'sm',
          fit: true,
          value: pk[p.name] ?? '',
          ariaLabel: `AuditPK ${p.name}`,
          path: `${base}.${p.name}`,
          options: [
            { value: '', label: `${p.name}: default` },
            ...p.choices.map((c) => ({ value: c, label: c })),
          ],
          onChange: (v) => edit((c) => assign(c, p.name, v)),
        })
        : input({
          id: `ed-auditpk-${p.name}`,
          type: 'number',
          size: 'sm',
          value: shown(pk[p.name]),
          read: () => shown(live(ctx)?.audit?.AuditPK?.[p.name]),
          placeholder: p.name,
          ariaLabel: `AuditPK ${p.name}`,
          path: `${base}.${p.name}`,
          onCommit: (v) => edit((c) => assign(c, p.name, intOrUndefined(v))),
        })
    ),
  );
}

const isCodeQuery = (query) =>
  typeof query === 'object' && query !== null &&
  Object.keys(query).length === 1 && 'code' in query;

const queryText = (query) =>
  isCodeQuery(query) ? query.code : JSON.stringify(query ?? {}, null, 2);

const minutesOf = (cache) => typeof cache === 'number' ? cache : cache?.minutes;

function optionsCard(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const edit = (fn, change = FIELD) => ctx.commit(editLive(ctx, fn), change);
  const names = entity.columns.map((c) => c.name);
  const parts = [];

  if (kind !== 'TABLE') {
    parts.push(
      el('div', { class: 'nd-subhead', text: 'Query' }),
      segmented({
        id: 'ed-query-form',
        ariaLabel: 'Query form',
        value: isCodeQuery(entity.query) ? 'code' : 'json',
        options: [{ value: 'json', label: 'OQL as JSON' }, {
          value: 'code',
          label: 'Code',
        }],
        onChange: (v) =>
          edit((e) => {
            e.query = v === 'code'
              ? { code: JSON.stringify(e.query ?? {}, null, 2) }
              : { type: 'SELECT', table: '', projection: {} };
          }, {
            what: 'options',
            focus: { id: `ed-query-form-${v === 'code' ? 1 : 0}` },
          }),
      }),
      textarea({
        id: 'ed-query',
        code: true,
        rows: 8,
        value: queryText(entity.query),
        read: () => queryText(live(ctx)?.query),
        path: `${base}.query`,
        ariaLabel: 'Query',
        onCommit: (v) => {
          if (isCodeQuery(live(ctx).query)) {
            return edit((e) => (e.query = { code: v }));
          }
          try {
            const parsed = JSON.parse(v);
            edit((e) => (e.query = parsed));
          } catch (err) {
            ctx.fail(`the query is not valid JSON: ${err.message}`);
            return false;
          }
        },
      }),
    );
    if (kind === 'VIEW') {
      parts.push(switchControl({
        id: 'ed-materialized',
        label: 'materialized',
        checked: entity.materialized === true,
        path: `${base}.materialized`,
        onChange: (on) =>
          edit((e) => assign(e, 'materialized', on ? true : undefined)),
      }));
    }
  }

  const cache = entity.cache;
  parts.push(
    el('div', { class: 'nd-subhead', text: 'Reading' }),
    el(
      'div',
      { class: 'nd-grid' },
      field(
        'Default page size',
        'ed-pagesize',
        input({
          id: 'ed-pagesize',
          type: 'number',
          size: 'sm',
          value: shown(entity.defaultPageSize),
          read: () => shown(live(ctx)?.defaultPageSize),
          path: `${base}.defaultPageSize`,
          onCommit: (v) =>
            edit((e) => assign(e, 'defaultPageSize', intOrUndefined(v))),
        }),
      ),
      field(
        'Cache minutes',
        'ed-cache',
        input({
          id: 'ed-cache',
          type: 'number',
          size: 'sm',
          value: shown(minutesOf(cache)),
          read: () => shown(minutesOf(live(ctx)?.cache)),
          placeholder: 'no cache',
          path: `${base}.cache`,
          onCommit: (v) => {
            edit((e) => {
              const m = intOrUndefined(v);
              const sliding = typeof e.cache === 'object' &&
                e.cache.sliding === true;
              assign(
                e,
                'cache',
                m === undefined
                  ? undefined
                  : sliding
                  ? { minutes: m, sliding }
                  : m,
              );
            });
            // The sliding switch beside it follows, in place.
            const now = live(ctx).cache;
            const sliding = document.getElementById('ed-cache-sliding');
            sliding.disabled = minutesOf(now) === undefined;
            sliding.checked = typeof now === 'object' && now.sliding === true;
          },
        }),
      ),
    ),
    switchControl({
      id: 'ed-cache-sliding',
      label: 'sliding cache',
      checked: typeof cache === 'object' && cache.sliding === true,
      disabled: minutesOf(cache) === undefined,
      path: `${base}.cache.sliding`,
      onChange: (on) => {
        const minutes = minutesOf(live(ctx).cache);
        if (minutes === undefined) return;
        edit((e) => (e.cache = on ? { minutes, sliding: true } : minutes));
      },
    }),
  );

  if (kind === 'TABLE') {
    parts.push(el('div', { class: 'nd-subhead', text: 'Writing' }));
    for (const k of ['insert', 'update']) {
      parts.push(
        optionalBlock(
          ctx,
          entity,
          k,
          `Only these columns on ${k}`,
          () => [...names],
          () =>
            orderedColumns({
              id: `ed-${k}`,
              label: `the ${k} list`,
              list: entity[k],
              choices: names,
              path: `${base}.${k}`,
              onChange: (next, focus) =>
                edit((e) => (e[k] = next), { what: 'options', focus }),
            }),
        ),
      );
    }
    parts.push(
      optionalBlock(
        ctx,
        entity,
        'temporal',
        'Temporal (insert-only versions)',
        () => ({ key: [names[0]] }),
        () =>
          el(
            'div',
            { class: 'stack stack--sm' },
            el('div', { class: 'nd-muted', text: 'Key' }),
            orderedColumns({
              id: 'ed-temporal-key',
              label: 'the temporal key',
              list: entity.temporal.key ?? [],
              choices: names,
              path: `${base}.temporal.key`,
              onChange: (next, focus) =>
                edit((e) => (e.temporal.key = next), {
                  what: 'options',
                  focus,
                }),
            }),
            timeColumnFields(ctx, entity, 'temporal'),
            switchControl({
              id: 'ed-temporal-replace',
              label: 'replaceScheduled',
              checked: entity.temporal.replaceScheduled === true,
              path: `${base}.temporal.replaceScheduled`,
              onChange: (on) =>
                edit((e) =>
                  assign(e.temporal, 'replaceScheduled', on ? true : undefined)
                ),
            }),
          ),
      ),
      optionalBlock(
        ctx,
        entity,
        'audit',
        'Audit (read-only replica)',
        () => ({ name: `${ctx.entityKey}Audit` }),
        () =>
          el(
            'div',
            { class: 'stack stack--sm' },
            field(
              'Audit entity name',
              'ed-audit-name',
              input({
                id: 'ed-audit-name',
                size: 'sm',
                value: entity.audit.name ?? '',
                read: () => shown(live(ctx)?.audit?.name),
                path: `${base}.audit.name`,
                onCommit: (v) => edit((e) => (e.audit.name = v.trim())),
              }),
            ),
            timeColumnFields(ctx, entity, 'audit'),
            switchControl({
              id: 'ed-audit-pk',
              label: 'Own AuditPK column',
              checked: entity.audit.AuditPK !== undefined,
              path: `${base}.audit.AuditPK`,
              onChange: (on) =>
                edit(
                  (e) =>
                    assign(
                      e.audit,
                      'AuditPK',
                      on ? { use: ctx.catalogue.factories[0].name } : undefined,
                    ),
                  { what: 'options', focus: { id: 'ed-audit-pk' } },
                ),
            }),
            entity.audit.AuditPK !== undefined
              ? auditPkFields(ctx, entity)
              : null,
          ),
      ),
    );
  }

  const imports = entity.imports ?? [];
  parts.push(
    el('div', { class: 'nd-subhead', text: 'Hooks' }),
    el(
      'div',
      { class: 'nd-grid' },
      HOOKS[kind].map((h) =>
        codeField(
          `ed-hook-${h}`,
          h,
          () => live(ctx)?.hooks?.[h],
          `${base}.hooks.${h}`,
          (v) =>
            edit((e) => {
              e.hooks ??= {};
              assign(e.hooks, h, v);
              if (Object.keys(e.hooks).length === 0) delete e.hooks;
            }),
        )
      ),
    ),
    el('div', { class: 'nd-subhead', text: 'Imports for code snippets' }),
    ...imports.map((imp, i) => importRow(ctx, entity, imp, i, imports.length)),
    button('Add import', {
      size: 'sm',
      variant: 'outline',
      icon: 'plus',
      id: 'ed-import-add',
      onClick: () =>
        edit((e) => (e.imports ??= []).push({ from: '', names: [] }), {
          what: 'options',
          focus: { id: `ed-import-${imports.length}-from` },
        }),
    }),
  );
  return card('Options', el('div', { class: 'stack stack--sm' }, parts));
}

function importRow(ctx, entity, imp, i, count) {
  const id = `ed-import-${i}`;
  const base = `entities.${entity.key}.imports`;
  const edit = (fn) =>
    ctx.commit(editLive(ctx, (e) => fn(e.imports[i], e)), FIELD);
  const text = (k, label, show, onValue) =>
    field(
      label,
      `${id}-${k}`,
      input({
        id: `${id}-${k}`,
        size: 'sm',
        value: show(imp),
        read: () => show(live(ctx)?.imports?.[i] ?? {}),
        path: base,
        onCommit: (v) => edit((m) => onValue(m, v.trim())),
      }),
    );
  return el(
    'div',
    { class: 'nd-block' },
    el(
      'div',
      { class: 'nd-grid' },
      text('from', 'From', (m) => shown(m.from), (m, v) => (m.from = v)),
      text(
        'names',
        'Names (comma-separated)',
        (m) => (m.names ?? []).join(', '),
        (m, v) =>
          assign(
            m,
            'names',
            v === ''
              ? undefined
              : v.split(',').map((s) => s.trim()).filter(Boolean),
          ),
      ),
      text(
        'default',
        'Default',
        (m) => shown(m.default),
        (m, v) => assign(m, 'default', v),
      ),
      text(
        'namespace',
        'Namespace',
        (m) => shown(m.namespace),
        (m, v) => assign(m, 'namespace', v),
      ),
    ),
    el(
      'div',
      { class: 'cluster' },
      switchControl({
        id: `${id}-typeOnly`,
        label: 'type only',
        checked: imp.typeOnly === true,
        onChange: (on) =>
          edit((m) => assign(m, 'typeOnly', on ? true : undefined)),
      }),
      button('Remove import', {
        variant: 'ghost',
        size: 'sm',
        icon: 'trash',
        id: `${id}-remove`,
        onClick: () =>
          ctx.commit(
            editLive(ctx, (e) => {
              e.imports.splice(i, 1);
              if (e.imports.length === 0) delete e.imports;
            }),
            {
              what: 'options',
              focus: {
                id: count > 1
                  ? `ed-import-${Math.min(i, count - 2)}-remove`
                  : 'ed-import-add',
              },
            },
          ),
      }),
    ),
  );
}

const BUILDERS = {
  head: headSection,
  general: generalCard,
  columns: columnsCard,
  keys: keysCard,
  options: optionsCard,
};

/** Section `name` of the editor for `entity`, or null when it has none. */
function buildSection(ctx, entity, name) {
  const node = BUILDERS[name](ctx, entity);
  node?.setAttribute('data-section', name);
  return node;
}

/**
 * Render the editor for `ctx.entityKey`. `ctx`: `design`, `catalogue`,
 * `entityKey` (read when a control acts), `commit(design, change)`,
 * `fail(message)`, `note(message)`, `openColumn(name)`.
 */
export function renderEditor(container, ctx) {
  const entity = live(ctx);
  if (entity === undefined) {
    container.replaceChildren(
      el('p', {
        class: 'nd-muted',
        text: 'Choose an entity in the sidebar or the diagram to edit it.',
      }),
    );
    return;
  }
  container.replaceChildren(
    ...SECTIONS.map((s) => buildSection(ctx, entity, s)).filter(Boolean),
  );
}

/** Rebuild section `name` in place; the control with focus in it keeps it. */
export function rebuildSection(container, ctx, name) {
  const entity = live(ctx);
  const old = container.querySelector(`[data-section="${name}"]`);
  if (entity === undefined || old === null) return;
  const fresh = buildSection(ctx, entity, name);
  keepFocus(
    old,
    () => (fresh === null ? old.remove() : old.replaceWith(fresh)),
  );
}

/** Rebuild column row `i` in place (its new type reshaped it). */
export function rebuildRow(ctx, i) {
  const old = document.getElementById(`ed-col-${i}`);
  const entity = live(ctx);
  if (old === null || entity?.columns[i] === undefined) return;
  keepFocus(old, () => old.replaceWith(columnRow(ctx, entity, i)));
}

// ---------------------------------------------------------- column details

/** A column default: a form picker and the field for that form. */
function defaultEditor(ctx, col, slot, edit, liveCol) {
  const base = `entities.${ctx.entityKey}.columns.${col.name}.${slot}`;
  const d = col[slot];
  const form = d === undefined
    ? ''
    : ctx.catalogue.defaultForms.find((f) => f in d) ?? '';
  const forms = defaultFormsFor(ctx.catalogue, col);
  if (form !== '' && !forms.includes(form)) forms.unshift(form);
  const id = `cd-${slot}`;
  const kind = factoryOf(ctx, col.use)?.valueKind;
  const values = Array.isArray(col.values) ? col.values : col.values?.bigint;
  const now = () => liveCol()?.[slot] ?? {};
  let control = null;
  if ((form === 'value' || form === 'bigint') && Array.isArray(values)) {
    control = select({
      id: `${id}-${form}`,
      value: String(d[form]),
      ariaLabel: `${slot} value`,
      path: `${base}.${form}`,
      options: values.map((v) => ({ value: String(v), label: String(v) })),
      onChange: (v) =>
        edit((c) => (c[slot] = {
          [form]: values.find((x) => String(x) === v) ?? v,
        })),
    });
  } else if (form === 'value' && kind === 'boolean') {
    control = segmented({
      id: `${id}-value`,
      ariaLabel: `${slot} value`,
      value: String(d.value),
      options: [{ value: 'true', label: 'true' }, {
        value: 'false',
        label: 'false',
      }],
      onChange: (v) => edit((c) => (c[slot] = { value: v === 'true' })),
    });
  } else if (form === 'value') {
    const label = ctx.catalogue.literalDefaults[kind]?.label;
    const valueText = (x) =>
      x === undefined ? '' : typeof x === 'string' ? x : JSON.stringify(x);
    control = input({
      id: `${id}-value`,
      value: valueText(d.value),
      read: () => valueText(now().value),
      ariaLabel: `${slot} value${label ? `, ${label}` : ''}`,
      placeholder: label,
      path: `${base}.value`,
      onCommit: (v) =>
        edit((c) => (c[slot] = {
          value: literalFromText(ctx.catalogue, col, v),
        })),
    });
  } else if (form === 'expression') {
    const argsText = (a) => (a === undefined ? '' : JSON.stringify(a));
    control = el(
      'div',
      { class: 'stack stack--sm' },
      input({
        id: `${id}-expression`,
        value: d.expression,
        read: () => shown(now().expression),
        ariaLabel: `${slot} expression`,
        path: `${base}.expression`,
        onCommit: (v) => edit((c) => (c[slot].expression = v.trim())),
      }),
      input({
        id: `${id}-args`,
        value: argsText(d.args),
        read: () => argsText(now().args),
        placeholder: 'args as JSON (optional)',
        ariaLabel: `${slot} expression args as JSON`,
        path: `${base}.args`,
        onCommit: (v) => {
          if (v.trim() === '') return edit((c) => delete c[slot].args);
          try {
            const args = JSON.parse(v);
            edit((c) => (c[slot].args = args));
          } catch (err) {
            ctx.fail(`args are not valid JSON: ${err.message}`);
            return false;
          }
        },
      }),
    );
  } else if (form === 'code') {
    control = textarea({
      id: `${id}-code`,
      code: true,
      value: d.code,
      read: () => shown(now().code),
      ariaLabel: `${slot} generator code`,
      path: `${base}.code`,
      onCommit: (v) => edit((c) => (c[slot] = { code: v })),
    });
  } else if (form !== '') {
    control = input({
      id: `${id}-${form}`,
      value: d[form],
      read: () => shown(now()[form]),
      ariaLabel: `${slot} ${form}`,
      path: `${base}.${form}`,
      onCommit: (v) => edit((c) => (c[slot] = { [form]: v.trim() })),
    });
  }
  const choices = ['', ...forms];
  return el(
    'div',
    { class: 'stack stack--sm' },
    el('div', {
      class: 'nd-subhead',
      text: slot === 'default' ? 'Default' : 'Update default',
    }),
    segmented({
      id: `${id}-form`,
      ariaLabel: `${slot} form`,
      value: form,
      options: choices.map((f) => ({ value: f, label: f || 'none' })),
      onChange: (v) =>
        edit(
          (c) =>
            assign(
              c,
              slot,
              v === '' ? undefined : blankDefault(ctx.catalogue, col, v),
            ),
          {
            what: 'column-detail-form',
            focus: { id: `${id}-form-${choices.indexOf(v)}` },
          },
        ),
    }),
    control,
  );
}

/** Render the details of column `name` of `ctx.entityKey` into the sheet. */
export function renderColumnDetail(container, ctx, name) {
  const entity = live(ctx);
  const i = entity?.columns.findIndex((c) => c.name === name) ?? -1;
  if (i < 0) {
    container.replaceChildren(
      el('p', { class: 'nd-muted', text: 'This column no longer exists.' }),
    );
    return;
  }
  const col = entity.columns[i];
  const liveCol = () => liveColumn(ctx, i);
  const base = `entities.${entity.key}.columns.${col.name}`;
  // A change of value patches the row's details count; a new default
  // form reshapes the sheet.
  const edit = (fn, change = { what: 'column-detail' }) => {
    ctx.commit(editColumn(ctx.design, ctx.entityKey, name, fn), change);
    patchRow(ctx, i);
  };
  const states = Object.fromEntries(
    flagStates(ctx.catalogue, col, kindOf(entity)).map((f) => [f.name, f]),
  );
  const factory = factoryOf(ctx, col.use);
  const parts = [
    el('p', {
      class: 'nd-muted',
      text: `${entity.key}.${col.name} · ${col.use}`,
    }),
  ];
  for (const p of factory?.params ?? []) {
    if (p.kind === 'code') {
      parts.push(
        codeField(
          `cd-p-${p.name}`,
          `${p.name} (code)`,
          () => liveCol()?.[p.name],
          `${base}.${p.name}`,
          (v) => edit((c) => assign(c, p.name, v)),
        ),
      );
    } else if (p.kind === 'type') {
      parts.push(
        field(
          `${p.name} (a TypeScript type)`,
          `cd-p-${p.name}`,
          input({
            id: `cd-p-${p.name}`,
            value: col[p.name] ?? '',
            read: () => shown(liveCol()?.[p.name]),
            placeholder: String(p.example),
            path: `${base}.${p.name}`,
            onCommit: (v) => edit((c) => assign(c, p.name, v.trim())),
          }),
        ),
      );
    }
  }
  for (const slot of ['default', 'defaultOnUpdate']) {
    if (states[slot]?.allowed || col[slot] !== undefined) {
      parts.push(defaultEditor(ctx, col, slot, edit, liveCol));
    }
  }
  for (const flag of ['guard', 'beforeWrite', 'afterRead']) {
    if (states[flag]?.allowed || col[flag] !== undefined) {
      parts.push(
        codeField(
          `cd-${flag}`,
          flag,
          () => liveCol()?.[flag],
          `${base}.${flag}`,
          (v) => edit((c) => assign(c, flag, v)),
        ),
      );
    }
  }
  for (const flag of ['comment', 'renamedFrom']) {
    parts.push(field(
      flag,
      `cd-${flag}`,
      input({
        id: `cd-${flag}`,
        value: col[flag] ?? '',
        read: () => shown(liveCol()?.[flag]),
        path: `${base}.${flag}`,
        onCommit: (v) => edit((c) => assign(c, flag, v.trim())),
      }),
    ));
  }
  container.replaceChildren(...parts);
}
