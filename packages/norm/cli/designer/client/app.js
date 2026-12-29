// The designer page: state, the API calls, and the wiring of the shell
// (toolbar, sidebar, views, problems) around the diagram and the inspector.
import { createDiagram } from './diagram.js';
import {
  openColumn,
  patchRows,
  rebuildDetail,
  rebuildRow,
  rebuildSection,
  renderInspector,
} from './editor.js';
import {
  emptyHistory,
  entityToShow,
  record,
  redo,
  sameDesign,
  undo,
} from './history.js';
import { locate } from './jsonText.js';
import {
  button,
  closeDialog,
  codeBlock,
  commitOnLeave,
  el,
  empty,
  hasOwnUndo,
  icon,
  keepFocus,
  openDialog,
  relabel,
  select,
  setOptions,
  settleFields,
  toast,
} from './kit.js';
import {
  arrange,
  cardHeight,
  freePlace,
  placesOf,
  relationByDrag,
  withPlaces,
} from './layout.js';
import {
  addEntity,
  addForeignKey,
  emptyDesign,
  findEntity,
  isRenderable,
  issueText,
  keysOf,
  kindOf,
  mergeRegions,
  noRegions,
  oneAtATime,
  parseIssuePath,
  regionsFor,
  renamePath,
  sameName,
  schemasOf,
  SECTIONS,
  tabOfIssue,
  treeRows,
  typeLabel,
} from './model.js';

const TOKEN_KEY = 'norm-design-token';
const CHECK_DELAY_MS = 400;
const CODE_DELAY_MS = 300;
const TINTS = 6;

const state = {
  token: '',
  catalogue: undefined,
  design: emptyDesign(),
  /** The text of a file that is not a design, while it is not. */
  raw: undefined,
  /** Where cards without a stored place stand, by key. */
  places: {},
  history: emptyHistory(),
  etag: '',
  saved: undefined,
  dirty: false,
  issues: [],
  selected: undefined,
  /** The entities whose columns the sidebar shows, by key. */
  opened: new Set(),
  /** The schemas folded in the sidebar. */
  closed: new Set(),
  view: 'diagram',
  /** `closed`, `open` beside the main view, or `wide` over it. */
  inspector: 'closed',
  keysOnly: false,
  jsonEdited: false,
  /** Why the text in the JSON view was not applied. */
  jsonIssues: undefined,
};

const $ = (id) => document.getElementById(id);

/**
 * `action`, run only once the focused field has committed its text
 * (`settleFields`): every action that reads the design goes through
 * here. While a field holds refused text the action does not run.
 */
const settled = (action) => (...args) =>
  settleFields() ? action(...args) : undefined;

/** Call the API. Resolves `{ status, data }`, never throws; the status is 0
 * when the server cannot be reached. */
async function api(method, path, body, headers = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: {
        'x-norm-design-token': state.token,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { status: 0, data: { error: 'norm design is not running.' } };
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    // An empty or non-JSON body: the status says enough.
  }
  return { status: res.status, data };
}

const hasErrors = () => state.issues.some((i) => i.severity === 'error');

// ---------------------------------------------------------------- rendering
//
// A change commits to `state.design` at once and names what it changed
// (`regionsFor` in model.js). A change of value leaves the control being
// edited and its section standing; the regions that show it elsewhere
// (sidebar, diagram, other sections) are rebuilt a moment later, after
// focus has settled (and after the click, when a pointer is down, so a
// press is never swallowed). A structural change, always an explicit
// action, rebuilds what it reshaped at once and focuses a named control.
// Any rebuild hands the focused control's place, text, caret and open
// list to its replacement (keepFocus); a check result only patches marks.

let diagram;
let pointerDown = false;
let pending = noRegions();
let flushQueued = false;
let focusAfter;
/** The entity whose card to bring into view after the next flush. */
let showCard;
/** The entity the inspector was last built for. */
let inspected;

const SCROLLED = '.nd-ins-panel, .nd-cols__scroll, .nd-entities, .sheet__body';

/** Show `regions` (from `regionsFor`); `focus`: `{ id, select }`. */
function show(regions, focus) {
  pending = mergeRegions(pending, regions);
  if (focus !== undefined) focusAfter = focus;
  if (regions.structural && !pointerDown) return flush();
  if (flushQueued) return;
  flushQueued = true;
  if (!pointerDown) setTimeout(flush, 0);
}

function flush() {
  if (pointerDown) return;
  flushQueued = false;
  const r = pending;
  pending = noRegions();
  const focus = focusAfter;
  focusAfter = undefined;
  const had = document.activeElement;
  const row = had.closest('.nd-col')?.id;
  const other = inspected !== state.selected;
  inspected = state.selected;
  const scrolls = [...document.querySelectorAll(SCROLLED)].map((n) => [
    n,
    other && n.closest('.nd-ins-panel') ? 0 : n.scrollTop,
  ]);
  if (r.sidebar) renderSidebar();
  if (other) showInTree();
  if (r.diagram) renderDiagram();
  if (r.sections.length === SECTIONS.length) renderInspector(inspector);
  else {
    for (const s of r.sections) rebuildSection(inspector, s);
    if (!r.sections.includes('columns')) {
      for (const i of r.rows) rebuildRow(inspector, i);
      if (r.detail) rebuildDetail(inspector);
    }
  }
  patchRows(inspector);
  renderMarkers();
  for (const [n, top] of scrolls) {
    // The one in a section that was rebuilt is another element now.
    (n.isConnected ? n : $(n.id))?.scrollTo(0, top);
  }
  if (state.view === 'json') fillJson();
  if (showCard !== undefined) diagram.show(showCard);
  showCard = undefined;
  if (focus === undefined) {
    // The control in hand is gone (undone, say): stay near it.
    if (had !== document.body && document.activeElement === document.body) {
      ($(`${row}-more`) ??
        (state.inspector === 'closed'
          ? $('nd-diagram-view')
          : $('nd-ins-tabs').querySelector('[aria-selected="true"]'))).focus();
    }
    return;
  }
  const node = $(focus.id);
  node?.focus({ preventScroll: true });
  node?.scrollIntoView({ block: 'nearest' });
  if (focus.select) node?.select?.();
}

/** The parts that follow every change: the save state, undo and the titles. */
function showStatus() {
  const { design, raw, dirty, history, etag } = state;
  $('nd-raw').hidden = raw === undefined;
  // `missing` is the server's etag of a file that is not there yet.
  $('nd-status').textContent = raw !== undefined
    ? ''
    : dirty
    ? 'Unsaved changes'
    : etag === 'missing'
    ? 'New file'
    : 'Saved';
  $('nd-save').classList.toggle('btn--outline', !dirty);
  for (
    const [id, steps] of [['undo', history.past], ['redo', history.future]]
  ) {
    $(`nd-${id}`).setAttribute('aria-disabled', String(steps.length === 0));
  }
  $('nd-title').textContent = design.name;
  document.title = `${dirty ? '• ' : ''}${design.name} · norm design`;
  const name = $('nd-design-name');
  if (name !== document.activeElement) name.value = design.name;
}

/** Issue paths of the inspector's controls follow a rename (`from` and
 * `to` are path prefixes). */
function renamePaths(from, to) {
  for (const node of $('nd-work-end').querySelectorAll('[data-path]')) {
    const path = node.getAttribute('data-path');
    const next = renamePath(path, from, to);
    if (next !== path) node.setAttribute('data-path', next);
  }
}

function tintOf(schema) {
  if (typeof schema !== 'string' || schema === '') return 0;
  return (schemasOf(state.design).indexOf(schema) % TINTS) + 1;
}

const errorsByEntity = () => {
  const counts = new Map();
  for (const i of state.issues) {
    const { entity } = parseIssuePath(i.path);
    if (entity !== undefined && i.severity === 'error') {
      counts.set(entity, (counts.get(entity) ?? 0) + 1);
    }
  }
  return counts;
};

// ----------------------------------------------------------------- sidebar

// A tree of schemas, tables and columns. Its rows are flat in the document
// and carry their level; one of them at a time is in the tab order, and the
// arrow keys go from row to row (wireSidebar).

/** What each kind of row does when it is chosen. */
const CHOOSE = {
  schema: (row) => foldRow(row),
  // The one already shown shows its columns: a double click does both.
  entity: (row) => {
    if (row.entity.key === state.selected && state.inspector !== 'closed') {
      foldRow(row);
    } else pickEntity(row.entity.key);
  },
  column: ({ entity, column }) => pickColumn(entity.key, column.name),
};

/** The rows of the tree as shown, by the id of their element. */
let treeShown = new Map();

const rowId = ({ kind, schema, entity, column }) =>
  kind === 'schema'
    ? `nd-schema-${schema}`
    : kind === 'entity'
    ? `nd-entity-${entity.key}`
    : `nd-column-${entity.key}-${column.name}`;

function renderSidebar() {
  const list = $('nd-entity-list');
  keepFocus(list, () => fillSidebar(list));
}

function fillSidebar(list) {
  const text = $('nd-filter').value;
  const rows = treeRows(state.design, {
    text,
    opened: state.opened,
    closed: state.closed,
  });
  treeShown = new Map(rows.map((row) => [rowId(row), row]));
  if (rows.length === 0) {
    list.replaceChildren(
      el('p', {
        class: 'nd-note',
        text: state.design.entities.length === 0
          ? 'No tables yet.'
          : 'Nothing matches.',
      }),
    );
    return;
  }
  const at = list.querySelector('[tabindex="0"]')?.id;
  const build = { schema: schemaRow, entity: entityRow, column: columnRow };
  list.replaceChildren(el(
    'div',
    { class: 'nd-tree', attrs: { role: 'tree', 'aria-label': 'Tables' } },
    rows.map((row) => build[row.kind](row)),
  ));
  markColumn();
  ($(treeShown.has(at) ? at : `nd-entity-${state.selected}`) ??
    list.querySelector('[role="treeitem"]')).setAttribute('tabindex', '0');
}

/** One row; `open` is undefined when there is nothing to fold. */
function treeRow(row, level, label, props, ...content) {
  return el(
    'div',
    {
      class: `nd-row nd-row--${row.kind} ${props.class ?? ''}`,
      id: rowId(row),
      attrs: {
        role: 'treeitem',
        tabindex: '-1',
        'aria-level': level,
        'aria-label': label,
        // The whole of what may not fit.
        title: row.kind === 'schema' ? undefined : label,
        'aria-expanded': row.open === undefined ? undefined : String(row.open),
        'aria-selected': props.selected === undefined
          ? undefined
          : String(props.selected),
      },
      on: {
        click: (e) =>
          e.target.closest('.nd-row__fold') === null
            ? CHOOSE[row.kind](row)
            : foldRow(row),
      },
    },
    row.kind === 'column' ? null : el(
      'span',
      { class: 'nd-row__fold', attrs: { 'aria-hidden': 'true' } },
      row.open === undefined ? null : icon('chevronRight', 14),
    ),
    ...content,
  );
}

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

function schemaRow(row) {
  const name = row.schema === '' ? 'Default schema' : row.schema;
  return treeRow(
    row,
    1,
    `${name}, ${plural(row.count, 'table')}`,
    { class: `nd-tint-${tintOf(row.schema)}` },
    el('span', { class: 'nd-swatch', attrs: { 'aria-hidden': 'true' } }),
    el('span', { class: 'nd-row__name', text: name }),
    el('span', { class: 'nd-row__end', text: String(row.count) }),
    button(`Add a table to ${name}`, {
      variant: 'ghost',
      size: 'sm',
      iconOnly: true,
      icon: 'plus',
      id: `nd-add-in-${row.schema}`,
      onClick: (e) => {
        e.stopPropagation();
        add('TABLE', row.schema);
      },
    }),
  );
}

function entityRow(row) {
  const { entity } = row;
  const kind = kindOf(entity);
  const named = sameName(entity.key, entity.name) ? '' : entity.name;
  const type = kind === 'TABLE' ? '' : kind.toLowerCase();
  return treeRow(
    row,
    2,
    [entity.key, named, type].filter(Boolean).join(', '),
    { selected: entity.key === state.selected },
    el('span', { class: 'nd-row__name', text: entity.key }),
    named === '' ? null : el('span', { class: 'nd-row__sub', text: named }),
    type === '' ? null : el('span', { class: 'nd-row__end', text: type }),
    el(
      'span',
      { class: 'nd-row__problem', hidden: true },
      icon('warning', 13),
    ),
  );
}

const KEY_NAMES = { pk: 'primary key', fk: 'foreign key' };

function columnRow(row) {
  const { entity, column } = row;
  const keys = keysOf(entity, column.name);
  // The values of an enum are too long for a row.
  const type = column.values === undefined ? typeLabel(column) : column.use;
  return treeRow(
    row,
    3,
    [column.name, typeLabel(column), ...keys.map((k) => KEY_NAMES[k])]
      .join(', '),
    { selected: false },
    el(
      'span',
      { class: 'nd-row__key' },
      keys.length === 0 ? null : icon(keys.includes('pk') ? 'key' : 'link', 12),
    ),
    el('span', { class: 'nd-row__name', text: column.name }),
    el('span', { class: 'nd-row__type', text: type }),
  );
}

/** Show or hide what is under a schema or an entity. */
function foldRow({ kind, schema, entity, open }) {
  if (open === undefined) return;
  const [set, key] = kind === 'schema'
    ? [state.closed, schema]
    : [state.opened, entity.key];
  if (!set.delete(key)) set.add(key);
  renderSidebar();
  renderMarkers();
}

/** Mark the column whose details are open. */
function markColumn() {
  for (const node of document.querySelectorAll('.nd-row--column')) {
    const { entity, column } = treeShown.get(node.id);
    node.setAttribute(
      'aria-selected',
      String(
        entity.key === state.selected && column.name === inspector.column,
      ),
    );
  }
}

/** Bring the selected entity's row into view, in an open schema. */
function showInTree() {
  const entity = findEntity(state.design, state.selected);
  if (entity === undefined) return;
  if (state.closed.delete(entity.dbSchema ?? '')) renderSidebar();
  $(rowId({ kind: 'entity', entity }))?.scrollIntoView({ block: 'nearest' });
}

// ----------------------------------------------------------------- diagram

/** Where every card stands now. Places the design does not store are kept
 * for the session, so an edit never moves another card. */
function currentPlaces() {
  const places = placesOf(state.design, state.places);
  state.places = Object.fromEntries(
    Object.entries({ ...state.places, ...places }).map(([key, at]) => [
      key,
      state.design.layout?.[key] === undefined ? at : state.places[key] ?? at,
    ]),
  );
  return places;
}

function renderDiagram() {
  const none = state.design.entities.length === 0;
  $('nd-diagram').hidden = none;
  $('nd-empty').hidden = !none;
  if (none) {
    $('nd-empty').replaceChildren(
      state.raw === undefined
        ? empty(
          'No tables yet',
          'Add the first one, or import a design file.',
          button('Add table', {
            icon: 'plus',
            id: 'nd-empty-add',
            onClick: () => add('TABLE'),
          }),
          button('Import…', {
            variant: 'outline',
            id: 'nd-empty-import',
            onClick: () => openImport($('nd-empty-import')),
          }),
        )
        : empty(
          'This file is not a design yet',
          'Fix its text in the JSON view, or import a design file.',
          button('Open the JSON', {
            id: 'nd-empty-json',
            onClick: () => $('tab-json').click(),
          }),
        ),
    );
    return;
  }
  diagram.render({
    design: state.design,
    places: currentPlaces(),
    selected: state.selected,
    keysOnly: state.keysOnly,
    tint: (e) => tintOf(e.dbSchema),
  });
}

const diagramEvents = {
  select: (key) => pickEntity(key),
  move: (places) => {
    // A refused text stops the change: the card goes back.
    if (!settleFields()) return renderDiagram();
    commit(withPlaces(state.design, places), { what: 'layout' });
  },
  arrange: settled(() => {
    commit(withPlaces(state.design, arrange(state.design)), {
      what: 'layout',
    });
    flush();
    diagram.fit();
  }),
  keysOnly: (on) => {
    state.keysOnly = on;
    renderDiagram();
    renderMarkers();
  },
  relate: settled((from, to) => {
    const { pair, refused } = relationByDrag(state.design, from, to);
    if (refused !== undefined) toast(refused, 'warning');
    if (pair === undefined) return;
    setSelected(from.key);
    setInspector(state.inspector === 'closed' ? 'open' : state.inspector);
    $('tab-keys').click();
    commit(addForeignKey(state.design, from.key, to.key, pair), {
      what: 'entity',
    });
  }),
};

// --------------------------------------------------------------- inspector

/** What the inspector works with (see `renderInspector`). */
const inspector = {
  get design() {
    return state.design;
  },
  get catalogue() {
    return state.catalogue;
  },
  get entityKey() {
    return state.selected;
  },
  column: undefined,
  revealed: new Set(),
  /** The last change when it added a column: `{ run }`, see appendColumn. */
  fresh: undefined,
  /** The names in the file of the columns renamed since, by the new one. */
  origins: new Map(),
  /** The tables sayOrderStays has spoken about. */
  orderSaid: new Set(),
  /** Runs when another column's details open, or none. */
  onColumn: () => markColumn(),
  commit,
  /** The design as it is in the file. */
  get saved() {
    return state.saved;
  },
  /** Undo the last change, then focus `id`. */
  takeBack: (id) => {
    step(undo);
    show(regionsFor({ what: 'entity-field' }), { id });
  },
  note: (message) => toast(message, 'info'),
  warn: (message) => toast(message, 'warning', 12_000),
  /** Say something that `label` does more about. */
  suggest: (message, label, run) =>
    toast(message, 'info', 15_000, { label, run }),
  fail: (message) => toast(message, 'danger'),
  windowActions: () => [
    button(BACK[state.view] ?? BACK.diagram, {
      variant: 'ghost',
      size: 'sm',
      icon: 'arrowLeft',
      id: 'nd-ins-back',
      onClick: () => closeInspector(),
    }),
    button('Widen', {
      variant: 'ghost',
      size: 'sm',
      iconOnly: true,
      icon: 'maximize',
      id: 'nd-ins-widen',
      onClick: () => setInspector(state.inspector === 'wide' ? 'open' : 'wide'),
    }),
  ],
  closeAction: () =>
    button('Close', {
      variant: 'ghost',
      size: 'sm',
      iconOnly: true,
      icon: 'x',
      id: 'nd-ins-close',
      onClick: () => closeInspector(),
    }),
};

/** Put the inspector `closed`, `open` or `wide`. */
/** Where the inspector goes back to when it covers the view. */
const BACK = { diagram: 'Back to the diagram', code: 'Back to the code' };

function setInspector(mode) {
  state.inspector = mode;
  $('nd-work').setAttribute('data-inspector', mode);
  showWidth();
}

function showWidth() {
  const wide = state.inspector === 'wide';
  const node = $('nd-ins-widen');
  if (node === null) return;
  relabel(node, wide ? 'Narrow' : 'Widen');
  node.querySelector('svg')
    .replaceWith(icon(wide ? 'minimize' : 'maximize', 14));
}

/** Close the inspector; the entity stays selected, and gets focus. */
const closeInspector = settled(() => {
  setInspector('closed');
  ($(`nd-entity-${state.selected}`) ?? $('nd-diagram-view')).focus();
});

/** Make `key` the selected entity (undefined: none). */
function setSelected(key) {
  if (key === state.selected) return;
  state.selected = key;
  inspector.fresh = undefined;
  inspector.column = undefined;
  inspector.revealed.clear();
}

/** Select `key` and open it in the inspector; undefined selects nothing. */
const pickEntity = settled((key) => {
  setSelected(key);
  if (state.view === 'json') $('tab-diagram').click();
  if (key === undefined) setInspector('closed');
  else if (state.inspector === 'closed') setInspector('open');
  showCard = key;
  show(regionsFor({ what: 'entity' }));
  if (state.view === 'code') showCode();
});

/** Open the details of a column, and go to them in the inspector. */
const pickColumn = settled((key, name) => {
  pickEntity(key);
  $('tab-columns').click();
  openColumn(inspector, name);
  renderMarkers();
  const at = findEntity(state.design, key).columns
    .findIndex((c) => c.name === name);
  const row = $(`ed-col-${at}`);
  row.scrollIntoView({ block: 'nearest' });
  row.classList.remove('is-found');
  // Read the layout, so that the animation starts again.
  row.getBoundingClientRect();
  row.classList.add('is-found');
});

// ---------------------------------------------------------------- problems

// The problem list keeps the item of an issue still there, focus and all:
// a check result reorders or drops items, never rebuilds the rest.
let problemKeys;
const problemItems = new Map();
let problemSeq = 0;

const issueKey = (i) =>
  [i.severity, i.path, i.code ?? '', i.message].join('\u0000');

function renderProblems() {
  const count = $('nd-problem-count');
  count.textContent = String(state.issues.length);
  count.className = hasErrors() ? 'count count--danger' : 'count';
  const keys = state.issues.map(issueKey);
  if (problemKeys !== undefined && keys.join('\u0001') === problemKeys) return;
  problemKeys = keys.join('\u0001');
  const list = $('nd-problem-list');
  if (keys.length === 0) {
    problemItems.clear();
    list.replaceChildren(
      el('p', { class: 'nd-note', text: 'No problems found.' }),
    );
    return;
  }
  const items = new Map();
  const nodes = state.issues.map((issue, n) => {
    const key = keys[n];
    const node = items.has(key)
      ? issueItem(issue)
      : problemItems.get(key) ?? issueItem(issue);
    if (!items.has(key)) items.set(key, node);
    return node;
  });
  problemItems.clear();
  for (const [k, v] of items) problemItems.set(k, v);
  let ul = list.querySelector('ul');
  if (ul === null) {
    ul = el('ul', { class: 'nd-problems', attrs: { role: 'list' } });
    list.replaceChildren(ul);
  }
  keepFocus(ul, () => ul.replaceChildren(...nodes));
}

/** One issue; choosing it runs `onPick(path)`: by default, goes to its
 * entity and field. */
const issueItem = (issue, onPick = goToIssue) =>
  el(
    'li',
    {},
    el(
      'button',
      {
        type: 'button',
        class: `nd-problem nd-problem--${issue.severity}`,
        id: `nd-problem-${++problemSeq}`,
        on: { click: () => onPick(issue.path) },
      },
      icon(issue.severity === 'error' ? 'xCircle' : 'warning', 15),
      el(
        'span',
        {},
        el('span', { class: 'sr-only', text: `${issue.severity}: ` }),
        issue.message,
        el('span', {
          class: 'nd-problem__path',
          text: `${issue.path || 'The whole design'}${
            issue.code ? ` · ${issue.code}` : ''
          }`,
        }),
      ),
    ),
  );

const issueList = (issues, onPick) =>
  el(
    'ul',
    { class: 'nd-problems', attrs: { role: 'list' } },
    issues.map((i) => issueItem(i, onPick)),
  );

/**
 * Show the current issues where they appear (the problem list, sidebar and
 * tab marks, diagram cards, column rows, invalid controls) without
 * rebuilding any control, so a check result never disturbs what is being
 * typed.
 */
function renderMarkers() {
  renderProblems();
  if (state.view === 'json') renderJsonProblems();
  const errors = errorsByEntity();
  for (const e of state.design.entities) {
    const mark = $(`nd-entity-${e.key}`)?.querySelector('.nd-row__problem');
    if (mark) mark.hidden = !errors.has(e.key);
  }
  for (const card of document.querySelectorAll('#nd-diagram .dg-card')) {
    card.classList.toggle(
      'has-error',
      errors.has(card.getAttribute('data-key')),
    );
  }
  const tabs = { columns: [], keys: [], settings: [] };
  const columns = new Set();
  for (const i of state.issues) {
    const { entity, rest } = parseIssuePath(i.path);
    if (entity !== state.selected || entity === undefined) continue;
    tabs[tabOfIssue(rest)].push(i.severity);
    if (rest[0] === 'columns' && i.severity === 'error') columns.add(rest[1]);
  }
  for (const [tab, found] of Object.entries(tabs)) {
    const count = $(`tab-${tab}`).querySelector('.count');
    count.hidden = found.length === 0;
    if (count.textContent !== String(found.length)) {
      count.textContent = String(found.length);
      // The line under the tab is as wide as its text.
      count.dispatchEvent(new CustomEvent('tabs:refresh', { bubbles: true }));
    }
    count.classList.toggle('count--danger', found.includes('error'));
  }
  for (const mark of document.querySelectorAll('.nd-col__problem')) {
    const row = mark.closest('.nd-col');
    mark.hidden = !columns.has(row.getAttribute('data-sortable-label'));
  }
  const wrong = new Map();
  for (const i of state.issues) {
    if (i.severity !== 'error') continue;
    const said = wrong.get(i.path) ?? [];
    wrong.set(i.path, [...said, i.message]);
  }
  for (const note of document.querySelectorAll('.nd-issue')) note.remove();
  for (
    const node of document.querySelectorAll(
      '#nd-work-end [data-path], #nd-settings [data-path]',
    )
  ) {
    // A refused text keeps its own mark until it is fixed (kit.js).
    if (node.hasAttribute('data-refused')) continue;
    const path = node.getAttribute('data-path');
    if (wrong.has(path)) {
      node.setAttribute('aria-invalid', 'true');
      explain(node, wrong.get(path));
      // One field says it, where several stand for the same path.
      wrong.set(path, []);
    } else {
      node.removeAttribute('aria-invalid');
      node.removeAttribute('aria-errormessage');
    }
  }
}

/** Say what is wrong with `node` under it. */
function explain(node, messages) {
  if (messages.length === 0) return;
  const id = `${node.id}-issue`;
  const note = el('p', {
    class: 'form-field__error nd-issue',
    id,
    text: messages.join(' '),
  });
  node.setAttribute('aria-errormessage', id);
  const box = node.closest('.form-field');
  if (box !== null) return box.append(note);
  (node.closest('.nd-col__row, .nd-item__head, .nd-pairs, .select, .switch') ??
    node).after(note);
}

/** Go to what an issue path names: the entity, and the field if shown. */
function goToIssue(path) {
  // The sheet hands focus back to its opener as it closes; move on after.
  const sheet = $('nd-problems-sheet');
  if (!sheet.open) return showIssue(path);
  sheet.addEventListener('close', () => setTimeout(() => showIssue(path), 0), {
    once: true,
  });
  closeDialog(sheet);
}

const showIssue = settled((path) => {
  const { entity, rest } = parseIssuePath(path);
  if (entity === undefined || findEntity(state.design, entity) === undefined) {
    if (path === 'name' && state.raw === undefined) {
      openDialog($('nd-settings'), $('nd-problems'));
      $('nd-design-name').focus();
      return;
    }
    $('tab-json').click();
    return selectInJson(path);
  }
  pickEntity(entity);
  const tab = $(`tab-${tabOfIssue(rest)}`);
  tab.click();
  const find = (p) =>
    $('nd-work-end').querySelector(`[data-path="${CSS.escape(p)}"]`);
  let node = find(path);
  if (node === null && rest[0] === 'columns' && rest.length > 2) {
    openColumn(inspector, rest[1]);
    renderMarkers();
    node = find(path);
  }
  for (let parts = path.split('.'); node === null && parts.length > 2;) {
    parts = parts.slice(0, -1);
    node = find(parts.join('.'));
  }
  node ??= $('nd-work-end').querySelector(
    `[data-option="${rest[0]}"] :is(input, textarea)`,
  ) ?? tab;
  const fold = node.closest('details');
  if (fold !== null) fold.open = true;
  node.scrollIntoView({ block: 'center' });
  node.focus({ preventScroll: true });
});

// ------------------------------------------------------------------ changes

let checkTimer;
let checkTurn = 0;

/** What undo goes back to: everything a change may replace. */
const snapshot = () => ({
  design: state.design,
  raw: state.raw,
  places: state.places,
  // The page cannot check the text of a file that is no design itself.
  issues: state.raw === undefined ? undefined : state.issues,
});

function setDesign(design, raw) {
  state.design = design;
  state.raw = raw;
  state.dirty = raw === undefined && !sameDesign(design, state.saved);
}

/**
 * Make `design` the current one. `change.what` names the change (see
 * `regionsFor`); `change.select` (a key, or null for none) changes the
 * selection; `change.rename` (`[from, to]` path prefixes) moves issue
 * paths; `change.places` replaces the session's places; `change.focus`
 * (`{ id, select }`) names the control to focus.
 */
function commit(design, change) {
  inspector.fresh = undefined;
  if (state.raw !== undefined || !sameDesign(design, state.design)) {
    state.history = record(state.history, snapshot());
  }
  setDesign(design, undefined);
  if (change.places !== undefined) state.places = change.places;
  if (change.what === 'entity-key') {
    // The same entity by another name: its place and its open parts stay.
    const at = state.places[state.selected];
    if (at !== undefined) {
      state.places = { ...state.places, [change.select]: at };
    }
    if (state.opened.delete(state.selected)) state.opened.add(change.select);
    state.selected = change.select;
  } else if (change.select !== undefined) {
    setSelected(change.select ?? undefined);
    if (change.select === null) setInspector('closed');
  }
  if (change.rename !== undefined) renamePaths(...change.rename);
  showStatus();
  show(regionsFor(change), change.focus);
  recheck();
}

/** Check the design, and show its code again, once changes pause. */
function recheck() {
  clearTimeout(checkTimer);
  checkTimer = setTimeout(check, CHECK_DELAY_MS);
  if (state.view === 'code') showCode(CODE_DELAY_MS);
}

/** `issues` as the page words them, while the design they are about is
 * still here. */
const inWords = (issues, design = state.design) =>
  design == null
    ? issues
    : issues.map((i) => ({ ...i, message: issueText(design, i) }));

/** Ask norm what is wrong with the design. False when a newer check ran. */
async function check() {
  const turn = ++checkTurn;
  clearTimeout(checkTimer);
  if (state.raw !== undefined) return true;
  const { status, data } = await api('POST', '/api/check', {
    design: state.design,
  });
  if (turn !== checkTurn) return false;
  if (status === 200) {
    state.issues = inWords(data.issues);
    renderMarkers();
  }
  return true;
}

/** Whether the text of the JSON view is applied; says so when it is not. */
function applied() {
  if (!state.jsonEdited) return true;
  toast('Apply or discard the edits in the JSON view first.', 'warning');
  return false;
}

/** Undo or redo one step (`move` from history.js). */
const step = settled((move) => {
  // The text of the JSON view stands for one design: a step would drop it.
  if (state.view === 'json' && !applied()) return;
  const before = state.design;
  const next = move(state.history, snapshot());
  if (next === undefined) return;
  inspector.fresh = undefined;
  const { design, raw, places, issues } = next.state;
  const key = raw === undefined
    ? entityToShow(before, design, state.selected)
    : undefined;
  // An open column that this renames stays open: it is in the same place.
  const names = (d, k) => findEntity(d, k)?.columns.map((c) => c.name) ?? [];
  const at = names(before, state.selected).indexOf(inspector.column);
  const column = inspector.column;
  const renamed = findEntity(before, key) === undefined;
  const was = state.selected;
  setSelected(key);
  if (at >= 0 && (key === was || renamed)) {
    const now = names(design, key);
    inspector.column = now.includes(column) ? column : now[at];
  }
  state.history = next.history;
  state.places = places;
  setDesign(design, raw);
  if (key === undefined) setInspector('closed');
  else if (was === undefined) setInspector('open');
  if (raw !== undefined) {
    state.issues = issues;
    $('tab-json').click();
  }
  showStatus();
  show(regionsFor({ what: 'entity' }));
  recheck();
});

/** Whether there is a design to change; says why when there is not. */
function changeable() {
  if (state.raw === undefined) return true;
  $('tab-json').click();
  toast('Fix the text of the file and apply it first.', 'warning');
  return false;
}

/** Add an entity to `schema`: by default, the one of the selected entity. */
const add = settled((
  type,
  schema = findEntity(state.design, state.selected)?.dbSchema,
) => {
  if (!changeable()) return;
  if (state.view === 'json') $('tab-diagram').click();
  // A filter would hide the new row.
  $('nd-filter').value = '';
  const { design, key } = addEntity(
    state.design,
    type,
    state.catalogue,
    schema,
  );
  const at = freePlace(
    state.design,
    currentPlaces(),
    // Room for the columns it is about to get.
    cardHeight(8),
    diagram.middle(),
  );
  setInspector(state.inspector === 'closed' ? 'open' : state.inspector);
  $('tab-settings').click();
  showCard = key;
  const stored = state.design.layout !== undefined;
  commit(stored ? withPlaces(design, { [key]: at }) : design, {
    what: 'entity',
    select: key,
    places: { ...state.places, [key]: at },
    focus: { id: 'ed-key', select: true },
  });
});

// ------------------------------------------------------------- load / save

function loaded(data) {
  state.etag = data.etag;
  state.saved = data.design;
  state.issues = inWords(data.issues ?? [], data.design);
  state.history = emptyHistory();
  state.places = {};
  state.jsonEdited = false;
  state.jsonIssues = undefined;
  setDesign(data.design ?? emptyDesign(), data.text);
  $('nd-file').textContent = data.file;
  diagram.reset();
  if (findEntity(state.design, state.selected) === undefined) {
    setSelected(undefined);
    setInspector('closed');
  }
  inspector.column = undefined;
  if (state.raw !== undefined) $('tab-json').click();
  showStatus();
  show(regionsFor({ what: 'entity' }));
  if (state.view === 'code') showCode();
}

/** Show the file as it is on disk. Resolves why it could not, if so. */
async function loadDesign() {
  const { status, data } = await api('GET', '/api/design');
  if (status !== 200) return data.error ?? `HTTP ${status}`;
  loaded(data);
}

// One save at a time: a Save pressed during another waits for it, then
// sends with the etag it returned, or does nothing when that save failed
// or nothing changed since.
const save = settled(oneAtATime(saveNow));

async function saveNow(previous) {
  if (previous !== undefined && (!previous || state.design === state.saved)) {
    return false;
  }
  if (state.raw !== undefined) {
    toast(
      'Fix the file in the JSON view and apply it before saving.',
      'warning',
    );
    return false;
  }
  if (!applied()) return false;
  const sent = state.design;
  const { status, data } = await api('PUT', '/api/design', {
    design: sent,
  }, {
    'if-match': state.etag,
  });
  if (status === 200) {
    state.etag = data.etag;
    state.saved = sent;
    state.dirty = !sameDesign(state.design, sent);
    if (!state.dirty) state.issues = inWords(data.issues);
    const refused = data.issues.some((i) => i.severity === 'error');
    toast(
      refused
        ? 'Saved. norm generate will refuse it until its problems are fixed.'
        : 'Saved.',
      refused ? 'warning' : 'success',
    );
    showStatus();
    renderMarkers();
    return true;
  } else if (status === 409) {
    openDialog($('nd-conflict'), $('nd-save'));
  } else if (status === 422) {
    state.issues = inWords(data.issues);
    toast(
      'Not saved: the design breaks the file format. See Problems.',
      'danger',
    );
  } else {
    toast(`Not saved: ${data.error ?? `HTTP ${status}`}`, 'danger');
  }
  showStatus();
  renderMarkers();
  return false;
}

/** Put a design from outside (a file, the JSON view) in place of this one,
 * as one step that can be undone; `places` as for `commit`. */
function replaceDesign(design, places) {
  state.jsonEdited = false;
  state.jsonIssues = undefined;
  const stays = findEntity(design, state.selected) !== undefined;
  commit(design, {
    what: 'entity',
    select: stays ? state.selected : null,
    places,
  });
  if (state.view === 'json') renderJsonProblems();
}

/** Read `text` as a design the page can show: `{ design }`, or the
 * `{ issues }` that keep it from being one. */
async function readDesignText(text) {
  const failed = (message) => [{ severity: 'error', path: '', message }];
  let design;
  try {
    design = JSON.parse(text);
  } catch (e) {
    return { issues: failed(`Not valid JSON: ${e.message}`) };
  }
  if (isRenderable(design)) return { design };
  const { status, data } = await api('POST', '/api/check', { design });
  return {
    issues: status === 200 && data.issues.length > 0 ? data.issues : failed(
      'Not a design: it needs a name, and entities that each have a key and a list of named columns.',
    ),
  };
}

const alertBox = (message, ...content) =>
  el(
    'div',
    { class: 'alert alert--danger', attrs: { role: 'alert' } },
    el('span', { class: 'alert__icon' }, icon('xCircle', 17)),
    el(
      'div',
      { class: 'alert__body' },
      el('div', { class: 'alert__text', text: message }),
      content,
    ),
  );

const openImport = settled((opener) => openDialog($('nd-import'), opener));

/** What is wrong with a chosen file, for the import dialog. */
const importAlert = (issues) =>
  issues[0].path === 'format'
    ? alertBox('This is not a norm design file.')
    : alertBox(
      `${issues[0].path ? `${issues[0].path}: ` : ''}${issues[0].message}${
        issues.length > 1 ? ` (and ${issues.length - 1} more)` : ''
      }`,
    );

// --------------------------------------------------------------- code view

let codeTimer;
let codeTurn = 0;
/** The files last generated, and the entity and file picked in the list. */
const code = { files: {}, notes: [], entity: undefined, file: undefined };

/** Show the code of the current design, `delay` ms from now. */
function showCode(delay = 0) {
  clearTimeout(codeTimer);
  codeTimer = setTimeout(generateCode, delay);
}

async function generateCode() {
  const turn = ++codeTurn;
  const box = $('nd-code');
  const late = () => turn !== codeTurn || state.view !== 'code';
  const say = (...content) => {
    $('nd-code-file').hidden = true;
    code.shown = undefined;
    box.replaceChildren(...content);
  };
  if (state.raw !== undefined) {
    return say(
      el('p', {
        class: 'nd-note',
        text: 'Fix the text of the file in the JSON view first.',
      }),
    );
  }
  const checked = await check();
  if (late()) return;
  if (!checked) return showCode();
  if (hasErrors()) {
    return say(
      alertBox('norm generate refuses this design until these are fixed.'),
      issueList(state.issues),
    );
  }
  const { status, data } = await api('POST', '/api/preview', {
    design: state.design,
  });
  if (late()) return;
  if (status !== 200) {
    return say(alertBox(`No code: ${data.error ?? `HTTP ${status}`}`));
  }
  Object.assign(code, data);
  showFile();
}

/** Show the picked file, else the one of the selected entity. */
function showFile() {
  if (code.entity !== state.selected) code.file = undefined;
  const own = `${state.selected}.ts`;
  const file = code.files[code.file] === undefined
    ? own in code.files ? own : 'mod.ts'
    : code.file;
  const options = Object.keys(code.files).map((n) => ({ value: n, label: n }));
  const slot = $('nd-code-file');
  slot.hidden = false;
  const names = options.map((o) => o.value).join('/');
  if (slot.getAttribute('data-files') === names) {
    setOptions(slot.firstChild, options, file);
  } else {
    slot.setAttribute('data-files', names);
    keepFocus(slot, () =>
      slot.replaceChildren(select({
        id: 'nd-code-pick',
        size: 'sm',
        ariaLabel: 'File',
        value: file,
        options,
        onChange: (v) => {
          code.entity = state.selected;
          code.file = v;
          showFile();
        },
      })));
  }
  const text = code.files[file];
  if (code.shown?.file === file && code.shown.text === text) return;
  const box = $('nd-code');
  const pre = box.querySelector('pre');
  const at = code.shown?.file === file && pre !== null
    ? [box.scrollTop, pre.scrollLeft]
    : [0, 0];
  code.shown = { file, text };
  box.replaceChildren(
    ...(code.notes.length === 0 ? [] : [
      el(
        'ul',
        { class: 'nd-note' },
        code.notes.map((n) => el('li', { text: n })),
      ),
    ]),
    codeBlock(file, text, 'ts'),
  );
  box.scrollTop = at[0];
  box.querySelector('pre').scrollLeft = at[1];
}

// --------------------------------------------------------------- JSON view

function fillJson() {
  if (state.jsonEdited) return;
  const text = state.raw ?? JSON.stringify(state.design, null, 2);
  if ($('nd-json').value !== text) $('nd-json').value = text;
  renderJsonProblems();
}

let jsonProblems;

/** List what is wrong beside the text: why it was not applied, or the
 * problems of the design it shows. */
function renderJsonProblems() {
  const issues = state.jsonIssues ?? state.issues;
  const keys = issues.map(issueKey).join('\u0001');
  if (keys === jsonProblems) return;
  jsonProblems = keys;
  const box = $('nd-json-problems');
  box.hidden = issues.length === 0;
  box.replaceChildren(
    el('h2', {
      class: 'nd-label',
      text: `${issues.length} ${issues.length === 1 ? 'problem' : 'problems'}`,
    }),
    issueList(issues, selectInJson),
  );
}

/** Select what `path` names in the text, scrolled into sight. */
function selectInJson(path) {
  const area = $('nd-json');
  const range = locate(area.value, path);
  area.focus({ preventScroll: true });
  if (range === undefined) return;
  area.setSelectionRange(...range);
  const line = area.value.slice(0, range[0]).split('\n').length - 1;
  const height = parseFloat(getComputedStyle(area).lineHeight);
  area.scrollTop = line * height - area.clientHeight / 3;
  area.scrollLeft = 0;
}

async function applyJson() {
  const { design, issues } = await readDesignText($('nd-json').value);
  if (issues !== undefined) {
    state.jsonIssues = issues;
    renderJsonProblems();
    selectInJson(issues[0].path);
    return;
  }
  replaceDesign(design);
  toast('Applied.', 'success');
}

// ------------------------------------------------------------------- views

const VIEWS = ['diagram', 'code', 'json'];

/** Pressing a view's tab shows it: an inspector in front of it makes way,
 * unless a field in it holds refused text. */
function uncoverView(tab) {
  if (tab === 'tab-json' || state.inspector === 'closed') return;
  if (!settleFields()) return;
  const covers = matchMedia('(max-width: 1099.98px)').matches;
  setInspector(covers ? 'closed' : 'open');
}

function setView(view) {
  // Refused text keeps the inspector in front, its field focused.
  if (view === 'json' && !settleFields()) {
    $('tab-diagram').click();
    settleFields();
    return;
  }
  state.view = view;
  $('nd-work').setAttribute('data-view', view);
  for (const v of VIEWS) $(`panel-${v}`).hidden = v !== view;
  relabel($('nd-ins-back'), BACK[view] ?? BACK.diagram);
  if (view === 'json') fillJson();
  else if (view === 'code') {
    settleFields();
    showCode();
  } else if (state.catalogue !== undefined) {
    renderDiagram();
    renderMarkers();
  }
}

// ------------------------------------------------------------------- start

const MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');
const keyTip = (key, shift = '') =>
  MAC ? `${shift && '⇧'}⌘${key}` : `Ctrl+${shift && 'Shift+'}${key}`;

function wireKeys() {
  $('nd-filter-key').textContent = keyTip('K');
  $('nd-undo').setAttribute('data-tip', `Undo ${keyTip('Z')}`);
  $('nd-redo').setAttribute('data-tip', `Redo ${keyTip('Z', 'shift')}`);
  document.addEventListener('keydown', (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 's') {
      e.preventDefault();
      save();
      return;
    }
    if (document.querySelector('dialog[open]') !== null) return;
    if (key === 'k') {
      e.preventDefault();
      $('nd-filter').focus();
      $('nd-filter').select();
      return;
    }
    const back = key === 'z' && !e.shiftKey;
    const forth = (key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey);
    if (!back && !forth) return;
    // Typing not yet part of the design is undone by the browser.
    const active = document.activeElement;
    if (active === $('nd-json') ? state.jsonEdited : hasOwnUndo(active)) return;
    e.preventDefault();
    step(back ? undo : redo);
  });
}

/** The keys of the tree: what each does at `row`, whose element is
 * `rows[i]`. */
const TREE_KEYS = {
  ArrowDown: ({ rows, i }) => rows[i + 1]?.focus(),
  ArrowUp: ({ rows, i }) => (rows[i - 1] ?? $('nd-filter')).focus(),
  Home: ({ rows }) => rows[0].focus(),
  End: ({ rows }) => rows.at(-1).focus(),
  ArrowRight: ({ row, rows, i }) => {
    if (row.open === false) foldRow(row);
    else if (row.open) rows[i + 1]?.focus();
  },
  ArrowLeft: ({ row, rows, i }) => {
    if (row.open) return foldRow(row);
    const level = (n) => Number(n.getAttribute('aria-level'));
    rows.slice(0, i).findLast((n) => level(n) < level(rows[i]))?.focus();
  },
  Enter: ({ row }) => CHOOSE[row.kind](row),
  ' ': ({ row }) => CHOOSE[row.kind](row),
};

function wireSidebar() {
  const filter = $('nd-filter');
  const list = $('nd-entity-list');
  const rows = () => [...list.querySelectorAll('[role="treeitem"]')];
  const refilter = () => {
    renderSidebar();
    renderMarkers();
  };
  filter.addEventListener('input', refilter);
  filter.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      // The first table found, or its column when that is what matched.
      const [first, next] = [...treeShown.values()].filter((r) =>
        r.kind !== 'schema'
      );
      const row = first?.open === undefined ? next ?? first : first;
      if (row !== undefined) CHOOSE[row.kind](row);
    } else if (e.key === 'ArrowDown') rows()[0]?.focus();
    else if (e.key === 'Escape' && filter.value !== '') {
      filter.value = '';
      refilter();
    } else return;
    e.preventDefault();
  });
  list.addEventListener('keydown', (e) => {
    const row = treeShown.get(e.target.id);
    const act = TREE_KEYS[e.key];
    if (row === undefined || act === undefined) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const all = rows();
    act({ row, rows: all, i: all.indexOf(e.target) });
  });
  list.addEventListener('focusin', (e) => {
    if (!treeShown.has(e.target.id)) return;
    list.querySelector('[role="treeitem"][tabindex="0"]')
      ?.setAttribute('tabindex', '-1');
    e.target.setAttribute('tabindex', '0');
  });
  wireNewSchema();
}

/** The form that asks for the name of a new schema. The design file knows a
 * schema only by its tables, so a new one starts with a table. */
function wireNewSchema() {
  const form = $('nd-new-schema');
  const name = $('nd-new-schema-name');
  const error = $('nd-new-schema-error');
  const open = $('nd-new-schema-open');
  const show = (on) => {
    form.hidden = !on;
    open.setAttribute('aria-expanded', String(on));
    say('');
    name.value = '';
    (on ? name : open).focus();
  };
  const say = (text) => {
    error.textContent = text;
    error.hidden = text === '';
    name.setAttribute('aria-invalid', String(text !== ''));
  };
  open.addEventListener('click', () => show(form.hidden));
  $('nd-new-schema-cancel').addEventListener('click', () => show(false));
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') show(false);
  });
  name.addEventListener('input', () => say(''));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const schema = name.value.trim();
    if (schema === '') return say('Give the schema a name.');
    if (schemasOf(state.design).includes(schema)) {
      return say(`There is a schema ${schema} already.`);
    }
    show(false);
    add('TABLE', schema);
  });
}

function wireFiles() {
  $('nd-import-open').addEventListener(
    'click',
    () => openImport($('nd-file-trigger')),
  );
  $('nd-settings-open').addEventListener(
    'click',
    settled(() => {
      if (changeable()) openDialog($('nd-settings'), $('nd-file-trigger'));
    }),
  );
  $('nd-export').addEventListener(
    'click',
    settled(() => {
      if (!changeable()) return;
      const blob = new Blob([`${JSON.stringify(state.design, null, 2)}\n`], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'norm.design.json' });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }),
  );
  // A file is checked as soon as it is chosen, so a bad one is reported
  // before the replace question is asked.
  $('nd-import-file').addEventListener('change', async () => {
    const file = $('nd-import-file').files?.[0];
    const issues = file === undefined
      ? undefined
      : (await readDesignText(await file.text())).issues;
    $('nd-import-error').replaceChildren(
      ...(issues === undefined ? [] : [importAlert(issues)]),
    );
    $('nd-import-go').disabled = file === undefined || issues !== undefined;
  });
  $('nd-import-go').addEventListener('click', async () => {
    const file = $('nd-import-file').files?.[0];
    const out = $('nd-import-error');
    if (file === undefined) {
      out.replaceChildren(alertBox('Choose a file first.'));
      return;
    }
    const { design, issues } = await readDesignText(await file.text());
    if (issues !== undefined) return out.replaceChildren(importAlert(issues));
    out.replaceChildren();
    closeDialog($('nd-import'));
    diagram.reset();
    replaceDesign(design, {});
    toast(`Imported ${file.name}. Save to write it.`, 'success');
  });
  $('nd-conflict-cancel').addEventListener(
    'click',
    () => closeDialog($('nd-conflict')),
  );
  $('nd-conflict-reload').addEventListener('click', async () => {
    closeDialog($('nd-conflict'));
    const error = await loadDesign();
    if (error === undefined) toast('Reloaded the file from disk.', 'success');
    else toast(`Not reloaded: ${error}`, 'danger');
  });
  $('nd-conflict-overwrite').addEventListener('click', async () => {
    closeDialog($('nd-conflict'));
    const { status, data } = await api('GET', '/api/design');
    if (status !== 200) {
      return toast(`Not saved: ${data.error ?? `HTTP ${status}`}`, 'danger');
    }
    state.etag = data.etag;
    await save();
  });
  globalThis.addEventListener('beforeunload', (e) => {
    if (settleFields() && !state.dirty && !state.jsonEdited) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

function wire() {
  document.addEventListener('pointerdown', () => (pointerDown = true), true);
  // Rebuilds wait for the release and its click (see `show`).
  const release = () => {
    pointerDown = false;
    if (flushQueued) setTimeout(flush, 0);
  };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);

  diagram = createDiagram($('nd-diagram'), diagramEvents);
  $('nd-add-table').addEventListener('click', () => add('TABLE'));
  $('nd-add-table-item').addEventListener('click', () => add('TABLE'));
  $('nd-add-view').addEventListener('click', () => add('VIEW'));
  $('nd-add-query').addEventListener('click', () => add('QUERY'));
  $('nd-undo').addEventListener('click', () => step(undo));
  $('nd-redo').addEventListener('click', () => step(redo));
  $('nd-save').addEventListener('click', save);
  wireKeys();
  wireSidebar();
  wireFiles();
  // The design's name commits like the inspector's fields (kit.js): when
  // focus leaves it or Enter is pressed, if it differs from the design.
  commitOnLeave($('nd-design-name'), () => state.design.name, (v) => {
    const to = v.trim();
    if (to !== '') {
      commit({ ...state.design, name: to }, { what: 'design-name' });
    }
  });
  $('nd-json').addEventListener('input', () => (state.jsonEdited = true));
  $('nd-json-reset').addEventListener('click', () => {
    state.jsonEdited = false;
    state.jsonIssues = undefined;
    fillJson();
  });
  $('nd-json-apply').addEventListener('click', applyJson);
  $('nd-tabs').addEventListener(
    'click',
    (e) => uncoverView(e.target.closest('[role="tab"]')?.id),
  );
  $('nd-tabs').addEventListener(
    'tabs:change',
    (e) => setView(e.detail.tab.id.slice('tab-'.length)),
  );
}

/** Say on the empty canvas why there is no design to show. */
function refuse(title, text) {
  $('nd-diagram').hidden = true;
  $('nd-empty').hidden = false;
  $('nd-empty').replaceChildren(empty(title, text));
}

/** Read the token from the address (then drop it from there) and load. */
export async function start() {
  const fromHash = location.hash.slice(1);
  if (fromHash !== '') {
    sessionStorage.setItem(TOKEN_KEY, fromHash);
    history.replaceState(null, '', location.pathname + location.search);
  }
  // A new launch's address pasted into this tab changes only the hash.
  globalThis.addEventListener('hashchange', () => location.reload());
  state.token = sessionStorage.getItem(TOKEN_KEY) ?? '';
  wire();
  if (state.token === '') {
    return refuse(
      'No access token',
      'Open the address norm design printed in the terminal. It ends with a # and the token for this launch.',
    );
  }
  const catalogue = await api('GET', '/api/catalogue');
  if (catalogue.status !== 200) {
    return refuse(
      'The designer refused this page',
      'The token is from another launch. Open the address norm design printed this time.',
    );
  }
  state.catalogue = catalogue.data;
  const error = await loadDesign();
  if (error !== undefined) refuse('The file could not be read', error);
}

if (globalThis.document !== undefined) start();
