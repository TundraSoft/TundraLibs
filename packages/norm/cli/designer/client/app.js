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

function scheduleRender(focusId) {
  if (focusId !== undefined) focusAfter = focusId;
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
  list.replaceChildren(
    el(
      'ul',
      { class: 'list-group', attrs: { role: 'list' } },
      state.issues.map((issue) =>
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
    ),
  );
}

function render() {
  const active = document.activeElement?.id;
  const scrolls = [
    ...document.querySelectorAll('.nd-panel, .nd-sidebar, .sheet__body'),
  ]
    .map((n) => [n, n.scrollTop]);
  $('nd-raw').hidden = state.raw === undefined;
  $('nd-unsaved').hidden = !state.dirty;
  $('nd-title').textContent = `${state.design.name} · norm design`;
  document.title = `${
    state.dirty ? '• ' : ''
  }${state.design.name} · norm design`;
  if ($('nd-design-name') !== document.activeElement) {
    $('nd-design-name').value = state.design.name;
  }
  renderSidebar();
  renderDiagramTab();
  renderEditor($('nd-editor'), editorContext());
  if (state.column !== undefined && $('nd-column-sheet').open) {
    renderColumnDetail($('nd-column-detail'), editorContext(), state.column);
  }
  renderProblems();
  for (const [n, top] of scrolls) n.scrollTop = top;
  const target = focusAfter ?? active;
  focusAfter = undefined;
  const node = target ? document.getElementById(target) : null;
  if (node && node !== document.activeElement) {
    node.focus({ preventScroll: true });
  }
}

// ------------------------------------------------------------------ changes

let checkTimer;

/** Make `design` the current one; `select` (a key, or null for none)
 * changes the selection, `focusId` names the control to focus after. */
function commit(design, select, focusId) {
  state.design = design;
  state.dirty = true;
  if (select !== undefined) state.selected = select ?? undefined;
  scheduleRender(focusId);
  clearTimeout(checkTimer);
  checkTimer = setTimeout(check, CHECK_DELAY_MS);
}

async function check() {
  const { status, data } = await api('POST', '/api/check', {
    design: state.design,
  });
  if (status !== 200) return;
  state.issues = data.issues;
  scheduleRender();
}

function selectEntity(key, openEditor) {
  state.selected = key;
  if (openEditor) $('tab-editor').click();
  scheduleRender();
}

function add(type) {
  const { design, key } = addEntity(state.design, type, state.catalogue);
  $('tab-editor').click();
  commit(design, key, 'ed-key');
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

async function save() {
  if (state.raw !== undefined) {
    toast(
      'Fix the file in the JSON tab and apply it before saving.',
      'warning',
    );
    return;
  }
  const { status, data } = await api('PUT', '/api/design', {
    design: state.design,
  }, {
    'if-match': state.etag,
  });
  if (status === 200) {
    state.etag = data.etag;
    state.issues = data.issues;
    state.dirty = false;
    toast(
      data.issues.some((i) => i.severity === 'error')
        ? 'Saved. The design still has problems norm generate will refuse.'
        : 'Saved.',
      'success',
    );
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
  if (status !== 200) {
    box.replaceChildren(alertBox(
      status === 422
        ? 'The design breaks the file format, so nothing can be generated. See Problems.'
        : `Preview failed: ${data.error ?? `HTTP ${status}`}`,
    ));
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
  $('nd-column-sheet').addEventListener(
    'close',
    () => (state.column = undefined),
  );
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
    if (state.dirty) e.preventDefault();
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
