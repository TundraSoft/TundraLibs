// The inspector: every field of the design format for one entity, built
// from the catalogue, in sections (SECTIONS in model.js) spread over three
// tabs. Each control reports through `ctx.commit(design, change)`;
// `change.what` says which regions show it (regionsFor in model.js). A
// change of value leaves its section standing; `patchRows` then brings
// the column rows up to date in place. Controls read the design when they
// act, never what it was when built.
import {
  badge,
  button,
  collapsible,
  el,
  field,
  icon,
  input,
  keepFocus,
  menu,
  relabel,
  segmented,
  select,
  setOptions,
  suggestInput,
  switchControl,
  textarea,
  toggle,
} from './kit.js';
import {
  addColumn,
  addForeignKey,
  addIndex,
  appendName,
  assign,
  blankDefault,
  columnMarks,
  defaultFormsFor,
  droppedKeys,
  editColumn,
  editEntity,
  encryptWithHash,
  exampleOf,
  findEntity,
  FLAGS,
  flagStates,
  keyColumnChoices,
  kindOf,
  literalFromText,
  moveColumn,
  moveName,
  paramToFill,
  parseValues,
  remainingChoices,
  removeColumn,
  removeEntity,
  renameColumn,
  renameEntity,
  schemasOf,
  setColumnType,
  setEntityType,
  setPrimaryKey,
  typeGroups,
  typeLabel,
  usesOf,
  valuesText,
} from './model.js';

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

const factoryOf = (ctx, name) =>
  ctx.catalogue.factories.find((f) => f.name === name);

const intOrUndefined = (text) => {
  const t = text.trim();
  return t === '' || !Number.isFinite(Number(t)) ? undefined : Number(t);
};

/** A value as a field shows it. */
const shown = (v) => (v === undefined || v === null ? '' : String(v));

/** `onDelete` as a label: `On delete`; `length`: `Length`. */
const sentence = (name) => {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words[0].toUpperCase() + words.slice(1);
};

const asOptions = (names) => names.map((n) => ({ value: n, label: n }));

/** The entity being edited, as the design holds it now. */
const live = (ctx) => findEntity(ctx.design, ctx.entityKey);
const liveColumn = (ctx, i) => live(ctx)?.columns[i];

/** Edit the entity being edited. */
const editLive = (ctx, fn) => editEntity(ctx.design, ctx.entityKey, fn);

const pair = (...fields) => el('div', { class: 'nd-two' }, fields);

const section = (title, ...content) =>
  el(
    'section',
    { class: 'nd-sec' },
    el('h3', { class: 'nd-sec__title', text: title }),
    content.flat(),
  );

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

/** A small "+ …" button that offers a part that is not there yet. */
const offer = (label, id, onClick, variant = 'outline') =>
  button(label, { size: 'sm', variant, icon: 'plus', id, onClick });

/**
 * Show a part that is empty in the design (`ctx.revealed` keeps its name
 * until another entity or column is opened), and focus its field.
 */
function reveal(ctx, name, rebuild, focus) {
  ctx.revealed.add(name);
  rebuild();
  document.getElementById(focus)?.focus();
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
      i === 0 ? null : button(`Move ${name} earlier in ${opts.label}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
        icon: 'chevronLeft',
        id: `${id}-${i}-left`,
        onClick: () =>
          onChange(moveName(list, i, -1), {
            // First has no way further left: the chip it passed has.
            id: `${id}-${Math.max(i - 1, 1)}-left`,
          }),
      }),
      el('span', { class: 'nd-chip__name', text: name }),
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
    chips,
    rest.length > 0
      ? select({
        id: `${id}-add`,
        size: 'sm',
        fit: true,
        placeholder: 'Add column…',
        ariaLabel: `Add a column to ${opts.label}`,
        path: opts.path,
        options: asOptions(rest),
        onChange: (v) => {
          const next = appendName(list, v);
          onChange(next, {
            id: rest.length > 1
              ? `${id}-add`
              : `${id}-${next.length - 1}-${
                next.length > 1 ? 'left' : 'remove'
              }`,
          });
        },
      })
      : null,
  );
}

// ------------------------------------------------------------- column rows

/** How many marks a row has room for. */
const MARKS = 3;

/** The type picker's options; the picked one shows its parameters too. */
const typeOptions = (ctx, col) =>
  typeGroups(ctx.catalogue).flatMap(({ label, names }) =>
    names.map((name) => ({
      value: name,
      label: name === col.use ? typeLabel(col) : name,
      group: label,
    }))
  );

/** The icons of a row's marks: the first ones, and how many more. */
function markIcons(marks) {
  const some = marks.length > MARKS ? marks.slice(0, MARKS - 1) : marks;
  const more = marks.slice(some.length);
  const names = (list) => list.map((m) => m.label).join(', ');
  return [
    ...some.map((m) =>
      el(
        'span',
        { class: 'nd-col__mark', attrs: { 'data-tip': m.label } },
        icon(m.icon, 13),
      )
    ),
    ...(more.length === 0 ? [] : [
      el('span', {
        class: 'nd-col__mark',
        text: `+${more.length}`,
        attrs: { 'data-tip': names(more), 'aria-hidden': 'true' },
      }),
    ]),
    ...(marks.length === 0
      ? []
      : [el('span', { class: 'sr-only', text: names(marks) })]),
  ];
}

/** Bring every column row up to date in place: its type, toggles, marks
 * and labels, and the flags of the open one. */
export function patchRows(ctx) {
  const entity = live(ctx);
  entity?.columns.forEach((col, i) => {
    const row = document.getElementById(`ed-col-${i}`);
    if (row === null) return;
    const id = `ed-col-${i}`;
    const pick = (suffix) => document.getElementById(`${id}-${suffix}`);
    row.setAttribute('data-sortable-label', col.name);
    const type = pick('use');
    if (type.textContent !== typeLabel(col)) {
      setOptions(type.closest('.select'), typeOptions(ctx, col), col.use);
    }
    // The whole of what may not fit.
    pick('name').title = col.name;
    type.title = typeLabel(col);
    for (const n of [type, pick('use-native')]) {
      n.setAttribute('aria-label', `${col.name} type`);
    }
    const pressed = {
      pk: Array.isArray(entity.pk) && entity.pk.includes(col.name),
      nullable: col.nullable === true,
    };
    for (const [k, on] of Object.entries(pressed)) {
      pick(k)?.setAttribute('aria-pressed', String(on));
      pick(k)?.setAttribute('aria-label', `${TOGGLES[k]}: ${col.name}`);
    }
    pick('handle').setAttribute('aria-label', `Reorder ${col.name}`);
    pick('more').setAttribute('aria-label', `Details of ${col.name}`);
    const marks = columnMarks(ctx.catalogue, entity, col);
    const slot = row.querySelector('.nd-col__marks');
    const key = marks.map((m) => m.label).join();
    if (slot.getAttribute('data-marks') !== key) {
      slot.setAttribute('data-marks', key);
      slot.replaceChildren(...markIcons(marks));
      row.style.setProperty('--nd-marks', Math.min(MARKS, marks.length));
    }
    const flags = document.getElementById('cd-flags');
    if (flags !== null && row.contains(flags)) {
      patchFlags(ctx, i, flags);
      askToRemove(ctx, document.getElementById('cd-remove'), col.name);
    }
  });
}

const TOGGLES = { pk: 'Primary key', nullable: 'Nullable' };

/** Open the details of column `name`, or close them (undefined): one row
 * is open at a time. */
export function openColumn(ctx, name) {
  const at = (n) => live(ctx).columns.findIndex((c) => c.name === n);
  const was = at(ctx.column);
  ctx.column = name;
  for (const k of ctx.revealed) {
    if (k.startsWith('column:')) ctx.revealed.delete(k);
  }
  for (const i of new Set([was, at(name)])) if (i >= 0) showDetail(ctx, i);
  ctx.onColumn();
}

/** Show or hide the details under row `i`, as `ctx.column` says. */
function showDetail(ctx, i) {
  const row = document.getElementById(`ed-col-${i}`);
  const col = liveColumn(ctx, i);
  if (row === null || col === undefined) return;
  const open = col.name === ctx.column;
  row.classList.toggle('is-open', open);
  const more = document.getElementById(`ed-col-${i}-more`);
  more.setAttribute('aria-expanded', String(open));
  if (open) more.setAttribute('aria-controls', `ed-col-${i}-detail`);
  else more.removeAttribute('aria-controls');
  row.querySelector('.nd-col__detail')?.remove();
  if (open) row.append(columnDetail(ctx, live(ctx), i));
}

/** Rebuild the open details in place; the control with focus keeps it. */
export function rebuildDetail(ctx) {
  const old = document.querySelector('.nd-col__detail');
  const i = live(ctx)?.columns.findIndex((c) => c.name === ctx.column) ?? -1;
  if (old === null || i < 0) return;
  keepFocus(old, () => old.replaceWith(columnDetail(ctx, live(ctx), i)));
}

/** Add a column at the end; `run`: Enter in the last one asked for it. */
function appendColumn(ctx, run = false) {
  const n = live(ctx).columns.length;
  const { design } = addColumn(ctx.design, ctx.entityKey, ctx.catalogue);
  ctx.commit(design, {
    what: 'columns',
    focus: { id: `ed-col-${n}-name`, select: true },
  });
  // Until the next change, which clears it.
  ctx.fresh = { run };
}

function columnRow(ctx, entity, i) {
  const col = entity.columns[i];
  const id = `ed-col-${i}`;
  const base = `entities.${entity.key}.columns.${col.name}`;
  const nameNow = () => liveColumn(ctx, i).name;
  const name = input({
    id: `${id}-name`,
    size: 'sm',
    value: col.name,
    read: () => liveColumn(ctx, i)?.name ?? '',
    ariaLabel: `Column ${i + 1} name`,
    path: base,
    onCommit: (v) => {
      const to = v.trim();
      const from = nameNow();
      if (to === '' || to === from) return;
      if (live(ctx).columns.some((c) => c.name === to)) {
        ctx.fail(`${ctx.entityKey} already has a column named ${to}`);
        return false;
      }
      const at = `entities.${ctx.entityKey}.columns.`;
      if (ctx.column === from) ctx.column = to;
      ctx.commit(renameColumn(ctx.design, ctx.entityKey, from, to), {
        what: 'column-name',
        rename: [at + from, at + to],
      });
      keepColumnData(ctx, i, from, to);
    },
  });
  // After the field's own Enter, which commits the name.
  name.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.repeat) return;
    if (i !== live(ctx).columns.length - 1) return;
    if (ctx.fresh !== undefined) {
      // Enter once more, with nothing typed, ends the run.
      if (ctx.fresh.run) ctx.takeBack(`ed-col-${i - 1}-name`);
    } else if (name.value.trim() !== '' && !name.hasAttribute('data-refused')) {
      appendColumn(ctx, true);
    }
  });
  name.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || ctx.fresh === undefined) return;
    if (i !== live(ctx).columns.length - 1) return;
    ctx.takeBack(i > 0 ? `ed-col-${i - 1}-name` : 'ed-add-column');
  });
  const row = el(
    'li',
    {
      class: 'nd-col',
      id,
      attrs: { 'data-sortable-item': i, 'data-sortable-label': col.name },
    },
    el(
      'div',
      { class: 'nd-col__row' },
      el(
        'button',
        {
          type: 'button',
          class: 'nd-col__handle',
          id: `${id}-handle`,
          attrs: {
            'data-sortable-handle': true,
            'data-tip': 'Drag to reorder',
          },
        },
        icon('grip', 14),
      ),
      el(
        'div',
        { class: 'nd-col__name' },
        name,
        el(
          'span',
          { class: 'nd-col__problem', hidden: true },
          icon('warning', 13),
          el('span', { class: 'sr-only', text: 'Has a problem' }),
        ),
        el('span', { class: 'nd-col__marks' }),
      ),
      select({
        id: `${id}-use`,
        size: 'sm',
        value: col.use,
        path: `${base}.use`,
        options: typeOptions(ctx, col),
        onChange: (v) => {
          // An example stands in for what the type needs: ask for it.
          const asks = paramToFill(ctx.catalogue, liveColumn(ctx, i), v);
          if (asks !== undefined) openColumn(ctx, nameNow());
          ctx.commit(
            setColumnType(
              ctx.design,
              ctx.entityKey,
              nameNow(),
              v,
              ctx.catalogue,
            ),
            {
              what: 'column-type',
              i,
              focus: asks === undefined
                ? { id: `${id}-use` }
                : { id: `cd-p-${asks}`, select: true },
            },
          );
        },
      }),
      kindOf(entity) === 'TABLE'
        ? toggle({
          id: `${id}-pk`,
          class: 'nd-flag nd-flag--pk',
          text: 'PK',
          tip: TOGGLES.pk,
          onChange: (on) =>
            ctx.commit(
              setPrimaryKey(ctx.design, ctx.entityKey, nameNow(), on),
              { what: 'column-key' },
            ),
        })
        : el('span'),
      toggle({
        id: `${id}-nullable`,
        class: 'nd-flag nd-flag--null',
        text: '?',
        tip: TOGGLES.nullable,
        path: `${base}.nullable`,
        onChange: (on) =>
          ctx.commit(
            editColumn(
              ctx.design,
              ctx.entityKey,
              nameNow(),
              (c) => assign(c, 'nullable', on ? true : undefined),
            ),
            { what: 'column-value' },
          ),
      }),
      el(
        'button',
        {
          type: 'button',
          class: 'btn btn--ghost btn--sm btn--icon nd-col__more',
          id: `${id}-more`,
          attrs: { 'aria-expanded': 'false' },
          on: {
            click: () =>
              openColumn(
                ctx,
                ctx.column === nameNow() ? undefined : nameNow(),
              ),
          },
        },
        icon('chevronDown', 14),
      ),
    ),
  );
  if (col.name === ctx.column) {
    row.classList.add('is-open');
    row.querySelector('.nd-col__more').setAttribute('aria-expanded', 'true');
    row.append(columnDetail(ctx, entity, i));
  }
  return row;
}

function columnsSection(ctx, entity) {
  const list = el(
    'ol',
    {
      class: 'nd-cols',
      id: 'ed-cols',
      attrs: { role: 'list', 'aria-label': 'Columns', 'data-sortable': true },
      on: {
        // The kit has already moved the row; the design follows once it is
        // done with the drop.
        'sortable:change': (e) => {
          const { fromIndex: from, toIndex: to } = e.detail;
          setTimeout(() => {
            ctx.commit(
              moveColumn(
                ctx.design,
                ctx.entityKey,
                liveColumn(ctx, from).name,
                to - from,
              ),
              { what: 'columns', focus: { id: `ed-col-${to}-handle` } },
            );
            sayOrderStays(ctx);
          }, 0);
        },
      },
    },
    entity.columns.map((_, i) => columnRow(ctx, entity, i)),
  );
  const count = entity.columns.length;
  return el(
    'div',
    { class: 'nd-cols__pane' },
    el(
      'div',
      { class: 'nd-cols__top' },
      el(
        'div',
        { class: 'nd-addbar' },
        offer('Add column', 'ed-add-column', () => appendColumn(ctx)),
        el('span', {
          class: 'nd-addbar__count',
          text: `${count} column${count === 1 ? '' : 's'}`,
        }),
      ),
      el(
        'div',
        {
          class: 'nd-col__row nd-cols__head',
          attrs: { 'aria-hidden': 'true' },
        },
        el('span'),
        el('span', { text: 'Name' }),
        el('span', { text: 'Type' }),
        el('span', { text: kindOf(entity) === 'TABLE' ? 'Key' : '' }),
        el('span', { text: 'Null' }),
      ),
    ),
    // Only the rows scroll: what is above them stays in reach.
    el('div', {
      class: 'nd-cols__scroll',
      id: 'ed-cols-scroll',
      attrs: { 'data-dropdown-clip': '' },
    }, list),
  );
}

// ---------------------------------------------------------- column details

/** A parameter that decides what else the column may have. */
const PARAM = { what: 'column-param' };

/** The field of parameter `p`. */
function paramField(ctx, entity, col, i, p, edit) {
  const id = `cd-p-${p.name}`;
  const path = `entities.${entity.key}.columns.${col.name}.${p.name}`;
  const now = () => liveColumn(ctx, i)?.[p.name];
  const label = sentence(p.name);
  const text = (show, parse, opts = {}) =>
    field(
      opts.label ?? label,
      id,
      input({
        id,
        size: 'sm',
        type: opts.type,
        value: show(col[p.name]),
        read: () => show(now()),
        placeholder: opts.placeholder,
        path,
        onCommit: (v) => edit((c) => assign(c, p.name, parse(v)), opts.change),
      }),
    );
  const pick = (options, placeholder) =>
    field(
      label,
      id,
      select({
        id,
        size: 'sm',
        value: col[p.name] ?? '',
        placeholder,
        path,
        options,
        onChange: (v) => edit((c) => assign(c, p.name, v)),
      }),
    );
  switch (p.kind) {
    case 'integer':
      return text(shown, intOrUndefined, {
        type: 'number',
        placeholder: shown(p.default),
      });
    case 'choice':
      return pick([
        { value: '', label: `Default (${p.default})` },
        ...asOptions(p.choices),
      ]);
    case 'column':
      return pick(
        asOptions(
          entity.columns.map((c) => c.name).filter((n) => n !== col.name),
        ),
        'Choose a column',
      );
    case 'boolean':
      return switchControl({
        id,
        label,
        hint: p.name === 'keyed'
          ? 'Mix the hashPepper of the Norm config into the digest.'
          : undefined,
        checked: col[p.name] === true,
        path,
        onChange: (on) => edit((c) => assign(c, p.name, on ? true : undefined)),
      });
    case 'values':
      return text(valuesText, parseValues, {
        label: 'Values, separated by commas',
        placeholder: 'a, b, c',
        change: PARAM,
      });
    case 'type':
      return text(shown, (v) => v.trim(), {
        label: `${label} (a TypeScript type)`,
        placeholder: p.example,
      });
    default:
      return codeField(
        id,
        `${label} (code)`,
        now,
        path,
        (v) => edit((c) => assign(c, p.name, v), PARAM),
      );
  }
}

const HALF = new Set(['integer', 'choice', 'column']);

/** What the flags box shows, to tell when it must be built again. */
const flagShape = (col, states) =>
  [col.name, ...states.map((f) => (f.allowed || f.set ? 'on' : f.reason))]
    .join('|');

/** The flags of column `i`: the switches, and what it may not have. */
function flagsOf(ctx, i) {
  const col = liveColumn(ctx, i);
  return flagStates(ctx.catalogue, col, kindOf(live(ctx)))
    .map((f) => ({ ...f, set: col[f.name] !== undefined }))
    .filter((f) =>
      f.name !== 'nullable' &&
      (f.kind === 'boolean' || !(f.allowed || f.set))
    );
}

/** Show the flags of the open row as the design holds them now. */
function patchFlags(ctx, i, box) {
  const col = liveColumn(ctx, i);
  const states = flagsOf(ctx, i);
  if (box.getAttribute('data-shape') !== flagShape(col, states)) {
    keepFocus(box, () => box.replaceWith(flagsBox(ctx, i)));
    return;
  }
  for (const f of states) {
    const node = document.getElementById(`cd-f-${f.name}`);
    if (node !== null) node.checked = col[f.name] === true;
  }
}

/**
 * The flags of column `i`: a switch with what it does for each one it may
 * set, and the catalogue's reason for each one it may not. The search
 * column needs encryption, so without it the two ways to a hash are
 * offered instead.
 */
function flagsBox(ctx, i) {
  const col = liveColumn(ctx, i);
  const states = flagsOf(ctx, i);
  const encryptable = states.some((f) => f.name === 'encrypt' && f.allowed);
  const choice = (f) =>
    f.requires === 'encrypt' && encryptable && !f.allowed && !f.set;
  const refused = states.filter((f) => !f.allowed && !f.set && !choice(f));
  return el(
    'div',
    {
      class: 'nd-flags',
      id: 'cd-flags',
      attrs: { 'data-shape': flagShape(col, states) },
    },
    states.filter((f) => !refused.includes(f)).map((f) =>
      choice(f) ? hashChoice(ctx, i) : switchControl({
        id: `cd-f-${f.name}`,
        label: FLAGS[f.name].label,
        hint: f.allowed ? FLAGS[f.name].help(col.name) : `Refused: ${f.reason}`,
        checked: col[f.name] === true,
        path: `entities.${ctx.entityKey}.columns.${col.name}.${f.name}`,
        onChange: (on) =>
          ctx.commit(
            editColumn(ctx.design, ctx.entityKey, nameOf(ctx, i), (c) => {
              assign(c, f.name, on ? true : undefined);
              if (f.name === 'encrypt' && !on) delete c.hash;
            }),
            { what: 'column-value' },
          ),
      })
    ),
    refused.length === 0 ? null : el(
      'div',
      { class: 'nd-refused' },
      el('p', { class: 'nd-label', text: 'Not on this column' }),
      el(
        'ul',
        {},
        refused.map((f) =>
          el(
            'li',
            { class: 'nd-note' },
            el('b', { text: FLAGS[f.name].label }),
            `: ${f.reason}`,
          )
        ),
      ),
    ),
  );
}

const nameOf = (ctx, i) => liveColumn(ctx, i).name;

/** The two ways to hash a column that is not encrypted, each one step. */
function hashChoice(ctx, i) {
  const way = (label, id, text, onClick) =>
    el(
      'div',
      { class: 'nd-way' },
      button(label, {
        size: 'sm',
        variant: 'outline',
        id,
        attrs: { 'aria-describedby': `${id}-note` },
        onClick,
      }),
      el('p', { class: 'nd-note', id: `${id}-note`, text }),
    );
  return el(
    'div',
    { class: 'nd-choice' },
    el('p', { class: 'nd-choice__title', text: FLAGS.hash.label }),
    el('p', { class: 'nd-note', text: FLAGS.hash.help(nameOf(ctx, i)) }),
    el(
      'div',
      { class: 'nd-ways' },
      el('p', {
        class: 'nd-note',
        text: 'Needs encryption. Pick what you want:',
      }),
      way(
        'Encrypt and add it',
        'cd-hash-encrypt',
        'The value can still be read back.',
        () =>
          ctx.commit(
            encryptWithHash(ctx.design, ctx.entityKey, nameOf(ctx, i)),
            { what: 'column-flags', focus: { id: 'cd-f-hash' } },
          ),
      ),
      way(
        'Store only the hash',
        'cd-hash-only',
        'Changes the type to hash. The value itself cannot be read back.',
        () =>
          ctx.commit(
            setColumnType(
              ctx.design,
              ctx.entityKey,
              nameOf(ctx, i),
              'hash',
              ctx.catalogue,
            ),
            { what: 'column-type', i, focus: { id: `ed-col-${i}-use` } },
          ),
      ),
    ),
  );
}

const FORM_LABELS = {
  value: 'Value',
  bigint: 'Value',
  date: 'Date',
  expression: 'Expression',
  code: 'Code',
};

/** The form a default is written in, '' for none. */
const formOf = (ctx, d) =>
  d === undefined ? '' : ctx.catalogue.defaultForms.find((f) => f in d) ?? '';

/** The picker of a default's form; its value is edited under it. */
function defaultForm(ctx, i, slot, edit) {
  const col = liveColumn(ctx, i);
  const form = formOf(ctx, col[slot]);
  const forms = defaultFormsFor(ctx.catalogue, col);
  if (form !== '' && !forms.includes(form)) forms.unshift(form);
  const id = `cd-${slot}-form`;
  const generated = slot === 'default' &&
    factoryOf(ctx, col.use)?.presetDefault === true;
  return field(
    FLAGS[slot].label,
    id,
    select({
      id,
      size: 'sm',
      value: form,
      path: `entities.${ctx.entityKey}.columns.${col.name}.${slot}`,
      options: [
        { value: '', label: generated ? 'Generated id' : 'None' },
        ...forms.map((f) => ({ value: f, label: FORM_LABELS[f] ?? f })),
      ],
      onChange: (v) =>
        edit(
          (c) =>
            assign(
              c,
              slot,
              v === '' ? undefined : blankDefault(ctx.catalogue, c, v),
            ),
          { what: 'column-detail-form', focus: { id } },
        ),
    }),
  );
}

/** The value of a default, in the form it has; null when there is none. */
function defaultValue(ctx, i, slot, edit) {
  const col = liveColumn(ctx, i);
  const d = col[slot];
  const form = formOf(ctx, d);
  if (form === '') return null;
  const base = `entities.${ctx.entityKey}.columns.${col.name}.${slot}`;
  const id = `cd-${slot}`;
  const kind = factoryOf(ctx, col.use)?.valueKind;
  const values = Array.isArray(col.values) ? col.values : col.values?.bigint;
  const now = () => liveColumn(ctx, i)?.[slot] ?? {};
  const label = `${FLAGS[slot].label} ${
    form === 'expression' ? 'expression' : form === 'code' ? 'code' : 'value'
  }`;
  const set = (fn) => edit(fn, { what: 'column-detail' });
  if ((form === 'value' || form === 'bigint') && Array.isArray(values)) {
    return field(
      label,
      `${id}-${form}`,
      select({
        id: `${id}-${form}`,
        size: 'sm',
        value: String(d[form]),
        placeholder: String(d[form]),
        path: `${base}.${form}`,
        options: asOptions(values.map(String)),
        onChange: (v) =>
          set((c) => (c[slot] = {
            [form]: values.find((x) => String(x) === v) ?? v,
          })),
      }),
    );
  }
  if (form === 'value' && kind === 'boolean') {
    return segmented({
      id: `${id}-value`,
      ariaLabel: label,
      value: String(d.value),
      options: asOptions(['true', 'false']),
      onChange: (v) => set((c) => (c[slot] = { value: v === 'true' })),
    });
  }
  const text = (key, name, show, parse, opts = {}) =>
    field(
      name,
      `${id}-${key}`,
      input({
        id: `${id}-${key}`,
        size: 'sm',
        value: show(d),
        read: () => show(now()),
        placeholder: opts.placeholder,
        path: `${base}.${key}`,
        onCommit: parse,
      }),
    );
  if (form === 'value') {
    return text(
      'value',
      label,
      ({ value }) =>
        value === undefined
          ? ''
          : typeof value === 'string'
          ? value
          : JSON.stringify(value),
      (v) =>
        set((c) => (c[slot] = {
          value: literalFromText(ctx.catalogue, c, v),
        })),
      { placeholder: ctx.catalogue.literalDefaults[kind]?.label },
    );
  }
  if (form === 'expression') {
    return pair(
      field(
        label,
        `${id}-expression`,
        suggestInput({
          id: `${id}-expression`,
          value: shown(d.expression),
          read: () => shown(now().expression),
          ariaLabel: 'Database expressions',
          path: `${base}.expression`,
          suggestions: ctx.catalogue.expressions,
          onCommit: (v) => set((c) => (c[slot].expression = v)),
        }),
      ),
      text(
        'args',
        'Arguments, as JSON',
        (x) => x.args === undefined ? '' : JSON.stringify(x.args),
        (v) => {
          if (v.trim() === '') return set((c) => delete c[slot].args);
          try {
            const args = JSON.parse(v);
            set((c) => (c[slot].args = args));
          } catch (err) {
            ctx.fail(`The arguments are not valid JSON: ${err.message}`);
            return false;
          }
        },
        { placeholder: 'None' },
      ),
    );
  }
  if (form === 'code') {
    return field(
      label,
      `${id}-code`,
      textarea({
        id: `${id}-code`,
        code: true,
        rows: 2,
        value: d.code,
        read: () => shown(now().code),
        path: `${base}.code`,
        onCommit: (v) => set((c) => (c[slot] = { code: v })),
      }),
    );
  }
  return text(
    form,
    label,
    (x) => shown(x[form]),
    (v) => set((c) => (c[slot] = { [form]: v.trim() })),
  );
}

/** Ask before `node` removes column `name` when more changes with it. */
function askToRemove(ctx, node, name) {
  const uses = usesOf(ctx.design, ctx.entityKey, name);
  if (uses.length === 0) return node.removeAttribute('data-confirm');
  node.setAttribute(
    'data-confirm',
    `Remove column ${name}? It also changes ${
      new Intl.ListFormat('en').format(uses)
    }.`,
  );
}

/**
 * Column `from` is now `to`. When the saved file knows it by its old name, a
 * migration sees a column to drop, data and all, unless `renamedFrom` says
 * otherwise.
 */
function keepColumnData(ctx, i, from, to) {
  const entity = live(ctx);
  // By the name in the database: that one stays when the key changes.
  const saved = ctx.saved?.entities.find((e) => e.name === entity.name);
  const known = (name) => saved?.columns.some((c) => c.name === name);
  const id = (name) => `${entity.name}.${name}`;
  const origin = known(from) ? from : ctx.origins.get(id(from));
  if (origin === undefined || origin === to) return;
  // An undo brought that column back: this is another one.
  if (entity.columns.some((c) => c.name === origin)) return;
  ctx.origins.set(id(to), origin);
  if (kindOf(entity) !== 'TABLE' || known(to)) return;
  if (entity.columns[i].renamedFrom !== undefined) return;
  ctx.suggest(
    `If a database has this table, its next migration would drop column ${origin} and its data.`,
    'Rename it instead',
    () => {
      // It may have been renamed again since.
      const now = ctx.design.entities.find((e) => e.name === entity.name);
      const column = now?.columns.find((c) =>
        c.name === to || ctx.origins.get(id(c.name)) === origin
      );
      if (column === undefined) return;
      ctx.commit(
        editColumn(
          ctx.design,
          now.key,
          column.name,
          (c) => (c.renamedFrom = origin),
        ),
        { what: 'column-flags' },
      );
    },
  );
}

/** The same for the table's name in the database. */
function keepTableData(ctx, from) {
  const key = ctx.entityKey;
  const known = (ctx.saved?.entities ?? []).some((e) => e.name === from);
  const { type = 'TABLE', renamedFrom } = live(ctx);
  if (!known || type !== 'TABLE' || renamedFrom !== undefined) return;
  ctx.suggest(
    `If a database has ${from}, its next migration would drop it and its data.`,
    'Rename it instead',
    () =>
      ctx.commit(
        editEntity(ctx.design, key, (e) => (e.renamedFrom = from)),
        { what: 'options' },
      ),
  );
}

/**
 * No migration moves a column. Said once per table, and only for one the
 * saved file has: a database may have it too.
 */
function sayOrderStays(ctx) {
  const { name, type = 'TABLE' } = live(ctx);
  if (type !== 'TABLE' || ctx.orderSaid.has(name)) return;
  if (!ctx.saved?.entities.some((e) => e.name === name)) return;
  ctx.orderSaid.add(name);
  ctx.warn(
    `If a database already has table ${name}, its columns stay in the order they have there. The new order is used in the generated code.`,
  );
}

/** Parts of a column that are offered until it has them. */
const COLUMN_EXTRAS = [
  'defaultOnUpdate',
  'guard',
  'beforeWrite',
  'afterRead',
  'comment',
  'renamedFrom',
];

/** Everything about column `i` its row does not show. */
function columnDetail(ctx, entity, i) {
  const col = entity.columns[i];
  const base = `entities.${entity.key}.columns.${col.name}`;
  const edit = (fn, change = { what: 'column-value' }) =>
    ctx.commit(
      editColumn(ctx.design, ctx.entityKey, nameOf(ctx, i), fn),
      change,
    );
  const states = Object.fromEntries(
    flagStates(ctx.catalogue, col, kindOf(entity)).map((f) => [f.name, f]),
  );
  const params = factoryOf(ctx, col.use)?.params ?? [];
  const fields = (half) =>
    params.filter((p) => HALF.has(p.kind) === half)
      .map((p) => paramField(ctx, entity, col, i, p, edit));
  const short = fields(true);
  const long = fields(false);
  const byDefault = states.default.allowed || col.default !== undefined
    ? [defaultForm(ctx, i, 'default', edit)]
    : [];
  // The default shares a line with the short params, but never stands
  // apart from its own value.
  const rows = long.length === 0
    ? [[...short, ...byDefault]]
    : [short, byDefault];
  const extra = (flag) => {
    if (flag === 'defaultOnUpdate') {
      return [
        pair(defaultForm(ctx, i, flag, edit)),
        defaultValue(ctx, i, flag, edit),
      ];
    }
    if (states[flag].kind === 'code') {
      return [
        codeField(
          `cd-${flag}`,
          `${FLAGS[flag].label} (code)`,
          () => liveColumn(ctx, i)?.[flag],
          `${base}.${flag}`,
          (v) => edit((c) => assign(c, flag, v), { what: 'column-detail' }),
        ),
      ];
    }
    return [field(
      FLAGS[flag].label,
      `cd-${flag}`,
      input({
        id: `cd-${flag}`,
        size: 'sm',
        value: col[flag] ?? '',
        read: () => shown(liveColumn(ctx, i)?.[flag]),
        placeholder: flag === 'renamedFrom'
          ? 'The previous column name'
          : undefined,
        path: `${base}.${flag}`,
        onCommit: (v) =>
          edit((c) => assign(c, flag, v.trim()), { what: 'column-detail' }),
      }),
    )];
  };
  const shows = (flag) =>
    col[flag] !== undefined ||
    (states[flag].allowed && ctx.revealed.has(`column:${flag}`));
  const last = entity.columns.length - 1;
  const remove = button('Remove column', {
    size: 'sm',
    variant: 'ghost',
    icon: 'trash',
    id: 'cd-remove',
    attrs: { 'data-confirm-label': 'Remove', 'data-confirm-tone': 'danger' },
    onClick: () => {
      const name = nameOf(ctx, i);
      ctx.column = undefined;
      ctx.commit(removeColumn(ctx.design, ctx.entityKey, name), {
        what: 'columns',
        focus: {
          id: last > 0
            ? `ed-col-${Math.min(i, last - 1)}-name`
            : 'ed-add-column',
        },
      });
    },
  });
  askToRemove(ctx, remove, col.name);
  return el(
    'div',
    {
      class: 'nd-col__detail',
      id: `ed-col-${i}-detail`,
      attrs: { role: 'group', 'aria-label': 'Column details' },
    },
    remove,
    params.some((p) => p.name === 'algorithm')
      ? el('p', {
        class: 'nd-note',
        text:
          'Only a digest is stored. The original value cannot be read back.',
      })
      : null,
    rows[0].length > 0 ? pair(...rows[0]) : null,
    long,
    rows[1]?.length > 0 ? pair(...rows[1]) : null,
    defaultValue(ctx, i, 'default', edit),
    flagsBox(ctx, i),
    COLUMN_EXTRAS.filter(shows).flatMap(extra),
    el(
      'div',
      { class: 'nd-offers' },
      COLUMN_EXTRAS.filter((f) => states[f].allowed && !shows(f)).map((f) =>
        offer(
          FLAGS[f].label,
          `cd-add-${f}`,
          () =>
            reveal(
              ctx,
              `column:${f}`,
              () => rebuildDetail(ctx),
              f === 'defaultOnUpdate' ? `cd-${f}-form` : `cd-${f}`,
            ),
          'ghost',
        )
      ),
    ),
  );
}

// --------------------------------------------------------- keys, relations

const headSection = (ctx, entity) =>
  el(
    'div',
    { class: 'nd-ins__title' },
    el('h2', { class: 'text-truncate', text: entity.key }),
    badge(kindOf(entity).toLowerCase()),
    el(
      'span',
      { class: 'nd-ins__actions' },
      ctx.windowActions(),
      menu({
        id: 'ed-menu',
        label: 'More actions',
        icon: 'more',
        items: [{
          id: 'ed-delete',
          label: `Delete ${entity.key}…`,
          icon: 'trash',
          danger: true,
          attrs: {
            'data-confirm':
              `Delete ${entity.key}, the foreign keys that target it and its place in the diagram?`,
            'data-confirm-label': 'Delete',
            'data-confirm-tone': 'danger',
          },
          onClick: () =>
            ctx.commit(removeEntity(ctx.design, ctx.entityKey), {
              what: 'entity',
              select: null,
              focus: { id: 'nd-add-table' },
            }),
        }],
      }),
      ctx.closeAction(),
    ),
  );

function relationBlock(ctx, entity, fk, i) {
  const table = kindOf(entity) === 'TABLE';
  const base = `entities.${entity.key}.fk.${fk.alias}`;
  const id = `ed-fk-${i}`;
  const target = findEntity(ctx.design, fk.model);
  const liveFk = () => live(ctx)?.fk?.[i];
  const edit = (fn, change = { what: 'key-value' }) =>
    ctx.commit(editLive(ctx, (e) => fn(e.fk[i], e)), change);
  const pairs = () => Object.entries(liveFk()?.on ?? {});
  const setPairs = (next, change) =>
    edit((f) => (f.on = Object.fromEntries(next)), change);
  const pairCount = Object.keys(fk.on ?? {}).length;
  const pick = (k, label, options, none) =>
    field(
      label,
      `${id}-${k}`,
      select({
        id: `${id}-${k}`,
        size: 'sm',
        value: fk[k] ?? '',
        path: `${base}.${k}`,
        options: [{ value: '', label: `Default (${none})` }, ...options],
        onChange: (v) => edit((f) => assign(f, k, v)),
      }),
    );
  const actions = asOptions(ctx.catalogue.fkActions);
  const flag = (k, label, hint) =>
    switchControl({
      id: `${id}-${k}`,
      label,
      hint,
      checked: fk[k] === true,
      path: `${base}.${k}`,
      onChange: (on) => edit((f) => assign(f, k, on ? true : undefined)),
    });
  const open = `relation:${fk.alias}`;
  const pairsText = Object.entries(fk.on ?? {}).map(([l, r]) =>
    `${l} → ${fk.model}.${r}`
  ).join(', ');
  const more = collapsible(
    {
      id: `${id}-more`,
      title: 'Columns and options',
      open: ctx.revealed.has(open),
    },
    field(
      'Target',
      `${id}-model`,
      select({
        id: `${id}-model`,
        size: 'sm',
        value: fk.model,
        placeholder: fk.model,
        path: `${base}.model`,
        options: asOptions(
          ctx.design.entities.filter((e) => kindOf(e) !== 'QUERY')
            .map((e) => e.key),
        ),
        onChange: (v) =>
          edit((f) => (f.model = v), {
            what: 'keys',
            focus: { id: `${id}-model` },
          }),
      }),
    ),
    el(
      'div',
      { class: 'nd-pairs' },
      Object.entries(fk.on ?? {}).map(([local, remote], p) =>
        el(
          'div',
          { class: 'nd-pair' },
          select({
            id: `${id}-pair-${p}-local`,
            size: 'sm',
            value: local,
            placeholder: local,
            ariaLabel: `Column of ${entity.key}, pair ${p + 1}`,
            path: `${base}.on`,
            options: asOptions(entity.columns.map((c) => c.name)),
            onChange: (v) =>
              setPairs(pairs().map((x, q) => (q === p ? [v, x[1]] : x)), {
                what: 'keys',
                focus: { id: `${id}-pair-${p}-local` },
              }),
          }),
          icon('arrowRight', 14),
          select({
            id: `${id}-pair-${p}-remote`,
            size: 'sm',
            value: remote,
            placeholder: remote,
            ariaLabel: `Column of ${fk.model}, pair ${p + 1}`,
            options: asOptions(target?.columns.map((c) => c.name) ?? []),
            onChange: (v) =>
              setPairs(pairs().map((x, q) => (q === p ? [x[0], v] : x)), {
                what: 'keys',
                focus: { id: `${id}-pair-${p}-remote` },
              }),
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
      offer(
        'Add pair',
        `${id}-pair-add`,
        () => {
          const now = pairs();
          const taken = new Set(now.map(([l]) => l));
          const local = live(ctx).columns.find((c) => !taken.has(c.name))
            ?.name;
          if (local === undefined) {
            return ctx.fail('Every column is already paired');
          }
          setPairs([...now, [
            local,
            target?.pk?.[0] ?? target?.columns[0]?.name ?? '',
          ]], {
            what: 'keys',
            focus: { id: `${id}-pair-${now.length}-local` },
          });
        },
        'ghost',
      ),
    ),
    pair(
      table ? pick('onUpdate', 'When updated', actions, 'no action') : null,
      pick(
        'reverseCardinality',
        `${entity.key} per ${fk.model}`,
        [
          { value: 'hasOne', label: 'One' },
          { value: 'hasMany', label: 'Many' },
        ],
        // norm's rule: one when the pairs use the whole primary key.
        [...(entity.pk ?? [])].sort().join() ===
            Object.keys(fk.on ?? {}).sort().join()
          ? 'one'
          : 'many',
      ),
    ),
    flag(
      'project',
      'Load with every read',
      `Reading ${entity.key} brings its ${fk.model} row along.`,
    ),
    flag(
      'reverseProject',
      `Load with every read of ${fk.model}`,
      'Only when there is at most one row per target.',
    ),
    flag('nullSafe', 'Match NULL to NULL', 'A NULL key finds a NULL target.'),
  );
  more.addEventListener('toggle', () => {
    const key = `relation:${liveFk()?.alias}`;
    if (more.open) ctx.revealed.add(key);
    else ctx.revealed.delete(key);
  });
  return el(
    'div',
    { class: 'nd-item' },
    el(
      'div',
      { class: 'nd-item__head' },
      quietName({
        id: `${id}-alias`,
        value: fk.alias,
        read: () => liveFk()?.alias ?? '',
        ariaLabel: `Name of relation ${i + 1}`,
        path: base,
        onCommit: (v) => {
          const to = v.trim();
          const from = liveFk().alias;
          if (to === '' || to === from) return;
          if (live(ctx).fk.some((f) => f.alias === to)) {
            ctx.fail(`${ctx.entityKey} already has a relation named ${to}`);
            return false;
          }
          if (ctx.revealed.delete(`relation:${from}`)) {
            ctx.revealed.add(`relation:${to}`);
          }
          const at = `entities.${ctx.entityKey}.fk.`;
          edit((f) => (f.alias = to), {
            what: 'key-name',
            rename: [at + from, at + to],
          });
          relabel(
            document.getElementById(`${id}-remove`),
            `Remove relation ${to}`,
          );
        },
      }),
      el('span', {
        class: 'nd-item__text',
        text: pairsText,
        title: pairsText,
      }),
      button(`Remove relation ${fk.alias}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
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
    pair(
      table ? pick('onDelete', 'When deleted', actions, 'no action') : null,
      field(
        `Name on ${fk.model}`,
        `${id}-reverseAs`,
        input({
          id: `${id}-reverseAs`,
          size: 'sm',
          value: fk.reverseAs ?? '',
          read: () => shown(liveFk()?.reverseAs),
          placeholder: entity.key,
          path: `${base}.reverseAs`,
          onCommit: (v) => edit((f) => assign(f, 'reverseAs', v.trim())),
        }),
      ),
    ),
    more,
  );
}

/** A name edited in place: text until it is hovered or focused. */
function quietName(opts) {
  const node = input({ ...opts, size: 'sm' });
  node.classList.add('nd-quiet');
  return node;
}

function indexBlocks(ctx, entity, list) {
  const noun = list === 'index' ? 'index' : 'unique key';
  const edit = (fn, change) => ctx.commit(editLive(ctx, fn), change);
  const count = entity[list]?.length ?? 0;
  return (entity[list] ?? []).map((idx, i) => {
    const id = `ed-${list}-${i}`;
    const label = `${noun} ${i + 1}`;
    const base = `entities.${entity.key}.${list}.${idx.name}`;
    return el(
      'div',
      { class: 'nd-item' },
      el(
        'div',
        { class: 'nd-item__head' },
        quietName({
          id: `${id}-name`,
          value: idx.name,
          read: () => live(ctx)?.[list]?.[i]?.name ?? '',
          ariaLabel: `Name of ${label}`,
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
        badge(list),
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
      orderedColumns({
        id: `${id}-cols`,
        label,
        list: idx.columns,
        choices: keyColumnChoices(entity),
        path: `${base}.columns`,
        onChange: (next, focus) =>
          edit((e) => (e[list][i].columns = next), { what: 'keys', focus }),
      }),
    );
  });
}

function keysSection(ctx, entity) {
  const kind = kindOf(entity);
  if (kind === 'QUERY') {
    return el('p', {
      class: 'nd-note',
      text: 'A query has no keys and no relations.',
    });
  }
  const base = `entities.${entity.key}`;
  const fks = entity.fk ?? [];
  const add = (list, label) =>
    offer(
      label,
      `ed-${list}-add`,
      () =>
        ctx.commit(addIndex(ctx.design, ctx.entityKey, list), {
          what: 'keys',
          focus: {
            id: `ed-${list}-${live(ctx)[list]?.length ?? 0}-name`,
            select: true,
          },
        }),
    );
  return el(
    'div',
    { class: 'nd-secs' },
    kind === 'TABLE'
      ? section(
        'Primary key',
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
      )
      : null,
    section(
      'Relations',
      fks.map((fk, i) => relationBlock(ctx, entity, fk, i)),
      select({
        id: 'ed-fk-add',
        size: 'sm',
        fit: true,
        placeholder: 'Add a relation to…',
        ariaLabel: 'Add a relation to an entity',
        path: `${base}.fk`,
        options: asOptions(
          ctx.design.entities.filter((e) => kindOf(e) !== 'QUERY')
            .map((e) => e.key),
        ),
        onChange: (v) => {
          const n = live(ctx).fk?.length ?? 0;
          const next = addForeignKey(ctx.design, ctx.entityKey, v);
          const { alias } = findEntity(next, ctx.entityKey).fk[n];
          ctx.revealed.add(`relation:${alias}`);
          ctx.commit(next, {
            what: 'keys',
            focus: { id: `ed-fk-${n}-pair-0-local` },
          });
        },
      }),
    ),
    kind === 'TABLE'
      ? section(
        'Indexes and unique keys',
        indexBlocks(ctx, entity, 'index'),
        indexBlocks(ctx, entity, 'unique'),
        el(
          'div',
          { class: 'nd-offers' },
          add('index', 'Add index'),
          add('unique', 'Add unique key'),
        ),
      )
      : null,
  );
}

// ---------------------------------------------------------------- settings

const KINDS = { TABLE: 'Table', VIEW: 'View', QUERY: 'Query' };

function generalSection(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const read = (k) => () => shown(live(ctx)?.[k]);
  const set = (k, what) => (v) =>
    ctx.commit(editLive(ctx, (e) => assign(e, k, v.trim())), { what });
  const keyInput = input({
    id: 'ed-key',
    size: 'sm',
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
        ctx.fail(`${to} already exists`);
        return false;
      }
      ctx.commit(renameEntity(ctx.design, from, to), {
        what: 'entity-key',
        select: to,
        rename: [`entities.${from}`, `entities.${to}`],
      });
      // A new table's name follows (renameEntity): show it beside the key.
      const name = document.getElementById('ed-name');
      if (name !== null) name.value = live(ctx).name;
    },
  });
  keyInput.maxLength = ctx.catalogue.maxKeyLength;
  return el(
    'div',
    { class: 'nd-fields' },
    pair(
      field('Name in code', 'ed-key', keyInput),
      field(
        kind === 'QUERY' ? 'Name' : `${KINDS[kind]} name`,
        'ed-name',
        input({
          id: 'ed-name',
          size: 'sm',
          value: entity.name,
          read: read('name'),
          path: `${base}.name`,
          onCommit: (v) => {
            const from = live(ctx).name;
            set('name', 'entity-name')(v);
            if (live(ctx).name !== from) keepTableData(ctx, from);
          },
        }),
      ),
      kind === 'QUERY' ? null : field(
        'Database schema',
        'ed-dbschema',
        suggestInput({
          id: 'ed-dbschema',
          value: entity.dbSchema ?? '',
          read: read('dbSchema'),
          placeholder: 'Default',
          ariaLabel: 'Schemas in use',
          path: `${base}.dbSchema`,
          suggestions: schemasOf(ctx.design),
          onCommit: set('dbSchema', 'entity-schema'),
        }),
      ),
      field(
        'Kind',
        'ed-type',
        select({
          id: 'ed-type',
          size: 'sm',
          value: kind,
          path: `${base}.type`,
          options: ctx.catalogue.entityTypes.map((t) => ({
            value: t,
            label: KINDS[t] ?? t,
          })),
          onChange: (v) => {
            const before = live(ctx);
            const next = setEntityType(ctx.design, ctx.entityKey, v);
            const gone = droppedKeys(before, findEntity(next, ctx.entityKey));
            ctx.commit(next, {
              what: 'entity-type',
              focus: { id: 'ed-type' },
            });
            if (gone.length > 0) {
              ctx.note(
                `${ctx.entityKey} is a ${
                  (KINDS[v] ?? v).toLowerCase()
                } now. Removed: ${gone.join(', ')}.`,
              );
            }
          },
        }),
      ),
    ),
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
  );
}

const FIELD = { what: 'entity-field' };

function timeColumnFields(ctx, entity, k) {
  return pair(...TIME_COLUMNS.map((t) =>
    field(
      sentence(t),
      `ed-${k}-${t}`,
      input({
        id: `ed-${k}-${t}`,
        size: 'sm',
        value: entity[k][t] ?? '',
        read: () => shown(live(ctx)?.[k]?.[t]),
        placeholder: 'Default',
        path: `entities.${entity.key}.${k}.${t}`,
        onCommit: (v) =>
          ctx.commit(editLive(ctx, (e) => assign(e[k], t, v.trim())), FIELD),
      }),
    )
  ));
}

/** The AuditPK: a column without a name. */
function auditPkFields(ctx, entity) {
  const pk = entity.audit.AuditPK;
  const base = `entities.${entity.key}.audit.AuditPK`;
  const edit = (fn, change = FIELD) =>
    ctx.commit(editLive(ctx, (e) => fn(e.audit.AuditPK, e)), change);
  const params = (factoryOf(ctx, pk.use)?.params ?? []).filter((p) =>
    ['integer', 'choice', 'boolean'].includes(p.kind)
  );
  return pair(
    field(
      'Its type',
      'ed-auditpk-use',
      select({
        id: 'ed-auditpk-use',
        size: 'sm',
        value: pk.use,
        placeholder: pk.use,
        path: `${base}.use`,
        options: typeGroups(ctx.catalogue).flatMap(({ label, names }) =>
          names.map((n) => ({ value: n, label: n, group: label }))
        ),
        onChange: (v) =>
          edit((c) => {
            for (const k of Object.keys(c)) delete c[k];
            c.use = v;
            for (const p of factoryOf(ctx, v).params) {
              if (p.required) c[p.name] = exampleOf(p);
            }
          }, { what: 'options', focus: { id: 'ed-auditpk-use' } }),
      }),
    ),
    ...params.map((p) => {
      const id = `ed-auditpk-${p.name}`;
      const path = `${base}.${p.name}`;
      if (p.kind === 'boolean') {
        return switchControl({
          id,
          label: sentence(p.name),
          checked: pk[p.name] === true,
          path,
          onChange: (on) =>
            edit((c) => assign(c, p.name, on ? true : undefined)),
        });
      }
      return field(
        sentence(p.name),
        id,
        p.kind === 'choice'
          ? select({
            id,
            size: 'sm',
            value: pk[p.name] ?? '',
            path,
            options: [
              { value: '', label: `Default (${p.default})` },
              ...asOptions(p.choices),
            ],
            onChange: (v) => edit((c) => assign(c, p.name, v)),
          })
          : input({
            id,
            type: 'number',
            size: 'sm',
            value: shown(pk[p.name]),
            read: () => shown(live(ctx)?.audit?.AuditPK?.[p.name]),
            placeholder: shown(p.default),
            path,
            onCommit: (v) => edit((c) => assign(c, p.name, intOrUndefined(v))),
          }),
      );
    }),
  );
}

const isCodeQuery = (query) =>
  typeof query === 'object' && query !== null &&
  Object.keys(query).length === 1 && 'code' in query;

const queryText = (query) =>
  isCodeQuery(query) ? query.code : JSON.stringify(query ?? {}, null, 2);

const minutesOf = (cache) => typeof cache === 'number' ? cache : cache?.minutes;
const slidingOf = (cache) =>
  typeof cache === 'object' && cache.sliding === true;

const SLIDING_HINT = (minutes) =>
  minutes === undefined
    ? 'Set the minutes first.'
    : 'Each read starts the minutes again.';

function querySection(ctx, entity) {
  const base = `entities.${entity.key}`;
  const edit = (fn, change = FIELD) => ctx.commit(editLive(ctx, fn), change);
  return section(
    'Query',
    segmented({
      id: 'ed-query-form',
      ariaLabel: 'Query form',
      value: isCodeQuery(entity.query) ? 'code' : 'json',
      options: [
        { value: 'json', label: 'OQL as JSON' },
        { value: 'code', label: 'Code' },
      ],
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
      rows: 10,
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
          ctx.fail(`The query is not valid JSON: ${err.message}`);
          return false;
        }
      },
    }),
    kindOf(entity) === 'VIEW'
      ? switchControl({
        id: 'ed-materialized',
        label: 'Materialized',
        hint: 'Stored by the database where it can do that.',
        checked: entity.materialized === true,
        path: `${base}.materialized`,
        onChange: (on) =>
          edit((e) => assign(e, 'materialized', on ? true : undefined)),
      })
      : null,
  );
}

/**
 * The options an entity may have. One it has, or that was asked for, is a
 * section that can be removed; the others are offered in a row of buttons.
 * `initial(entity)` is what asking for it puts in the design (absent: only
 * its empty field shows); `focus` names the control to go to.
 */
function entityOptions(ctx, entity) {
  const kind = kindOf(entity);
  const base = `entities.${entity.key}`;
  const edit = (fn, change = FIELD) => ctx.commit(editLive(ctx, fn), change);
  const names = entity.columns.map((c) => c.name);
  const table = kind === 'TABLE';
  const pickList = (k) => ({
    key: k,
    title: `Columns on ${k}`,
    label: `Columns on ${k}`,
    note: `Only these columns may be set on ${k}.`,
    initial: () => [...names],
    focus: `ed-${k}-0-remove`,
    body: () => [
      orderedColumns({
        id: `ed-${k}`,
        label: `the ${k} list`,
        list: entity[k],
        choices: names,
        path: `${base}.${k}`,
        onChange: (next, focus) =>
          edit((e) => (e[k] = next), { what: 'options', focus }),
      }),
    ],
  });
  return [
    {
      key: 'cache',
      title: 'Read cache',
      focus: 'ed-cache',
      body: () => [
        pair(field(
          'Minutes',
          'ed-cache',
          input({
            id: 'ed-cache',
            type: 'number',
            size: 'sm',
            value: shown(minutesOf(entity.cache)),
            read: () => shown(minutesOf(live(ctx)?.cache)),
            placeholder: 'No cache',
            path: `${base}.cache`,
            onCommit: (v) => {
              const minutes = intOrUndefined(v);
              edit((e) =>
                assign(
                  e,
                  'cache',
                  minutes !== undefined && slidingOf(e.cache)
                    ? { minutes, sliding: true }
                    : minutes,
                )
              );
              // The switch under it follows, in place.
              const sliding = document.getElementById('ed-cache-sliding');
              sliding.disabled = minutes === undefined;
              sliding.checked = slidingOf(live(ctx).cache);
              document.getElementById('ed-cache-sliding-switch-hint')
                .textContent = SLIDING_HINT(minutes);
            },
          }),
        )),
        switchControl({
          id: 'ed-cache-sliding',
          label: 'Sliding',
          hint: SLIDING_HINT(minutesOf(entity.cache)),
          checked: slidingOf(entity.cache),
          disabled: minutesOf(entity.cache) === undefined,
          path: `${base}.cache.sliding`,
          onChange: (on) =>
            edit((e) => {
              const minutes = minutesOf(e.cache);
              e.cache = on ? { minutes, sliding: true } : minutes;
            }),
        }),
      ],
    },
    {
      key: 'defaultPageSize',
      title: 'Page size',
      focus: 'ed-pagesize',
      body: () => [
        pair(field(
          'Rows per read without a limit',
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
        )),
      ],
    },
    table && {
      key: 'audit',
      title: 'Audit',
      note: 'Every write is also kept in a read-only copy.',
      initial: () => ({ name: `${ctx.entityKey}Audit` }),
      focus: 'ed-audit-name',
      body: () => [
        field(
          'Name of the copy',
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
          label: 'Own key column',
          hint: 'Choose the type of the key each kept row gets.',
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
        entity.audit.AuditPK === undefined ? null : auditPkFields(ctx, entity),
      ],
    },
    table && {
      key: 'temporal',
      title: 'Temporal',
      note: 'Rows are never changed: an insert replaces the current version.',
      initial: () => ({ key: names.slice(0, 1) }),
      focus: names.length > 1
        ? 'ed-temporal-key-add'
        : 'ed-temporal-key-0-remove',
      body: () => [
        el('p', { class: 'nd-label', text: 'Key' }),
        orderedColumns({
          id: 'ed-temporal-key',
          label: 'the temporal key',
          list: entity.temporal.key ?? [],
          choices: names,
          path: `${base}.temporal.key`,
          onChange: (next, focus) =>
            edit((e) => (e.temporal.key = next), { what: 'options', focus }),
        }),
        timeColumnFields(ctx, entity, 'temporal'),
        switchControl({
          id: 'ed-temporal-replace',
          label: 'Replace scheduled versions',
          hint: 'An insert may take the place of a version that starts later.',
          checked: entity.temporal.replaceScheduled === true,
          path: `${base}.temporal.replaceScheduled`,
          onChange: (on) =>
            edit((e) =>
              assign(e.temporal, 'replaceScheduled', on ? true : undefined)
            ),
        }),
      ],
    },
    table && pickList('insert'),
    table && pickList('update'),
    {
      key: 'hooks',
      title: 'Hooks',
      focus: `ed-hook-add-${HOOKS[kind][0]}`,
      body: () => {
        const set = (h) =>
          entity.hooks?.[h] !== undefined || ctx.revealed.has(`hook:${h}`);
        return [
          ...HOOKS[kind].filter(set).map((h) =>
            codeField(
              `ed-hook-${h}`,
              `${sentence(h)} (code)`,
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
          el(
            'div',
            { class: 'nd-offers' },
            HOOKS[kind].filter((h) => !set(h)).map((h) =>
              offer(
                sentence(h),
                `ed-hook-add-${h}`,
                () =>
                  reveal(
                    ctx,
                    `hook:${h}`,
                    () => rebuildSection(ctx, 'options'),
                    `ed-hook-${h}`,
                  ),
                'ghost',
              )
            ),
          ),
        ];
      },
    },
    {
      key: 'imports',
      title: 'Imports',
      note: 'What the code snippets of this entity use.',
      initial: () => [{ from: '', names: [] }],
      focus: 'ed-import-0-from',
      body: () => [
        ...entity.imports.map((_, i) => importRow(ctx, entity, i)),
        offer(
          'Add import',
          'ed-import-add',
          () =>
            edit((e) => e.imports.push({ from: '', names: [] }), {
              what: 'options',
              focus: { id: `ed-import-${entity.imports.length}-from` },
            }),
          'ghost',
        ),
      ],
    },
    table && {
      key: 'renamedFrom',
      title: 'Renamed from',
      note:
        'The next migration renames that table instead of making a new one.',
      focus: 'ed-renamed',
      body: () => [
        field(
          'Previous table name',
          'ed-renamed',
          input({
            id: 'ed-renamed',
            size: 'sm',
            value: entity.renamedFrom ?? '',
            read: () => shown(live(ctx)?.renamedFrom),
            path: `${base}.renamedFrom`,
            onCommit: (v) => edit((e) => assign(e, 'renamedFrom', v.trim())),
          }),
        ),
      ],
    },
  ].filter(Boolean);
}

function optionsSection(ctx, entity) {
  const options = entityOptions(ctx, entity);
  const shows = (o) => entity[o.key] !== undefined || ctx.revealed.has(o.key);
  const remove = (o) =>
    button(`Remove ${o.title.toLowerCase()}`, {
      variant: 'ghost',
      size: 'sm',
      iconOnly: true,
      icon: 'trash',
      id: `ed-opt-${o.key}-remove`,
      onClick: () => {
        ctx.revealed.delete(o.key);
        const focus = { id: `ed-opt-${o.key}` };
        if (live(ctx)[o.key] === undefined) {
          rebuildSection(ctx, 'options');
          document.getElementById(focus.id)?.focus();
          return;
        }
        ctx.commit(editLive(ctx, (e) => delete e[o.key]), {
          what: 'options',
          focus,
        });
      },
    });
  const add = (o) =>
    offer(o.title, `ed-opt-${o.key}`, () => {
      if (o.initial === undefined) {
        reveal(ctx, o.key, () => rebuildSection(ctx, 'options'), o.focus);
      } else {
        ctx.commit(editLive(ctx, (e) => (e[o.key] = o.initial())), {
          what: 'options',
          focus: { id: o.focus },
        });
      }
    });
  const rest = options.filter((o) => !shows(o));
  return el(
    'div',
    { class: 'nd-secs' },
    kindOf(entity) === 'TABLE' ? null : querySection(ctx, entity),
    options.filter(shows).map((o) =>
      el(
        'section',
        { class: 'nd-sec', attrs: { 'data-option': o.key } },
        el(
          'div',
          { class: 'nd-sec__head' },
          el('h3', { class: 'nd-sec__title', text: o.title }),
          remove(o),
        ),
        o.note ? el('p', { class: 'nd-note', text: o.note }) : null,
        o.body(),
      )
    ),
    rest.length === 0
      ? null
      : section('More', el('div', { class: 'nd-offers' }, rest.map(add))),
  );
}

function importRow(ctx, entity, i) {
  const id = `ed-import-${i}`;
  const imp = entity.imports[i];
  const last = entity.imports.length - 1;
  const edit = (fn) =>
    ctx.commit(editLive(ctx, (e) => fn(e.imports[i], e)), FIELD);
  const text = (k, label, show, onValue, placeholder) =>
    field(
      label,
      `${id}-${k}`,
      input({
        id: `${id}-${k}`,
        size: 'sm',
        value: show(imp),
        read: () => show(live(ctx)?.imports?.[i] ?? {}),
        placeholder,
        path: `entities.${entity.key}.imports`,
        onCommit: (v) => edit((m) => onValue(m, v.trim())),
      }),
    );
  return el(
    'div',
    { class: 'nd-item' },
    pair(
      text(
        'from',
        'From',
        (m) => shown(m.from),
        (m, v) => (m.from = v),
        './helpers.ts',
      ),
      text(
        'names',
        'Names',
        (m) => (m.names ?? []).join(', '),
        (m, v) =>
          assign(
            m,
            'names',
            v === ''
              ? undefined
              : v.split(',').map((s) => s.trim()).filter(Boolean),
          ),
        'a, b',
      ),
      text(
        'default',
        'Default import as',
        (m) => shown(m.default),
        (m, v) => assign(m, 'default', v),
      ),
      text(
        'namespace',
        'Everything as',
        (m) => shown(m.namespace),
        (m, v) => assign(m, 'namespace', v),
      ),
    ),
    el(
      'div',
      { class: 'nd-item__head' },
      switchControl({
        id: `${id}-typeOnly`,
        label: 'Types only',
        checked: imp.typeOnly === true,
        onChange: (on) =>
          edit((m) => assign(m, 'typeOnly', on ? true : undefined)),
      }),
      button(`Remove import ${i + 1}`, {
        variant: 'ghost',
        size: 'sm',
        iconOnly: true,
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
                id: last > 0
                  ? `ed-import-${Math.min(i, last - 1)}-remove`
                  : 'ed-opt-imports',
              },
            },
          ),
      }),
    ),
  );
}

// --------------------------------------------------------------- the whole

const BUILDERS = {
  head: headSection,
  columns: columnsSection,
  keys: keysSection,
  general: generalSection,
  options: optionsSection,
};

/** Where each section goes: the element ids of index.html. */
const PLACES = {
  'nd-ins-head': ['head'],
  'panel-columns': ['columns'],
  'panel-keys': ['keys'],
  'panel-settings': ['general', 'options'],
};

function buildSection(ctx, entity, name) {
  const node = BUILDERS[name](ctx, entity);
  node.setAttribute('data-section', name);
  return node;
}

/**
 * Show `ctx.entityKey` in the inspector. `ctx`: `design`, `catalogue`,
 * `entityKey` (read when a control acts), `column` (the open column's
 * name, set here), `revealed` (names of empty parts asked for),
 * `commit(design, change)`, `fail(message)`, `note(message)`, and
 * `windowActions()` and `closeAction()`, the header's own buttons.
 */
export function renderInspector(ctx) {
  const entity = live(ctx);
  for (const [id, sections] of Object.entries(PLACES)) {
    const place = document.getElementById(id);
    keepFocus(place, () =>
      place.replaceChildren(
        ...(entity === undefined
          ? []
          : sections.map((s) => buildSection(ctx, entity, s))),
      ));
  }
}

/** Rebuild section `name` in place; the control with focus in it keeps it. */
export function rebuildSection(ctx, name) {
  const entity = live(ctx);
  const old = document.querySelector(`[data-section="${name}"]`);
  if (entity === undefined || old === null) return;
  const fresh = buildSection(ctx, entity, name);
  keepFocus(old, () => old.replaceWith(fresh));
}

/** Rebuild column row `i` in place (its new type reshaped it). */
export function rebuildRow(ctx, i) {
  const old = document.getElementById(`ed-col-${i}`);
  const entity = live(ctx);
  if (old === null || entity?.columns[i] === undefined) return;
  keepFocus(old, () => old.replaceWith(columnRow(ctx, entity, i)));
}
