// The entity editor: every field of the design format for one entity,
// built from the catalogue. Each control reports through `ctx.commit`
// with a new design from model.js; the app re-renders afterwards.
import {
  badge,
  button,
  card,
  el,
  field,
  input,
  segmented,
  select,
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

/** A code snippet field: `{ code }`, removed when emptied. */
function codeField(id, label, value, path, onValue) {
  return field(
    label,
    id,
    textarea({
      id,
      code: true,
      rows: 3,
      value: value?.code ?? '',
      path,
      placeholder: 'A TypeScript expression',
      onCommit: (v) => onValue(v.trim() === '' ? undefined : { code: v }),
    }),
  );
}

/**
 * An ordered list of column names: chips that move and go, and a Select
 * that adds one of the remaining `choices`.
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

/** The parameters a row edits inline: everything but code and type text. */
function paramControls(ctx, entity, col, i, base) {
  const factory = factoryOf(ctx, col.use);
  const out = [];
  for (const p of factory?.params ?? []) {
    const id = `ed-col-${i}-p-${p.name}`;
    const path = `${base}.${p.name}`;
    const set = (v) =>
      ctx.commit(
        editColumn(
          ctx.design,
          entity.key,
          col.name,
          (c) => assign(c, p.name, v),
        ),
      );
    if (p.kind === 'integer') {
      out.push(
        input({
          id,
          type: 'number',
          size: 'sm',
          value: col[p.name] ?? '',
          placeholder: p.default !== undefined ? String(p.default) : p.name,
          ariaLabel: `${col.name} ${p.name}`,
          path,
          onCommit: (v) => set(intOrUndefined(v)),
        }),
      );
      out[out.length - 1].classList.add('nd-row__param');
    } else if (p.kind === 'choice') {
      out.push(select({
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
      }));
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
        placeholder: 'a, b, c',
        ariaLabel: `${col.name} values, separated by commas`,
        path,
        onCommit: (v) => set(parseValues(v)),
      });
      node.classList.add('nd-row__wide');
      out.push(node);
    } else if (p.kind === 'column') {
      out.push(select({
        id,
        size: 'sm',
        fit: true,
        value: col[p.name] ?? '',
        placeholder: `${p.name}…`,
        ariaLabel: `${col.name} ${p.name} column`,
        path,
        options: entity.columns.filter((c) => c.name !== col.name).map((c) => ({
          value: c.name,
          label: c.name,
        })),
        onChange: (v) => set(v),
      }));
    }
  }
  return out;
}

function columnRow(ctx, entity, col, i) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}.columns.${col.name}`;
  const nameInput = input({
    id: `ed-col-${i}-name`,
    size: 'sm',
    value: col.name,
    ariaLabel: `Column ${i + 1} name`,
    path: base,
    onCommit: (v) => {
      const to = v.trim();
      if (to === '' || to === col.name) return ctx.rerender();
      if (entity.columns.some((c) => c.name === to)) {
        return ctx.fail(`${entity.key} already has a column named ${to}`);
      }
      ctx.commit(renameColumn(ctx.design, entity.key, col.name, to));
    },
  });
  nameInput.classList.add('nd-row__name');
  const type = select({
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
        setColumnType(ctx.design, entity.key, col.name, v, ctx.catalogue),
      ),
  });
  const flags = flagStates(ctx.catalogue, col, kind)
    .filter((f) => f.kind === 'boolean')
    .filter((f) =>
      f.allowed || f.requires !== undefined || col[f.name] !== undefined
    )
    .map((f) =>
      switchControl({
        id: `ed-col-${i}-f-${f.name}`,
        label: f.name,
        checked: col[f.name] === true,
        disabled: !f.allowed && col[f.name] === undefined,
        reason: f.reason,
        path: `${base}.${f.name}`,
        onChange: (on) =>
          ctx.commit(editColumn(ctx.design, entity.key, col.name, (c) => {
            assign(c, f.name, on ? true : undefined);
            if (f.name === 'encrypt' && !on) delete c.hash;
          })),
      })
    );
  const detailCount =
    ctx.catalogue.flags.filter((f) =>
      DETAIL_KINDS.has(f.kind) && col[f.name] !== undefined
    ).length;
  return el(
    'div',
    { class: 'nd-row' },
    nameInput,
    type,
    ...paramControls(ctx, entity, col, i, base),
    el('div', { class: 'nd-row__flags' }, flags),
    el(
      'div',
      { class: 'nd-row__end' },
      detailCount > 0 ? badge(`${detailCount} set`, 'accent') : null,
      button(`Details of ${col.name}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'edit',
        id: `ed-col-${i}-details`,
        attrs: { 'data-sheet-open': '#nd-column-sheet' },
        onClick: () => ctx.openColumn(col.name),
      }),
      button(`Move ${col.name} up`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'arrowUp',
        id: `ed-col-${i}-up`,
        disabled: i === 0,
        onClick: () =>
          ctx.commit(
            moveColumn(ctx.design, entity.key, col.name, -1),
            undefined,
            { id: `ed-col-${i - 1}-${i - 1 === 0 ? 'down' : 'up'}` },
          ),
      }),
      button(`Move ${col.name} down`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'arrowDown',
        id: `ed-col-${i}-down`,
        disabled: i === entity.columns.length - 1,
        onClick: () =>
          ctx.commit(
            moveColumn(ctx.design, entity.key, col.name, 1),
            undefined,
            {
              id: `ed-col-${i + 1}-${
                i + 1 === entity.columns.length - 1 ? 'up' : 'down'
              }`,
            },
          ),
      }),
      button(`Remove ${col.name}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'trash',
        id: `ed-col-${i}-remove`,
        attrs: {
          'data-confirm':
            `Remove column ${col.name} and the keys, indexes and foreign-key pairs that use it?`,
          'data-confirm-label': 'Remove',
          'data-confirm-tone': 'danger',
        },
        onClick: () =>
          ctx.commit(
            removeColumn(ctx.design, entity.key, col.name),
            undefined,
            {
              id: entity.columns.length > 1
                ? `ed-col-${Math.min(i, entity.columns.length - 2)}-remove`
                : 'ed-add-column',
            },
          ),
      }),
    ),
  );
}

function generalCard(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const set = (k) => (v) =>
    ctx.commit(
      editEntity(ctx.design, entity.key, (e) => assign(e, k, v.trim())),
    );
  const keyInput = input({
    id: 'ed-key',
    value: entity.key,
    path: `${base}.key`,
    onCommit: (v) => {
      const to = v.trim();
      if (to === '' || to === entity.key) return ctx.rerender();
      if (
        ctx.design.entities.some((e) =>
          e.key.toLowerCase() === to.toLowerCase() && e !== entity
        )
      ) {
        return ctx.fail(`an entity with the key ${to} already exists`);
      }
      ctx.commit(renameEntity(ctx.design, entity.key, to), to);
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
        path: `${base}.name`,
        onCommit: set('name'),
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
          const next = setEntityType(ctx.design, entity.key, v);
          const gone = droppedKeys(entity, findEntity(next, entity.key));
          ctx.commit(next);
          if (gone.length > 0) {
            ctx.note(
              `${entity.key} is a ${v} now; removed: ${gone.join(', ')}`,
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
        placeholder: 'default',
        ariaLabel: 'Schemas in use',
        path: `${base}.dbSchema`,
        suggestions: schemasOf(ctx.design),
        onCommit: (v) =>
          ctx.commit(
            editEntity(ctx.design, entity.key, (e) => assign(e, 'dbSchema', v)),
          ),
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
        placeholder: 'the previous table name',
        path: `${base}.renamedFrom`,
        onCommit: set('renamedFrom'),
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
          path: `${base}.comment`,
          onCommit: set('comment'),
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
      entity.columns.map((c, i) => columnRow(ctx, entity, c, i)),
    ),
    button('Add column', {
      size: 'sm',
      variant: 'outline',
      icon: 'plus',
      id: 'ed-add-column',
      onClick: () => {
        const { design } = addColumn(ctx.design, entity.key, ctx.catalogue);
        ctx.commit(design, undefined, {
          id: `ed-col-${entity.columns.length}-name`,
          select: true,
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
  const edit = (fn, focus) =>
    ctx.commit(
      editEntity(ctx.design, entity.key, (e) => fn(e.fk[i], e)),
      undefined,
      focus,
    );
  const pairs = Object.entries(fk.on ?? {});
  const setPairs = (next, focus) =>
    edit((f) => (f.on = Object.fromEntries(next)), focus);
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
        onChange: (v) => edit((f) => assign(f, k, v)),
      }),
    );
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
          path: base,
          onCommit: (v) => {
            const to = v.trim();
            if (to === '' || to === fk.alias) return ctx.rerender();
            if ((entity.fk ?? []).some((f) => f.alias === to)) {
              return ctx.fail(
                `${entity.key} already has a foreign key named ${to}`,
              );
            }
            edit((f) => (f.alias = to));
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
          onChange: (v) => edit((f) => (f.model = v)),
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
          path: `${base}.reverseAs`,
          onCommit: (v) => edit((f) => assign(f, 'reverseAs', v.trim())),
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
          onChange: (v) => edit((f) => assign(f, 'reverseCardinality', v)),
        }),
      ),
    ),
    el('div', { class: 'nd-subhead', text: 'Columns (local → target)' }),
    el(
      'div',
      { class: 'nd-rows' },
      pairs.map(([local, remote], p) =>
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
              setPairs(pairs.map((pair, q) => (q === p ? [v, pair[1]] : pair))),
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
              setPairs(pairs.map((pair, q) => (q === p ? [pair[0], v] : pair))),
          }),
          button(`Remove pair ${p + 1}`, {
            variant: 'ghost',
            size: 'sm',
            iconOnly: true,
            icon: 'x',
            id: `${id}-pair-${p}-remove`,
            onClick: () =>
              setPairs(pairs.filter((_, q) => q !== p), {
                id: pairs.length > 1
                  ? `${id}-pair-${Math.min(p, pairs.length - 2)}-remove`
                  : `${id}-pair-add`,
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
          const local = entity.columns.find((c) => !(c.name in (fk.on ?? {})))
            ?.name;
          if (local === undefined) {
            return ctx.fail('every column is already paired');
          }
          setPairs([...pairs, [
            local,
            target?.pk?.[0] ?? target?.columns[0]?.name ?? '',
          ]], { id: `${id}-pair-${pairs.length}-local` });
        },
      }),
      ...['project', 'reverseProject', 'nullSafe'].map((k) =>
        switchControl({
          id: `${id}-${k}`,
          label: k,
          checked: fk[k] === true,
          path: `${base}.${k}`,
          onChange: (on) => edit((f) => assign(f, k, on ? true : undefined)),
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
              editEntity(ctx.design, entity.key, (e) => {
                e.fk.splice(i, 1);
                if (e.fk.length === 0) delete e.fk;
              }),
              undefined,
              { id: 'ed-fk-add' },
            ),
        }),
      ),
    ),
  );
}

function indexBlocks(ctx, entity, list) {
  const label = list === 'index' ? 'Indexes' : 'Unique constraints';
  const edit = (fn, focus) =>
    ctx.commit(editEntity(ctx.design, entity.key, fn), undefined, focus);
  const choices = keyColumnChoices(entity);
  return [
    el('div', { class: 'nd-subhead', text: label }),
    ...(entity[list] ?? []).map((idx, i) => {
      const id = `ed-${list}-${i}`;
      const base = `entities.${entity.key}.${list}.${idx.name}`;
      return el(
        'div',
        { class: 'nd-block cluster' },
        input({
          id: `${id}-name`,
          size: 'sm',
          value: idx.name,
          ariaLabel: `${label} ${i + 1} name`,
          path: base,
          onCommit: (v) => {
            const to = v.trim();
            if (to === '' || to === idx.name) return ctx.rerender();
            edit((e) => (e[list][i].name = to));
          },
        }),
        orderedColumns({
          id: `${id}-cols`,
          label: idx.name,
          list: idx.columns,
          choices,
          path: `${base}.columns`,
          onChange: (next, focus) =>
            edit((e) => (e[list][i].columns = next), focus),
        }),
        el(
          'span',
          { class: 'nd-row__end' },
          button(`Remove ${idx.name}`, {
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
                id: (entity[list]?.length ?? 0) > 1
                  ? `ed-${list}-${Math.min(i, entity[list].length - 2)}-remove`
                  : `ed-${list}-add`,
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
        ctx.commit(addIndex(ctx.design, entity.key, list), undefined, {
          id: `ed-${list}-${entity[list]?.length ?? 0}-name`,
          select: true,
        }),
    }),
  ];
}

function keysCard(ctx, entity) {
  const kind = kindOf(entity);
  if (kind === 'QUERY') return null;
  const base = `entities.${entity.key}`;
  const others = ctx.design.entities;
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
          ctx.commit(
            editEntity(ctx.design, entity.key, (e) => (e.pk = next)),
            undefined,
            focus,
          ),
      }),
    );
  }
  parts.push(
    el('div', { class: 'nd-subhead', text: 'Foreign keys' }),
    ...(entity.fk ?? []).map((fk, i) => foreignKeyBlock(ctx, entity, fk, i)),
    select({
      id: 'ed-fk-add',
      size: 'sm',
      fit: true,
      placeholder: 'Add a foreign key to…',
      ariaLabel: 'Add a foreign key to an entity',
      path: `${base}.fk`,
      options: others.map((e) => ({ value: e.key, label: e.key })),
      onChange: (v) =>
        v !== '' &&
        ctx.commit(addForeignKey(ctx.design, entity.key, v), undefined, {
          id: `ed-fk-${(entity.fk ?? []).length}-alias`,
          select: true,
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
          editEntity(ctx.design, entity.key, (e) =>
            assign(e, k, v ? initial() : undefined)),
        ),
    }),
    on ? body() : null,
  );
}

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
          path: `entities.${entity.key}.${k}.${t}`,
          onCommit: (v) =>
            ctx.commit(
              editEntity(
                ctx.design,
                entity.key,
                (e) => assign(e[k], t, v.trim()),
              ),
            ),
        }),
      )
    ),
  );
}

/** The AuditPK: a column without a name. */
function auditPkFields(ctx, entity) {
  const pk = entity.audit.AuditPK;
  const base = `entities.${entity.key}.audit.AuditPK`;
  const edit = (fn) =>
    ctx.commit(
      editEntity(ctx.design, entity.key, (e) => fn(e.audit.AuditPK, e)),
    );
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
        }),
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
          value: pk[p.name] ?? '',
          placeholder: p.name,
          ariaLabel: `AuditPK ${p.name}`,
          path: `${base}.${p.name}`,
          onCommit: (v) => edit((c) => assign(c, p.name, intOrUndefined(v))),
        })
    ),
  );
}

function optionsCard(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const edit = (fn, focus) =>
    ctx.commit(editEntity(ctx.design, entity.key, fn), undefined, focus);
  const names = entity.columns.map((c) => c.name);
  const parts = [];

  if (kind !== 'TABLE') {
    const isCode = typeof entity.query === 'object' && entity.query !== null &&
      Object.keys(entity.query).length === 1 && 'code' in entity.query;
    const queryText = isCode
      ? entity.query.code
      : JSON.stringify(entity.query ?? {}, null, 2);
    parts.push(
      el('div', { class: 'nd-subhead', text: 'Query' }),
      segmented({
        id: 'ed-query-form',
        ariaLabel: 'Query form',
        value: isCode ? 'code' : 'json',
        options: [{ value: 'json', label: 'OQL as JSON' }, {
          value: 'code',
          label: 'Code',
        }],
        onChange: (v) =>
          edit((e) => {
            e.query = v === 'code'
              ? { code: JSON.stringify(e.query ?? {}, null, 2) }
              : { type: 'SELECT', table: '', projection: {} };
          }),
      }),
      textarea({
        id: 'ed-query',
        code: true,
        rows: 8,
        value: queryText,
        path: `${base}.query`,
        ariaLabel: 'Query',
        onCommit: (v) => {
          if (isCode) return edit((e) => (e.query = { code: v }));
          try {
            const parsed = JSON.parse(v);
            edit((e) => (e.query = parsed));
          } catch (err) {
            ctx.fail(`the query is not valid JSON: ${err.message}`);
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
  const minutes = typeof cache === 'number' ? cache : cache?.minutes;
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
          value: entity.defaultPageSize ?? '',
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
          value: minutes ?? '',
          placeholder: 'no cache',
          path: `${base}.cache`,
          onCommit: (v) =>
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
            }),
        }),
      ),
    ),
    minutes !== undefined
      ? switchControl({
        id: 'ed-cache-sliding',
        label: 'sliding cache',
        checked: typeof cache === 'object' && cache.sliding === true,
        path: `${base}.cache.sliding`,
        onChange: (on) =>
          edit((e) => (e.cache = on ? { minutes, sliding: true } : minutes)),
      })
      : null,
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
              onChange: (next, focus) => edit((e) => (e[k] = next), focus),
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
                edit((e) => (e.temporal.key = next), focus),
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
        () => ({ name: `${entity.key}Audit` }),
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
                edit((e) =>
                  assign(
                    e.audit,
                    'AuditPK',
                    on ? { use: ctx.catalogue.factories[0].name } : undefined,
                  )
                ),
            }),
            entity.audit.AuditPK !== undefined
              ? auditPkFields(ctx, entity)
              : null,
          ),
      ),
    );
  }

  parts.push(
    el('div', { class: 'nd-subhead', text: 'Hooks' }),
    el(
      'div',
      { class: 'nd-grid' },
      HOOKS[kind].map((h) =>
        codeField(
          `ed-hook-${h}`,
          h,
          entity.hooks?.[h],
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
    ...(entity.imports ?? []).map((imp, i) => importRow(ctx, entity, imp, i)),
    button('Add import', {
      size: 'sm',
      variant: 'outline',
      icon: 'plus',
      id: 'ed-import-add',
      onClick: () =>
        edit((e) => (e.imports ??= []).push({ from: '', names: [] })),
    }),
  );
  return card('Options', el('div', { class: 'stack stack--sm' }, parts));
}

function importRow(ctx, entity, imp, i) {
  const id = `ed-import-${i}`;
  const base = `entities.${entity.key}.imports`;
  const edit = (fn) =>
    ctx.commit(editEntity(ctx.design, entity.key, (e) => fn(e.imports[i], e)));
  const text = (k, label, value, onValue) =>
    field(
      label,
      `${id}-${k}`,
      input({
        id: `${id}-${k}`,
        size: 'sm',
        value,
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
      text('from', 'From', imp.from ?? '', (m, v) => (m.from = v)),
      text(
        'names',
        'Names (comma-separated)',
        (imp.names ?? []).join(', '),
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
        imp.default ?? '',
        (m, v) => assign(m, 'default', v),
      ),
      text(
        'namespace',
        'Namespace',
        imp.namespace ?? '',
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
          ctx.commit(editEntity(ctx.design, entity.key, (e) => {
            e.imports.splice(i, 1);
            if (e.imports.length === 0) delete e.imports;
          })),
      }),
    ),
  );
}

/**
 * Render the editor for `ctx.entityKey`. `ctx`: `design`, `catalogue`,
 * `commit(design, selectKey?, focusId?)`, `rerender()`, `fail(message)`,
 * `openColumn(name)`.
 */
export function renderEditor(container, ctx) {
  const entity = findEntity(ctx.design, ctx.entityKey);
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
    el(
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
            ctx.commit(removeEntity(ctx.design, entity.key), null, {
              id: 'nd-add-table',
            }),
        }),
      ),
    ),
    generalCard(ctx, entity),
    columnsCard(ctx, entity),
    keysCard(ctx, entity),
    optionsCard(ctx, entity),
  );
}

/** A column default: a form picker and the field for that form. */
function defaultEditor(ctx, entity, col, slot) {
  const base = `entities.${entity.key}.columns.${col.name}.${slot}`;
  const d = col[slot];
  const form = d === undefined
    ? ''
    : ctx.catalogue.defaultForms.find((f) => f in d) ?? '';
  const forms = defaultFormsFor(ctx.catalogue, col);
  if (form !== '' && !forms.includes(form)) forms.unshift(form);
  const edit = (fn) =>
    ctx.commit(editColumn(ctx.design, entity.key, col.name, fn));
  const id = `cd-${slot}`;
  const kind = factoryOf(ctx, col.use)?.valueKind;
  const values = Array.isArray(col.values) ? col.values : col.values?.bigint;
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
    control = input({
      id: `${id}-value`,
      value: typeof d.value === 'string' ? d.value : JSON.stringify(d.value),
      ariaLabel: `${slot} value${label ? `, ${label}` : ''}`,
      placeholder: label,
      path: `${base}.value`,
      onCommit: (v) =>
        edit((c) => (c[slot] = {
          value: literalFromText(ctx.catalogue, col, v),
        })),
    });
  } else if (form === 'expression') {
    control = el(
      'div',
      { class: 'stack stack--sm' },
      input({
        id: `${id}-expression`,
        value: d.expression,
        ariaLabel: `${slot} expression`,
        path: `${base}.expression`,
        onCommit: (v) => edit((c) => (c[slot].expression = v.trim())),
      }),
      input({
        id: `${id}-args`,
        value: d.args === undefined ? '' : JSON.stringify(d.args),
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
          }
        },
      }),
    );
  } else if (form === 'code') {
    control = textarea({
      id: `${id}-code`,
      code: true,
      value: d.code,
      ariaLabel: `${slot} generator code`,
      path: `${base}.code`,
      onCommit: (v) => edit((c) => (c[slot] = { code: v })),
    });
  } else if (form !== '') {
    control = input({
      id: `${id}-${form}`,
      value: d[form],
      ariaLabel: `${slot} ${form}`,
      path: `${base}.${form}`,
      onCommit: (v) => edit((c) => (c[slot] = { [form]: v.trim() })),
    });
  }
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
      options: [
        { value: '', label: 'none' },
        ...forms.map((f) => ({ value: f, label: f })),
      ],
      onChange: (v) =>
        edit((c) =>
          assign(
            c,
            slot,
            v === '' ? undefined : blankDefault(ctx.catalogue, col, v),
          )
        ),
    }),
    control,
  );
}

/** Render the details of column `name` of `ctx.entityKey` into the sheet. */
export function renderColumnDetail(container, ctx, name) {
  const entity = findEntity(ctx.design, ctx.entityKey);
  const col = entity?.columns.find((c) => c.name === name);
  if (col === undefined) {
    container.replaceChildren(
      el('p', { class: 'nd-muted', text: 'This column no longer exists.' }),
    );
    return;
  }
  const base = `entities.${entity.key}.columns.${col.name}`;
  const edit = (fn) =>
    ctx.commit(editColumn(ctx.design, entity.key, col.name, fn));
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
          col[p.name],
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
      parts.push(defaultEditor(ctx, entity, col, slot));
    }
  }
  for (const flag of ['guard', 'beforeWrite', 'afterRead']) {
    if (states[flag]?.allowed || col[flag] !== undefined) {
      parts.push(
        codeField(
          `cd-${flag}`,
          flag,
          col[flag],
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
        path: `${base}.${flag}`,
        onCommit: (v) => edit((c) => assign(c, flag, v.trim())),
      }),
    ));
  }
  container.replaceChildren(...parts);
}
