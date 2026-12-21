// The designer page: state, the API calls, and the wiring of the shell
// (toolbar, sidebar, tabs, problems) around the editor and the diagram.
import { renderDiagram, resetView } from './diagram.js';
import { renderColumnDetail, renderEditor } from './editor.js';
import {
  badge,
  closeDialog,
  codeBlock,
  el,
  empty,
  hasUncommitted,
  openDialog,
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
  oneAtATime,
  parseIssuePath,
  schemasOf,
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

// A re-render replaces the controls. One that lands between a pointer
// press and its release would swallow the click, so it waits for the
// release when a pointer is down.
let pointerDown = false;
let renderQueued = false;
let focusAfter;

/** `focus`: `{ id, select }`, the control to focus after (its text
 * selected with `select`). */
function scheduleRender(focus) {
  if (focus !== undefined) focusAfter = focus;
  if (renderQueued) return;
  renderQueued = true;
  if (!pointerDown) setTimeout(flushRender, 0);
}

function flushRender() {
  if (!renderQueued) return;
  renderQueued = false;
  render();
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
                  on: { click: () => selectEntity(e.key, true) },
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
    onSelect: (key) => selectEntity(key, false),
    onOpen: (key) => selectEntity(key, true),
    onMove: (key, x, y) => commit(setLayout(state.design, key, x, y)),
  });
}

const editorContext = () => ({
  get design() {
    return state.design;
  },
  catalogue: state.catalogue,
  entityKey: state.selected,
  commit,
  rerender: () => scheduleRender(),
  note: (message) => toast(message, 'info'),
  fail: (message) => {
    toast(message, 'danger');
    scheduleRender();
  },
  openColumn: (name) => {
    state.column = name;
    renderColumnDetail($('nd-column-detail'), editorContext(), name);
    $('nd-column-sheet-title').textContent = `Column ${name}`;
  },
});

function renderProblems() {
  const errors = state.issues.filter((i) => i.severity === 'error').length;
  const count = $('nd-problem-count');
  count.textContent = String(state.issues.length);
  count.className = errors > 0 ? 'count count--danger' : 'count';
  const list = $('nd-problem-list');
  if (state.issues.length === 0) {
    list.replaceChildren(
      el('p', { class: 'nd-muted', text: 'No problems found.' }),
    );
    return;
  }
  list.replaceChildren(issueList(state.issues));
}

/** Issues as a list; choosing one goes to its entity and field. */
const issueList = (issues) =>
  el(
    'ul',
    { class: 'list-group', attrs: { role: 'list' } },
    issues.map((issue) =>
      el(
        'li',
        {},
        el(
          'button',
          {
            type: 'button',
            class: 'list-group__item nd-problem',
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
      )
    ),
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
    if (paths.has(node.getAttribute('data-path'))) {
      node.setAttribute('aria-invalid', 'true');
    } else node.removeAttribute('aria-invalid');
  }
}

function render() {
  // The control being edited survives the rebuild: its replacement (the
  // control with the same id) gets focus, any typing not yet reported,
  // and the caret or selection.
  const active = document.activeElement;
  const typed = active?.id && hasUncommitted(active) ? active.value : undefined;
  let caret;
  try {
    caret = [active.selectionStart, active.selectionEnd];
  } catch {
    caret = undefined;
  }
  const scrolls = [
    ...document.querySelectorAll('.nd-panel, .nd-sidebar, .sheet__body'),
  ]
    .map((n) => [n, n.scrollTop]);
  $('nd-raw').hidden = state.raw === undefined;
  $('nd-unsaved').classList.toggle('is-dirty', state.dirty);
  $('nd-title').textContent = `${state.design.name} · norm design`;
  document.title = `${
    state.dirty ? '• ' : ''
  }${state.design.name} · norm design`;
  if ($('nd-design-name') !== active) {
    $('nd-design-name').value = state.design.name;
  }
  renderSidebar();
  renderDiagramTab();
  renderEditor($('nd-editor'), editorContext());
  if (state.column !== undefined && $('nd-column-sheet').open) {
    renderColumnDetail($('nd-column-detail'), editorContext(), state.column);
  }
  renderMarkers();
  for (const [n, top] of scrolls) n.scrollTop = top;
  const wanted = focusAfter;
  focusAfter = undefined;
  const node = document.getElementById(wanted?.id ?? active?.id ?? '');
  if (node === null) return;
  if (wanted === undefined && typed !== undefined && node.value !== typed) {
    node.value = typed;
  }
  if (node !== document.activeElement) node.focus({ preventScroll: true });
  if (wanted?.select) node.select?.();
  else if (wanted === undefined && caret?.[0] != null) {
    try {
      node.setSelectionRange(caret[0], caret[1]);
    } catch {
      // Not a text control.
    }
  }
}

// ------------------------------------------------------------------ changes

let checkTimer;

/** Make `design` the current one; `select` (a key, or null for none)
 * changes the selection; `focus` (`{ id, select }`) names the control to
 * focus after. */
function commit(design, select, focus) {
  state.design = design;
  state.dirty = true;
  if (select !== undefined) state.selected = select ?? undefined;
  scheduleRender(focus);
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

function selectEntity(key, openEditor) {
  state.selected = key;
  if (openEditor) $('tab-editor').click();
  scheduleRender();
}

function add(type) {
  const { design, key } = addEntity(state.design, type, state.catalogue);
  $('tab-editor').click();
  commit(design, key, { id: 'ed-key', select: true });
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
  state.selected = entity;
  $('tab-editor').click();
  render();
  const find = (root, p) =>
    root.querySelector(`[data-path="${CSS.escape(p)}"]`);
  let node = find($('nd-editor'), path);
  if (node === null && rest[0] === 'columns' && rest.length > 2) {
    editorContext().openColumn(rest[1]);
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
  render();
}

async function loadDesign() {
  const { status, data } = await api('GET', '/api/design');
  if (status !== 200) throw new Error(data.error ?? `HTTP ${status}`);
  loaded(data);
}

// One save at a time: a Save pressed during another waits for it, then
// sends with the etag it returned, or does nothing when that save failed
// or nothing changed since.
const save = oneAtATime(saveNow);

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
    scheduleRender();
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
  scheduleRender();
  return false;
}

function replaceDesign(design) {
  state.raw = undefined;
  state.jsonEdited = false;
  commit(design, design.entities[0]?.key ?? null);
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
  document.addEventListener('pointerup', () => {
    pointerDown = false;
    if (renderQueued) setTimeout(flushRender, 0);
  }, true);
  document.addEventListener('pointercancel', () => (pointerDown = false), true);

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
  $('nd-export').addEventListener('click', () => {
    const blob = new Blob([`${JSON.stringify(state.design, null, 2)}\n`], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: 'norm.design.json' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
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
  $('nd-design-name').addEventListener('change', (e) => {
    commit({ ...state.design, name: e.target.value.trim() });
  });
  $('nd-arrange').addEventListener(
    'click',
    () => commit(autoArrange(state.design, { reset: true })),
  );
  $('nd-recenter').addEventListener('click', () => {
    resetView();
    renderDiagramTab();
  });
  $('nd-preview-refresh').addEventListener('click', refreshPreview);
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
    if (id === 'tab-preview') refreshPreview();
    if (id === 'tab-json') fillJson();
    if (id === 'tab-diagram') renderDiagramTab();
  });
  // An edit committed as the sheet closes rebuilds the row, so focus goes
  // back to the row's Details button by id, not to the old opener.
  $('nd-column-sheet').addEventListener('close', () => {
    const name = state.column;
    state.column = undefined;
    const columns = findEntity(state.design, state.selected)?.columns ?? [];
    const i = columns.findIndex((c) => c.name === name);
    if (i >= 0) scheduleRender({ id: `ed-col-${i}-details` });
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
    if (!state.dirty) return;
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
