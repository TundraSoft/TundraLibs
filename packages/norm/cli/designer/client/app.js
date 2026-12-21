// The designer page: state, the API calls, and the wiring of the shell
// (toolbar, sidebar, tabs, problems) around the editor and the diagram.
import { renderDiagram, resetView } from './diagram.js';
import {
  rebuildRow,
  rebuildSection,
  renderColumnDetail,
  renderEditor,
} from './editor.js';
import {
  badge,
  closeDialog,
  codeBlock,
  commitOnLeave,
  el,
  empty,
  keepFocus,
  openDialog,
  settleFields,
  toast,
} from './kit.js';
import {
  addEntity,
  autoArrange,
  emptyDesign,
  findEntity,
  groupBySchema,
  isRenderable,
  kindOf,
  mergeRegions,
  noRegions,
  oneAtATime,
  parseIssuePath,
  regionsFor,
  renamePath,
  schemasOf,
  SECTIONS,
  setLayout,
} from './model.js';

const TOKEN_KEY = 'norm-design-token';
const CHECK_DELAY_MS = 400;
const TINTS = 6;

const state = {
  token: '',
  catalogue: undefined,
  design: emptyDesign(),
  etag: '',
  dirty: false,
  saved: undefined,
  raw: undefined,
  issues: [],
  selected: undefined,
  column: undefined,
  jsonEdited: false,
};

const $ = (id) => document.getElementById(id);

/**
 * `action`, run only once the focused field has committed its text
 * (`settleFields`): every action that reads the design goes through
 * here. While a field holds refused text the action does not run.
 */
const settled = (action) => (...args) =>
  settleFields() ? action(...args) : undefined;

/** Call the API. Resolves `{ status, data }`; never throws on an HTTP error. */
async function api(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: {
      'x-norm-design-token': state.token,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    // An empty or non-JSON body: the status says enough.
  }
  return { status: res.status, data };
}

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

let pointerDown = false;
let pending = noRegions();
let flushQueued = false;
let focusAfter;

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
  const scrolls = [
    ...document.querySelectorAll('.nd-panel, .nd-sidebar, .sheet__body'),
  ].map((n) => [n, n.scrollTop]);
  if (r.sidebar) renderSidebar();
  if (r.diagram) renderDiagramTab();
  const editor = $('nd-editor');
  if (r.sections.length === SECTIONS.length) {
    keepFocus(editor, () => renderEditor(editor, editorContext));
  } else {
    for (const s of r.sections) rebuildSection(editor, editorContext, s);
    if (!r.sections.includes('columns')) {
      for (const i of r.rows) rebuildRow(editorContext, i);
    }
  }
  if (r.sheet && state.column !== undefined && $('nd-column-sheet').open) {
    const detail = $('nd-column-detail');
    keepFocus(
      detail,
      () => renderColumnDetail(detail, editorContext, state.column),
    );
  }
  renderMarkers();
  for (const [n, top] of scrolls) n.scrollTop = top;
  if (focus === undefined) return;
  const node = document.getElementById(focus.id);
  node?.focus({ preventScroll: true });
  if (focus.select) node?.select?.();
}

/** The parts that follow every change: the Unsaved badge and the titles. */
function showStatus() {
  $('nd-raw').hidden = state.raw === undefined;
  $('nd-unsaved').classList.toggle('is-dirty', state.dirty);
  $('nd-title').textContent = `${state.design.name} · norm design`;
  document.title = `${
    state.dirty ? '• ' : ''
  }${state.design.name} · norm design`;
  if ($('nd-design-name') !== document.activeElement) {
    $('nd-design-name').value = state.design.name;
  }
}

/** Issue paths of the controls in the editor and the sheet follow a
 * rename (`from` and `to` are path prefixes). */
function renamePaths(from, to) {
  for (
    const node of document.querySelectorAll(
      '#nd-editor [data-path], #nd-column-detail [data-path]',
    )
  ) {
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

function renderSidebar() {
  const list = $('nd-entity-list');
  keepFocus(list, () => fillSidebar(list));
}

function fillSidebar(list) {
  if (state.design.entities.length === 0) {
    list.replaceChildren(
      el('p', { class: 'nd-muted', text: 'No entities yet.' }),
    );
    return;
  }
  const errors = errorsByEntity();
  list.replaceChildren(
    ...groupBySchema(state.design).map(({ schema, entities }) =>
      el(
        'div',
        { class: `nd-group nd-tint-${tintOf(schema)}` },
        el(
          'h3',
          { class: 'nd-group__title' },
          el('span', { class: 'nd-swatch', attrs: { 'aria-hidden': 'true' } }),
          el('span', { text: schema === '' ? 'Default schema' : schema }),
        ),
        el(
          'ul',
          { class: 'list-group list-group--sm', attrs: { role: 'list' } },
          entities.map((e) =>
            el(
              'li',
              {},
              el(
                'button',
                {
                  type: 'button',
                  class: e.key === state.selected
                    ? 'list-group__item list-group__item--active'
                    : 'list-group__item',
                  id: `nd-entity-${e.key}`,
                  attrs: {
                    'aria-current': e.key === state.selected
                      ? 'true'
                      : undefined,
                  },
                  on: { click: () => pickEntity(e.key, true) },
                },
                el(
                  'span',
                  { class: 'list-group__body' },
                  el('span', { class: 'list-group__label', text: e.key }),
                  el('span', { class: 'list-group__text', text: e.name }),
                ),
                el(
                  'span',
                  { class: 'list-group__badge' },
                  errors.has(e.key)
                    ? badge(String(errors.get(e.key)), 'danger')
                    : badge(kindOf(e).toLowerCase(), 'neutral'),
                ),
              ),
            )
          ),
        ),
      )
    ),
  );
}

function renderDiagramTab() {
  const container = $('nd-diagram');
  if (state.design.entities.length === 0) {
    container.replaceChildren(
      empty(
        'No tables yet',
        'Add the first table with the Table button in the toolbar, or import a design file. Each table gets an id column to start from.',
        el('button', {
          type: 'button',
          class: 'btn',
          text: 'Add a table',
          id: 'nd-empty-add',
          on: { click: () => add('TABLE') },
        }),
      ),
    );
    return;
  }
  renderDiagram(container, state.design, {
    selected: state.selected,
    errorKeys: new Set(errorsByEntity().keys()),
    tint: (e) => tintOf(e.dbSchema),
    onSelect: (key) => pickEntity(key, false),
    onOpen: (key) => pickEntity(key, true),
    onMove: (key, x, y) =>
      commit(setLayout(state.design, key, x, y), { what: 'layout' }),
  });
}

const editorContext = {
  get design() {
    return state.design;
  },
  get catalogue() {
    return state.catalogue;
  },
  get entityKey() {
    return state.selected;
  },
  commit,
  note: (message) => toast(message, 'info'),
  fail: (message) => toast(message, 'danger'),
  openColumn: (name) => {
    state.column = name;
    renderColumnDetail($('nd-column-detail'), editorContext, name);
    $('nd-column-sheet-title').textContent = `Column ${name}`;
  },
};

// The problem list keeps the item of an issue still there, focus and all:
// a check result reorders or drops items, never rebuilds the rest.
let problemKeys;
const problemItems = new Map();
let problemSeq = 0;

const issueKey = (i) =>
  [i.severity, i.path, i.code ?? '', i.message].join('\u0000');

function renderProblems() {
  const errors = state.issues.filter((i) => i.severity === 'error').length;
  const count = $('nd-problem-count');
  count.textContent = String(state.issues.length);
  count.className = errors > 0 ? 'count count--danger' : 'count';
  const keys = state.issues.map(issueKey);
  if (problemKeys !== undefined && keys.join('\u0001') === problemKeys) return;
  problemKeys = keys.join('\u0001');
  const list = $('nd-problem-list');
  if (keys.length === 0) {
    problemItems.clear();
    list.replaceChildren(
      el('p', { class: 'nd-muted', text: 'No problems found.' }),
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
    ul = el('ul', { class: 'list-group', attrs: { role: 'list' } });
    list.replaceChildren(ul);
  }
  keepFocus(ul, () => ul.replaceChildren(...nodes));
}

/** One issue; choosing it goes to its entity and field. */
const issueItem = (issue) =>
  el(
    'li',
    {},
    el(
      'button',
      {
        type: 'button',
        class: 'list-group__item nd-problem',
        id: `nd-problem-${++problemSeq}`,
        on: { click: () => goToIssue(issue.path) },
      },
      el(
        'span',
        { class: 'list-group__body' },
        el(
          'span',
          { class: 'list-group__label' },
          badge(
            issue.severity,
            issue.severity === 'error' ? 'danger' : 'warning',
          ),
          ' ',
          issue.message,
        ),
        el('span', {
          class: 'nd-problem__path',
          text: `${issue.path || '(design)'}${
            issue.code ? ` · ${issue.code}` : ''
          }`,
        }),
      ),
    ),
  );

/** Issues as a list, for the preview's refusal. */
const issueList = (issues) =>
  el(
    'ul',
    { class: 'list-group', attrs: { role: 'list' } },
    issues.map(issueItem),
  );

/** Error paths: the controls showing one are marked invalid. */
const errorPaths = () =>
  new Set(
    state.issues.filter((i) => i.severity === 'error').map((i) => i.path),
  );

/**
 * Show the current issues where they appear (the problem list, sidebar
 * counts, diagram cards, invalid controls) without rebuilding any control,
 * so a check result never disturbs what is being typed.
 */
function renderMarkers() {
  renderProblems();
  const errors = errorsByEntity();
  for (const e of state.design.entities) {
    const slot = document.getElementById(`nd-entity-${e.key}`)
      ?.querySelector('.list-group__badge');
    slot?.replaceChildren(
      errors.has(e.key)
        ? badge(String(errors.get(e.key)), 'danger')
        : badge(kindOf(e).toLowerCase(), 'neutral'),
    );
  }
  for (const card of document.querySelectorAll('#nd-diagram .dg-card')) {
    card.classList.toggle(
      'has-error',
      errors.has(card.getAttribute('data-key')),
    );
  }
  const paths = errorPaths();
  for (
    const node of document.querySelectorAll(
      '.nd-main [data-path], .sheet [data-path]',
    )
  ) {
    // A refused text keeps its own mark until it is fixed (kit.js).
    if (node.hasAttribute('data-refused')) continue;
    if (paths.has(node.getAttribute('data-path'))) {
      node.setAttribute('aria-invalid', 'true');
    } else node.removeAttribute('aria-invalid');
  }
}

// ------------------------------------------------------------------ changes

let checkTimer;

/**
 * Make `design` the current one. `change.what` names the change (see
 * `regionsFor`); `change.select` (a key, or null for none) changes the
 * selection; `change.rename` (`[from, to]` path prefixes) moves issue
 * paths; `change.focus` (`{ id, select }`) names the control to focus.
 */
function commit(design, change) {
  state.design = design;
  state.dirty = true;
  if (change.select !== undefined) state.selected = change.select ?? undefined;
  if (change.rename !== undefined) renamePaths(...change.rename);
  showStatus();
  show(regionsFor(change), change.focus);
  clearTimeout(checkTimer);
  checkTimer = setTimeout(check, CHECK_DELAY_MS);
}

async function check() {
  const { status, data } = await api('POST', '/api/check', {
    design: state.design,
  });
  if (status !== 200) return;
  state.issues = data.issues;
  renderMarkers();
}

const pickEntity = settled((key, openEditor) => {
  state.selected = key;
  if (openEditor) $('tab-editor').click();
  show(regionsFor({ what: 'entity' }));
});

function add(type) {
  const { design, key } = addEntity(state.design, type, state.catalogue);
  $('tab-editor').click();
  commit(design, {
    what: 'entity',
    select: key,
    focus: { id: 'ed-key', select: true },
  });
}

/** Select what an issue path names: the entity, and the field if shown. */
function goToIssue(path) {
  // The sheet hands focus back to its opener as it closes; move on after.
  const sheet = $('nd-problems-sheet');
  if (!sheet.open) return showIssue(path);
  sheet.addEventListener('close', () => setTimeout(() => showIssue(path), 0), {
    once: true,
  });
  closeDialog(sheet);
}

function showIssue(path) {
  const { entity, rest } = parseIssuePath(path);
  if (entity === undefined || findEntity(state.design, entity) === undefined) {
    if (path === 'name') {
      openDialog($('nd-settings'));
      $('nd-design-name').focus();
    } else $('tab-json').click();
    return;
  }
  $('tab-editor').click();
  if (entity !== state.selected) {
    state.selected = entity;
    show(regionsFor({ what: 'entity' }));
  }
  const find = (root, p) =>
    root.querySelector(`[data-path="${CSS.escape(p)}"]`);
  let node = find($('nd-editor'), path);
  if (node === null && rest[0] === 'columns' && rest.length > 2) {
    editorContext.openColumn(rest[1]);
    openDialog($('nd-column-sheet'));
    node = find($('nd-column-detail'), path);
  }
  for (let parts = path.split('.'); node === null && parts.length > 2;) {
    parts = parts.slice(0, -1);
    node = find($('nd-editor'), parts.join('.'));
  }
  if (node !== null) {
    node.scrollIntoView({ block: 'center' });
    node.focus({ preventScroll: true });
  }
}

// ------------------------------------------------------------- load / save

function loaded(data) {
  state.etag = data.etag;
  state.saved = data.design;
  state.issues = data.issues ?? [];
  state.dirty = false;
  state.jsonEdited = false;
  if (data.design !== undefined) {
    state.design = data.design;
    state.raw = undefined;
  } else {
    state.raw = data.text;
    state.design = emptyDesign();
    $('nd-json').value = data.text;
    $('tab-json').click();
    // The banner above the tabs appears after this click: re-measure the
    // tab indicator once it has.
    requestAnimationFrame(() =>
      $('tab-json').dispatchEvent(
        new CustomEvent('tabs:refresh', { bubbles: true }),
      )
    );
  }
  if (findEntity(state.design, state.selected) === undefined) {
    state.selected = state.design.entities[0]?.key;
  }
  showStatus();
  show(regionsFor({ what: 'entity' }));
}

async function loadDesign() {
  const { status, data } = await api('GET', '/api/design');
  if (status !== 200) throw new Error(data.error ?? `HTTP ${status}`);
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
      'Fix the file in the JSON tab and apply it before saving.',
      'warning',
    );
    return false;
  }
  const sent = state.design;
  const { status, data } = await api('PUT', '/api/design', {
    design: sent,
  }, {
    'if-match': state.etag,
  });
  if (status === 200) {
    state.etag = data.etag;
    state.saved = sent;
    state.dirty = state.design !== sent;
    if (!state.dirty) state.issues = data.issues;
    toast(
      data.issues.some((i) => i.severity === 'error')
        ? 'Saved. The design still has problems norm generate will refuse.'
        : 'Saved.',
      'success',
    );
    showStatus();
    renderMarkers();
    return true;
  } else if (status === 409) {
    openDialog($('nd-conflict'));
  } else if (status === 422) {
    state.issues = data.issues;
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

function replaceDesign(design) {
  state.raw = undefined;
  state.jsonEdited = false;
  commit(design, { what: 'entity', select: design.entities[0]?.key ?? null });
}

/** Parse `text` as a design the editor can show; a message when not. */
function readDesignText(text) {
  let design;
  try {
    design = JSON.parse(text);
  } catch (e) {
    return { error: `Not valid JSON: ${e.message}` };
  }
  if (!isRenderable(design)) {
    return {
      error:
        'Not a design the editor can show: it needs a name, and entities that each have a key and a columns list of named columns.',
    };
  }
  return { design };
}

const alertBox = (message) =>
  el(
    'div',
    { class: 'alert alert--danger', attrs: { role: 'alert' } },
    el(
      'div',
      { class: 'alert__body' },
      el('div', { class: 'alert__text', text: message }),
    ),
  );

// -------------------------------------------------------------------- tabs

async function refreshPreview() {
  const box = $('nd-preview');
  if (state.raw !== undefined) {
    box.replaceChildren(
      el('p', {
        class: 'nd-muted',
        text: 'Fix the file in the JSON tab first.',
      }),
    );
    return;
  }
  box.replaceChildren(el('p', { class: 'nd-muted', text: 'Generating…' }));
  const { status, data } = await api('POST', '/api/preview', {
    design: state.design,
  });
  if (status === 422) {
    box.replaceChildren(
      alertBox(
        'The design breaks the file format, so nothing can be generated:',
      ),
      issueList(data.issues),
    );
    return;
  }
  if (status !== 200) {
    box.replaceChildren(
      alertBox(`Preview failed: ${data.error ?? `HTTP ${status}`}`),
    );
    return;
  }
  box.replaceChildren(
    ...(data.notes.length > 0
      ? [
        el(
          'ul',
          { class: 'nd-muted' },
          data.notes.map((n) => el('li', { text: n })),
        ),
      ]
      : []),
    ...Object.entries(data.files).map(([name, text]) =>
      codeBlock(name, text, 'ts')
    ),
  );
}

function fillJson() {
  if (state.jsonEdited) return;
  $('nd-json').value = state.raw ?? JSON.stringify(state.design, null, 2);
  $('nd-json-error').replaceChildren();
}

// ------------------------------------------------------------------- start

function wire() {
  document.addEventListener('pointerdown', () => (pointerDown = true), true);
  // Rebuilds wait for the release and its click (see `show`).
  const release = () => {
    pointerDown = false;
    if (flushQueued) setTimeout(flush, 0);
  };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);

  $('nd-add-table').addEventListener('click', () => add('TABLE'));
  $('nd-add-view').addEventListener('click', () => add('VIEW'));
  $('nd-add-query').addEventListener('click', () => add('QUERY'));
  $('nd-save').addEventListener('click', save);
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      save();
    }
  });
  $('nd-export').addEventListener(
    'click',
    settled(() => {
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
  // The import prompt opens only once the focused field has committed
  // (capture: before the kit's opener sees the click).
  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('[data-modal-open="#nd-import"]')) return;
    if (settleFields()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  // A file is checked as soon as it is chosen, so a bad one is reported
  // before the replace question is asked.
  $('nd-import-file').addEventListener('change', async () => {
    const file = $('nd-import-file').files?.[0];
    const error = file === undefined
      ? undefined
      : readDesignText(await file.text()).error;
    $('nd-import-error').replaceChildren(
      ...(error === undefined ? [] : [alertBox(error)]),
    );
    $('nd-import-go').disabled = error !== undefined;
  });
  $('nd-import-go').addEventListener('click', async () => {
    const file = $('nd-import-file').files?.[0];
    const out = $('nd-import-error');
    if (file === undefined) {
      out.replaceChildren(alertBox('Choose a file first.'));
      return;
    }
    const { design, error } = readDesignText(await file.text());
    if (error !== undefined) {
      out.replaceChildren(alertBox(error));
      return;
    }
    out.replaceChildren();
    closeDialog($('nd-import'));
    replaceDesign(design);
    toast(`Imported ${file.name}. Save to write it.`, 'success');
  });
  // The design's name commits like the editor's fields (kit.js): when
  // focus leaves it or Enter is pressed, if it differs from the design.
  commitOnLeave($('nd-design-name'), () => state.design.name, (v) => {
    const to = v.trim();
    if (to !== '') {
      commit({ ...state.design, name: to }, { what: 'design-name' });
    }
  });
  $('nd-arrange').addEventListener(
    'click',
    () =>
      commit(autoArrange(state.design, { reset: true }), { what: 'layout' }),
  );
  $('nd-recenter').addEventListener('click', () => {
    resetView();
    renderDiagramTab();
  });
  $('nd-preview-refresh').addEventListener('click', settled(refreshPreview));
  $('nd-json').addEventListener('input', () => (state.jsonEdited = true));
  $('nd-json-reset').addEventListener('click', () => {
    state.jsonEdited = false;
    fillJson();
  });
  $('nd-json-apply').addEventListener('click', () => {
    const { design, error } = readDesignText($('nd-json').value);
    if (error !== undefined) {
      $('nd-json-error').replaceChildren(alertBox(error));
      return;
    }
    $('nd-json-error').replaceChildren();
    replaceDesign(design);
    toast('Applied the JSON.', 'success');
  });
  $('nd-tabs').addEventListener('tabs:change', (e) => {
    const id = e.detail?.tab?.id;
    // Typing still in a field shows in Preview and JSON; refused text
    // keeps the editor in front, its field focused.
    if (id === 'tab-preview' || id === 'tab-json') {
      if (!settleFields()) {
        $('tab-editor').click();
        settleFields();
        return;
      }
    }
    if (id === 'tab-preview') refreshPreview();
    if (id === 'tab-json') fillJson();
    if (id === 'tab-diagram') renderDiagramTab();
  });
  // The row stays while its sheet is open (details only patch it), so the
  // kit hands focus back to the row's Details button as the sheet closes.
  $('nd-column-sheet').addEventListener('close', () => {
    state.column = undefined;
  });
  $('nd-conflict-cancel').addEventListener(
    'click',
    () => closeDialog($('nd-conflict')),
  );
  $('nd-conflict-reload').addEventListener('click', async () => {
    closeDialog($('nd-conflict'));
    await loadDesign();
    toast('Reloaded the file from disk.', 'success');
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
    if (settleFields() && !state.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });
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
    $('nd-editor').replaceChildren();
    $('nd-diagram').replaceChildren(empty(
      'No access token',
      'Open the address norm design printed in the terminal. It ends with a # and the token for this launch.',
    ));
    return;
  }
  const catalogue = await api('GET', '/api/catalogue');
  if (catalogue.status !== 200) {
    $('nd-diagram').replaceChildren(empty(
      'The designer refused this page',
      'The token is from another launch. Open the address norm design printed this time.',
    ));
    return;
  }
  state.catalogue = catalogue.data;
  await loadDesign();
}

if (globalThis.document !== undefined) start();
