// DOM builders for the @tundralibs/ui markup the designer uses, written
// to match each component's documented HTML so the kit's script (which
// watches the document) wires them up. Text is always set as textContent
// or a DOM property, never parsed as HTML.

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Create an element. `props`: `class`, `text`, `attrs` (attributes),
 * `on` (event → handler); any other key is set as a DOM property.
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'attrs') {
      for (const [a, av] of Object.entries(v)) {
        if (av !== undefined && av !== null && av !== false) {
          node.setAttribute(a, av === true ? '' : String(av));
        }
      }
    } else if (k === 'on') {
      for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    } else node[k] = v;
  }
  node.append(
    ...children.flat().filter((c) =>
      c !== null && c !== undefined && c !== false
    ),
  );
  return node;
}

/** An SVG element with attributes. */
export function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v));
  }
  node.append(...children.filter(Boolean));
  return node;
}

/** A kit icon from the same-origin sprite. */
export function icon(name, size = 16) {
  return svg(
    'svg',
    { width: size, height: size, 'aria-hidden': 'true' },
    svg('use', { href: `/ui/icons.svg#icon-${name}` }),
  );
}

/**
 * A kit Button. `variant`: outline, ghost, danger…; `iconOnly` keeps
 * the label for screen readers only.
 */
export function button(label, opts = {}) {
  const classes = ['btn'];
  if (opts.variant) classes.push(`btn--${opts.variant}`);
  if (opts.size) classes.push(`btn--${opts.size}`);
  if (opts.iconOnly) classes.push('btn--icon');
  return el(
    'button',
    {
      type: 'button',
      class: classes.join(' '),
      id: opts.id,
      disabled: opts.disabled,
      attrs: {
        ...(opts.iconOnly ? { 'data-tip': label } : {}),
        ...opts.attrs,
      },
      on: opts.onClick ? { click: opts.onClick } : undefined,
    },
    opts.icon ? icon(opts.icon, opts.size === 'sm' ? 14 : 16) : null,
    opts.iconOnly ? el('span', { class: 'sr-only', text: label }) : label,
  );
}

/** The native options of a `select()`; those naming the same `group` in a
 * row share an `<optgroup>`. */
function nativeOptions(options, value) {
  const out = [];
  let group;
  for (const o of options) {
    const node = el('option', {
      value: o.value,
      selected: o.value === value,
      text: o.label,
    });
    if (o.group === undefined) out.push(node);
    else {
      if (group?.label !== o.group) {
        group = el('optgroup', { label: o.group });
        out.push(group);
      }
      group.append(node);
    }
  }
  return out;
}

/**
 * A kit Select (`components/select`): a native `<select>` carrying the
 * value and the combobox UI the kit's script keeps in step with it.
 * `options`: `{ value, label, group? }`. `onChange(value)` runs on a pick.
 */
export function select(opts) {
  const { id, options } = opts;
  const value = opts.value ?? '';
  const picked = options.find((o) => o.value === value);
  const native = el(
    'select',
    {
      class: 'select__native',
      id: `${id}-native`,
      disabled: opts.disabled,
      attrs: { 'aria-label': opts.ariaLabel, 'data-validate-proxy': `#${id}` },
      on: opts.onChange
        ? { change: (e) => opts.onChange(e.target.value) }
        : undefined,
    },
    // Like the kit's own Select: a placeholder is a disabled empty first
    // option, so the native value starts empty and every pick changes it.
    opts.placeholder !== undefined && picked === undefined
      ? el('option', {
        value: '',
        disabled: true,
        selected: true,
        text: opts.placeholder,
      })
      : null,
    nativeOptions(options, value),
  );
  const placeholder = opts.placeholder;
  const text = picked?.label ?? placeholder ?? '';
  const field = el(
    'div',
    { class: 'combobox__field' },
    el('input', {
      type: 'hidden',
      value,
      attrs: { 'data-combobox-value': true },
    }),
    el(
      'button',
      {
        type: 'button',
        class: 'combobox__input select__button',
        id,
        disabled: opts.disabled,
        attrs: {
          role: 'combobox',
          'aria-haspopup': 'listbox',
          'aria-expanded': 'false',
          'aria-controls': `${id}-listbox`,
          'aria-label': opts.ariaLabel,
          'data-placeholder': placeholder,
          'data-path': opts.path,
        },
      },
      el('span', {
        class: picked
          ? 'select__text'
          : 'select__text select__text--placeholder',
        text,
        attrs: { 'data-select-text': true },
      }),
    ),
    el('span', { class: 'combobox__caret' }, icon('chevronDown', 15)),
  );
  const search = options.length > 8
    ? el(
      'div',
      { class: 'combobox__search' },
      icon('search', 14),
      el('input', {
        type: 'search',
        class: 'combobox__search-input',
        id: `${id}-search`,
        placeholder: 'Search…',
        autocomplete: 'off',
        spellcheck: false,
        attrs: {
          form: `${id}-search-scope`,
          'aria-label': 'Search options',
          'aria-controls': `${id}-listbox`,
          'data-combobox-search': true,
          'data-validate-skip': true,
        },
      }),
    )
    : null;
  const optionRow = (o, i) =>
    el(
      'div',
      {
        class: 'combobox__option',
        id: i === undefined ? undefined : `${id}-opt-${i}`,
        attrs: {
          role: 'option',
          'aria-selected': String(o?.value === value && o !== undefined),
          'data-value': o?.value ?? '',
        },
      },
      el('span', { class: 'combobox__option-label', text: o?.label ?? '' }),
      el('span', {
        class: 'combobox__check',
        attrs: { 'aria-hidden': 'true' },
      }),
    );
  const listbox = el(
    'div',
    {
      class: 'combobox__options',
      id: `${id}-listbox`,
      attrs: { role: 'listbox' },
    },
    options.flatMap((o, i) => [
      o.group !== undefined && o.group !== options[i - 1]?.group
        ? el('div', {
          class: 'combobox__group',
          text: o.group,
          attrs: { role: 'presentation' },
        })
        : null,
      optionRow(o, i),
    ]),
    el(
      'div',
      { class: 'combobox__hints' },
      el('span', { text: '↑↓ navigate' }),
      el('span', { text: '↵ select' }),
      el('span', {
        class: 'combobox__count',
        text: `${options.length} ${options.length === 1 ? 'match' : 'matches'}`,
      }),
    ),
  );
  const template = el('template', { attrs: { 'data-select-option': true } });
  template.content.append(optionRow(undefined));
  const classes = ['select'];
  if (opts.size) classes.push(`select--${opts.size}`);
  if (opts.fit) classes.push('select--fit');
  return el(
    'div',
    {
      class: classes.join(' '),
      attrs: { 'data-select': true, 'data-validate-group': true },
    },
    native,
    el(
      'div',
      {
        class: 'combobox select__ui',
        attrs: { 'data-combobox': true, 'data-select-ui': true },
      },
      el(
        'div',
        { class: 'combobox__anchor' },
        field,
        el(
          'div',
          {
            class: 'combobox__list combobox__list--popup',
            id: `${id}-list`,
            hidden: true,
          },
          search,
          listbox,
        ),
      ),
    ),
    template,
  );
}

/**
 * A kit Combobox that takes free text with suggestions
 * (`components/combobox`, creatable). `onCommit(text)` runs when the
 * text is picked, created, or left and differs from `read()`.
 */
export function suggestInput(opts) {
  const { id, suggestions } = opts;
  const input = el('input', {
    class: 'combobox__input',
    id,
    type: 'text',
    value: opts.value ?? '',
    autocomplete: 'off',
    placeholder: opts.placeholder,
    attrs: {
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-controls': `${id}-list`,
      'aria-autocomplete': 'list',
      'data-path': opts.path,
    },
  });
  // The kit puts back a text that is neither its value nor its new one, on
  // the press that leaves the field, before focus moves. Naming the typed
  // text as the new one keeps it for the commit that follows.
  const twin = el('input', {
    type: 'hidden',
    value: '',
    attrs: { 'data-combobox-new': true },
  });
  const keep = () => (twin.value = input.value.trim());
  const commit = () => {
    TYPED.delete(input);
    if (!input.isConnected || input.value.trim() === opts.read()) return;
    opts.onCommit(input.value.trim());
    keep();
  };
  FIELDS.set(input, { report: commit, read: opts.read });
  input.addEventListener('input', () => {
    TYPED.add(input);
    setTimeout(keep, 0);
  });
  const root = el(
    'div',
    {
      class: 'combobox combobox--sm',
      attrs: { 'data-combobox': true, 'data-combobox-creatable': true },
      on: {
        'combobox:pick': () => setTimeout(commit, 0),
        'combobox:create': () => setTimeout(commit, 0),
        focusout: (e) => {
          if (!root.contains(e.relatedTarget)) commit();
        },
      },
    },
    el(
      'div',
      { class: 'combobox__anchor' },
      el(
        'div',
        { class: 'combobox__field' },
        el('input', {
          type: 'hidden',
          value: input.value,
          attrs: { 'data-combobox-value': true },
        }),
        twin,
        input,
        el('span', { class: 'combobox__caret' }, icon('chevronDown', 15)),
      ),
      el(
        'div',
        {
          class: 'combobox__list',
          id: `${id}-list`,
          hidden: true,
          attrs: { role: 'listbox', 'aria-label': opts.ariaLabel },
        },
        suggestions.map((s, i) =>
          el(
            'div',
            {
              class: 'combobox__option',
              id: `${id}-opt-${i}`,
              attrs: {
                role: 'option',
                'aria-selected': 'false',
                'data-value': s,
              },
            },
            el('span', { class: 'combobox__option-label', text: s }),
            el('span', {
              class: 'combobox__check',
              attrs: { 'aria-hidden': 'true' },
            }),
          )
        ),
      ),
    ),
  );
  const create = el('template', {
    attrs: { 'data-combobox-create-template': true },
  });
  create.content.append(
    el(
      'div',
      {
        class: 'combobox__option combobox__option--create',
        id: `${id}-opt-create`,
        attrs: {
          role: 'option',
          'aria-selected': 'false',
          'data-combobox-create': true,
          'data-value': '',
          'data-label-create': 'Use "{value}"',
        },
      },
      el('span', {
        class: 'combobox__option-lead',
        attrs: { 'aria-hidden': 'true' },
      }, icon('plus', 15)),
      el('span', { class: 'combobox__option-label', text: 'Use ""' }),
    ),
  );
  root.append(create);
  return root;
}

/** A kit Switch, with an optional `hint` under its label. `onChange(checked)`
 * runs on a toggle. */
export function switchControl(opts) {
  const { id, hint } = opts;
  const label = el('span', {
    class: 'switch__label',
    id: `${id}-text`,
    text: opts.label,
  });
  return el(
    'label',
    { class: 'switch switch--sm' },
    el('input', {
      type: 'checkbox',
      class: 'switch__input',
      id,
      checked: opts.checked === true,
      disabled: opts.disabled,
      attrs: {
        role: 'switch',
        'aria-labelledby': `${id}-text`,
        'aria-describedby': hint ? `${id}-switch-hint` : undefined,
        'data-path': opts.path,
      },
      on: { change: (e) => opts.onChange(e.target.checked) },
    }),
    el(
      'span',
      { class: 'switch__track' },
      el('span', { class: 'switch__thumb' }),
    ),
    hint
      ? el(
        'span',
        { class: 'switch__text' },
        label,
        el('span', {
          class: 'switch__hint',
          id: `${id}-switch-hint`,
          text: hint,
        }),
      )
      : label,
  );
}

/** A kit Toggle: a small button that is pressed or not. `onChange(pressed)`
 * runs on a press; the caller sets `aria-pressed` to what became of it. */
export function toggle(opts) {
  return el(
    'button',
    {
      type: 'button',
      class: `toggle toggle--sm ${opts.class ?? ''}`,
      id: opts.id,
      attrs: {
        'aria-pressed': String(opts.pressed === true),
        'aria-label': opts.label,
        'data-tip': opts.tip,
        'data-path': opts.path,
      },
      on: {
        click: (e) =>
          opts.onChange(
            e.currentTarget.getAttribute('aria-pressed') !== 'true',
          ),
      },
    },
    opts.icon
      ? el(
        'span',
        { class: 'toggle__icon', attrs: { 'aria-hidden': 'true' } },
        icon(opts.icon, 14),
      )
      : el('span', { attrs: { 'aria-hidden': 'true' }, text: opts.text }),
  );
}

/** A kit Dropdown menu behind an icon button. `items`: `{ id, label, icon,
 * danger, attrs, onClick }`. */
export function menu(opts) {
  const { id } = opts;
  return el(
    'div',
    { class: 'dropdown', id },
    el(
      'button',
      {
        type: 'button',
        class: 'dropdown__trigger btn btn--ghost btn--sm btn--icon',
        id: `${id}-trigger`,
        attrs: {
          'data-toggle': `#${id}-panel`,
          'aria-expanded': 'false',
          'aria-controls': `${id}-panel`,
          'aria-haspopup': 'menu',
          'data-tip': opts.label,
        },
      },
      icon(opts.icon, 16),
      el('span', { class: 'sr-only', text: opts.label }),
    ),
    el(
      'div',
      {
        class: 'dropdown__panel dropdown__panel--end',
        id: `${id}-panel`,
        hidden: true,
        attrs: { 'data-toggle-panel': true, 'data-dropdown-focus-first': true },
      },
      el(
        'div',
        {
          class: 'dropdown__body',
          attrs: { role: 'menu', 'aria-label': opts.label },
        },
        el(
          'ul',
          { class: 'menu__list menu__list--sm', attrs: { role: 'none' } },
          opts.items.map((item) =>
            el(
              'li',
              { attrs: { role: 'none' } },
              el(
                'button',
                {
                  type: 'button',
                  class: `menu__link${
                    item.danger ? ' menu__link--danger' : ''
                  }`,
                  id: item.id,
                  attrs: { role: 'menuitem', ...item.attrs },
                  on: { click: item.onClick },
                },
                el('span', { class: 'menu__icon' }, icon(item.icon, 16)),
                el('span', { class: 'menu__link-label', text: item.label }),
              ),
            )
          ),
        ),
      ),
    ),
  );
}

/** A kit Collapsible. `meta` is a short text beside the title. */
export function collapsible(opts, ...content) {
  return el(
    'details',
    { class: 'collapsible nd-fold', id: opts.id, open: opts.open },
    el(
      'summary',
      { class: 'collapsible__trigger' },
      el('h3', { class: 'collapsible__heading', text: opts.title }),
      opts.meta
        ? el('span', { class: 'collapsible__meta', text: opts.meta })
        : null,
      el(
        'span',
        { class: 'collapsible__icon', attrs: { 'aria-hidden': 'true' } },
        icon('chevronDown', 14),
      ),
    ),
    el(
      'div',
      { class: 'collapsible__panel', id: `${opts.id}-panel` },
      el('div', { class: 'collapsible__inner' }, content),
    ),
  );
}

/** Each text field of the design: `report` its text (see `commitOnLeave`),
 * and `read` the design's value as text. */
const FIELDS = new WeakMap();
/** Fields typed into since they last reported. */
const TYPED = new WeakSet();
/** Fields whose text was refused and is still shown. */
const REFUSED = new Set();
/** Whether a rebuild is replacing controls (see `keepFocus`). */
let rebuilding = false;

/**
 * Whether undo belongs to the text in `node`, not to the design: a field
 * of the design holding text it has not committed, or any other text
 * field that is not empty.
 */
export function hasOwnUndo(node) {
  if (!node?.matches?.(TEXTUAL)) return false;
  const field = FIELDS.get(node);
  return field === undefined ? node.value !== '' : node.value !== field.read();
}

/** Open the tab that `node` is on, when another one is shown. */
function reveal(node) {
  const tab = node.closest('[role="tabpanel"][hidden]')
    ?.getAttribute('aria-labelledby');
  if (tab) document.getElementById(tab)?.click();
}

/**
 * Commit the focused field's text, so an action that reads the design
 * (save, export, preview, another entity, the leave-page check) never
 * misses typing that has not left its field. False when a field holds
 * refused text: it keeps its text, says why again and takes focus, and
 * the action must stop.
 */
export function settleFields(active = globalThis.document?.activeElement) {
  FIELDS.get(active)?.report();
  for (const node of REFUSED) {
    if (!node.isConnected) {
      REFUSED.delete(node);
      continue;
    }
    if (node !== active) {
      FIELDS.get(node).report();
      if (!REFUSED.has(node)) continue;
      reveal(node);
      node.focus({ preventScroll: false });
    }
    return false;
  }
  return true;
}

/**
 * Report `node`'s text through `onCommit` when focus leaves it or Enter
 * is pressed (Cmd or Ctrl+Enter in a textarea) and the text differs from
 * `read()`, the design's value as text. It compares with the design, not
 * waiting for a `change` event, so text a rebuild carried into a fresh
 * control commits as surely as typed text. `onCommit` returning `false`
 * refuses the text: it stays, marked invalid. Otherwise the field shows
 * the design's value again (trimmed, or put back when it was ignored).
 * `settleFields` runs the same report before an action reads the design.
 */
export function commitOnLeave(node, read, onCommit) {
  const refused = (on) => {
    node.toggleAttribute('data-refused', on);
    if (on) {
      node.setAttribute('aria-invalid', 'true');
      REFUSED.add(node);
    } else {
      node.removeAttribute('aria-invalid');
      REFUSED.delete(node);
    }
  };
  const report = () => {
    // A control a rebuild takes away hands its text to its replacement. It
    // loses focus while still in the page, and the design may be another
    // one by then (after undo): its text must not go into that.
    if (rebuilding || !node.isConnected) return;
    if (node.value === read()) {
      TYPED.delete(node);
      if (node.hasAttribute('data-refused')) refused(false);
      return;
    }
    if (onCommit(node.value) === false) return refused(true);
    TYPED.delete(node);
    refused(false);
    const now = read();
    if (node.value !== now) node.value = now;
  };
  FIELDS.set(node, { report, read });
  node.addEventListener('input', () => TYPED.add(node));
  node.addEventListener('blur', report);
  node.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    if (node.tagName === 'TEXTAREA' && !e.metaKey && !e.ctrlKey) return;
    report();
  });
  return node;
}

/** A kit Input; `read()` gives the design's value as text, `onCommit(text)`
 * takes a change (see `commitOnLeave`). */
export function input(opts) {
  const node = el('input', {
    type: opts.type ?? 'text',
    class: opts.size ? `input input--${opts.size}` : 'input',
    id: opts.id,
    value: opts.value ?? '',
    placeholder: opts.placeholder,
    spellcheck: false,
    attrs: {
      'aria-label': opts.ariaLabel,
      'data-path': opts.path,
      min: opts.min,
    },
  });
  return commitOnLeave(node, opts.read, opts.onCommit);
}

/** A kit Textarea, committing like `input`. */
export function textarea(opts) {
  const node = el('textarea', {
    class: opts.code ? 'input textarea nd-code' : 'input textarea',
    id: opts.id,
    value: opts.value ?? '',
    rows: opts.rows ?? 3,
    placeholder: opts.placeholder,
    spellcheck: false,
    attrs: { 'aria-label': opts.ariaLabel, 'data-path': opts.path },
  });
  return commitOnLeave(node, opts.read, opts.onCommit);
}

/** A kit FormField around `control`, labelled for `id`. */
export function field(label, id, control, help) {
  // The label names the control (aria-labelledby; aria-label for tools
  // that read only that), never a placeholder or the current value.
  const named = control.id === id ? control : control.querySelector(`#${id}`);
  named?.setAttribute('aria-labelledby', `${id}-label`);
  named?.setAttribute('aria-label', label);
  return el(
    'div',
    { class: 'form-field' },
    el('label', {
      class: 'form-field__label',
      htmlFor: id,
      id: `${id}-label`,
      text: label,
    }),
    control,
    help ? el('p', { class: 'form-field__help', text: help }) : null,
  );
}

/** A kit Segmented control (radio group). */
export function segmented(opts) {
  return el(
    'div',
    {
      class: 'segmented segmented--sm',
      id: opts.id,
      attrs: {
        role: 'radiogroup',
        'data-segmented': true,
        'aria-label': opts.ariaLabel,
      },
    },
    opts.options.map((o, i) =>
      el(
        'span',
        { class: 'segmented__item' },
        el('input', {
          class: 'segmented__input',
          type: 'radio',
          id: `${opts.id}-${i}`,
          name: opts.id,
          value: o.value,
          checked: o.value === opts.value,
          on: { change: () => opts.onChange(o.value) },
        }),
        el('label', {
          class: 'segmented__label',
          htmlFor: `${opts.id}-${i}`,
          text: o.label,
        }),
      )
    ),
  );
}

/** A kit Badge. */
export const badge = (text, tone = 'neutral') =>
  el('span', { class: `badge badge--sm badge--${tone}`, text });

/** A kit CodeBlock (`components/code`) with copy and highlighting. */
export function codeBlock(title, text, lang) {
  const lines = text.replace(/\n$/, '').split('\n');
  return el(
    'figure',
    { class: 'code code--numbered', attrs: { 'data-code': true } },
    el(
      'figcaption',
      { class: 'code__header' },
      el('span', { class: 'code__title', text: title }),
      el('span', { class: 'code__lang', text: lang }),
      el(
        'span',
        { class: 'code__copy' },
        el(
          'button',
          {
            type: 'button',
            class: 'btn btn--ghost btn--sm btn--icon btn--copy',
            attrs: {
              'data-copy': text,
              'data-copy-announce': 'Copied',
              'data-label-failed': 'Could not copy.',
              'data-tip': `Copy ${title}`,
            },
          },
          el(
            'span',
            { class: 'btn__copy-icon', attrs: { 'aria-hidden': 'true' } },
            el('span', { class: 'btn__copy-glyph' }, icon('copy', 15)),
            svg(
              'svg',
              {
                class: 'btn__tick',
                width: 15,
                height: 15,
                viewBox: '0 0 24 24',
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': 2.4,
                'stroke-linecap': 'round',
                'stroke-linejoin': 'round',
                'aria-hidden': 'true',
              },
              svg('polyline', { points: '20 6 9 17 4 12', pathLength: 1 }),
            ),
            el('span', { class: 'btn__copy-cross' }, icon('x', 15)),
          ),
          el('span', { class: 'sr-only', text: `Copy ${title}` }),
        ),
      ),
    ),
    el(
      'pre',
      {
        class: 'code__pre',
        tabIndex: 0,
        attrs: {
          role: 'group',
          'aria-label': title,
          'data-scroll-focus': true,
        },
      },
      el(
        'code',
        {
          class: `code__body language-${lang}`,
          attrs: { 'data-highlight': lang },
        },
        lines.map((l) => el('span', { class: 'code__line', text: l })),
      ),
    ),
  );
}

const TOAST_ICONS = {
  success: 'check',
  info: 'info',
  warning: 'warning',
  danger: 'xCircle',
};

/** Show a kit Toast in `#toast-region`, in place of one that says the same. */
export function toast(message, tone = 'success', ms = 5000, action) {
  const region = document.getElementById('toast-region');
  for (const shown of region?.querySelectorAll('.toast__body') ?? []) {
    if (shown.textContent === message) shown.closest('.toast').remove();
  }
  region?.append(
    el(
      'div',
      {
        class: `toast toast--${tone}`,
        attrs: { 'data-dismissible': true, 'data-toast-autodismiss': ms },
      },
      el('span', { class: 'toast__icon' }, icon(TOAST_ICONS[tone], 13)),
      el('div', { class: 'toast__body', text: message }),
      action === undefined ? null : el('button', {
        type: 'button',
        class: 'toast__action',
        text: action.label,
        attrs: { 'data-dismiss': true },
        on: { click: action.run },
      }),
      el(
        'button',
        {
          type: 'button',
          class: 'toast__close',
          attrs: { 'data-dismiss': true, 'aria-label': 'Dismiss' },
        },
        icon('x', 16),
      ),
    ),
  );
}

/** A kit Empty state. */
export function empty(title, text, ...actions) {
  return el(
    'div',
    { class: 'empty' },
    el('span', { class: 'empty__icon' }, icon('table', 21)),
    el('h2', { class: 'empty__title', text: title }),
    el('span', { class: 'empty__text', text }),
    actions.length > 0
      ? el('span', { class: 'empty__actions' }, actions)
      : null,
  );
}

/** Open a kit dialog (Modal or Sheet) from a script. */
export function openDialog(dialog, opener) {
  if (globalThis.uiDialog) globalThis.uiDialog.open(dialog, opener);
  else dialog.showModal();
}

/** Close a kit dialog from a script. */
export function closeDialog(dialog) {
  if (globalThis.uiDialog) globalThis.uiDialog.close(dialog, { force: true });
  else dialog.close();
}

/**
 * Refill a `select()`'s options in place (the kit rebuilds its list from
 * the native control on `select:refresh`), keeping the control, its focus
 * and its open state.
 */
export function setOptions(root, options, value) {
  const native = root.querySelector('.select__native');
  const placeholder = native.querySelector('option[value=""][disabled]');
  native.replaceChildren(
    ...(placeholder && !options.some((o) => o.value === value)
      ? [placeholder]
      : []),
    ...nativeOptions(options, value),
  );
  native.value = value;
  native.dispatchEvent(new Event('select:refresh', { bubbles: true }));
}

/** Rename a `button()`: its tip, its screen-reader text or its text. */
export function relabel(node, label) {
  if (node === null) return;
  const sr = node.querySelector('.sr-only');
  if (sr !== null) {
    sr.textContent = label;
    node.setAttribute('data-tip', label);
  } else node.lastChild.textContent = label;
}

const TEXTUAL =
  'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), textarea';

/**
 * Run `replace`, which replaces `scope` or what is inside it, and hand the
 * control that had focus in `scope` to its replacement (the control with
 * the same id): with the text typed into it (text it had committed gives
 * way to the design's), the caret, and its list open again if it was open.
 * Every control has an id from its place in the design (entity, section,
 * item, field), so a replacement is always found.
 */
export function keepFocus(scope, replace) {
  const change = () => {
    rebuilding = true;
    try {
      replace();
    } finally {
      rebuilding = false;
    }
  };
  const active = document.activeElement;
  if (
    active === null || active === document.body || !scope.contains(active)
  ) {
    change();
    return;
  }
  const open = active.closest('[data-combobox].is-open')
    ?.querySelector('[role="combobox"]')?.id;
  const id = open || active.id;
  const typed = active.matches(TEXTUAL) &&
    (!FIELDS.has(active) || TYPED.has(active));
  const text = typed ? active.value : undefined;
  let caret;
  try {
    caret = [active.selectionStart, active.selectionEnd];
  } catch {
    caret = undefined;
  }
  change();
  const node = id ? document.getElementById(id) : null;
  if (node === null) return;
  if (!open && typed) {
    if (node.value !== text) node.value = text;
    TYPED.add(node);
  }
  node.focus({ preventScroll: true });
  if (open) node.click();
  else if (caret?.[0] != null) {
    try {
      node.setSelectionRange(caret[0], caret[1]);
    } catch {
      // Not a text control.
    }
  }
}
