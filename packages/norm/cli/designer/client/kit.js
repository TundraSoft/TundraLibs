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

/**
 * A kit Select (`components/select`): a native `<select>` carrying the
 * value and the combobox UI the kit's script keeps in step with it.
 * `onChange(value)` runs on a pick.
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
    options.map((o) =>
      el('option', {
        value: o.value,
        selected: o.value === value,
        text: o.label,
      })
    ),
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
    options.map((o, i) => optionRow(o, i)),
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
  const commit = () => {
    if (!input.isConnected || input.value.trim() === opts.read()) return;
    opts.onCommit(input.value.trim());
  };
  REPORTERS.set(input, commit);
  const root = el(
    'div',
    {
      class: 'combobox',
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
        el('input', {
          type: 'hidden',
          value: '',
          attrs: { 'data-combobox-new': true },
        }),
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

/** A kit Switch. `onChange(checked)` runs on a toggle. */
export function switchControl(opts) {
  return el(
    'label',
    { class: 'switch', attrs: { title: opts.reason } },
    el('input', {
      type: 'checkbox',
      class: 'switch__input',
      id: opts.id,
      checked: opts.checked === true,
      disabled: opts.disabled,
      attrs: { 'data-path': opts.path },
      on: { change: (e) => opts.onChange(e.target.checked) },
    }),
    el(
      'span',
      { class: 'switch__track' },
      el('span', { class: 'switch__thumb' }),
    ),
    el(
      'span',
      { class: 'switch__text' },
      el('span', { class: 'switch__label', text: opts.label }),
      opts.hint ? el('span', { class: 'switch__hint', text: opts.hint }) : null,
    ),
  );
}

/** Each field's report of its text (see `commitOnLeave`). */
const REPORTERS = new WeakMap();
/** Fields whose text was refused and is still shown. */
const REFUSED = new Set();

/**
 * Commit the focused field's text, so an action that reads the design
 * (save, export, preview, another entity, the leave-page check) never
 * misses typing that has not left its field. False when a field holds
 * refused text: it keeps its text and error and takes focus, and the
 * action must stop.
 */
export function settleFields(active = globalThis.document?.activeElement) {
  REPORTERS.get(active)?.();
  for (const node of REFUSED) {
    if (!node.isConnected) {
      REFUSED.delete(node);
      continue;
    }
    if (node !== active) node.focus({ preventScroll: false });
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
    // A control a rebuild took away hands its text to its replacement.
    if (!node.isConnected) return;
    if (node.value === read()) {
      if (node.hasAttribute('data-refused')) refused(false);
      return;
    }
    if (onCommit(node.value) === false) return refused(true);
    refused(false);
    const now = read();
    if (node.value !== now) node.value = now;
  };
  REPORTERS.set(node, report);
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

/** A kit Card with a title and a body. */
export function card(title, body, actions) {
  return el(
    'section',
    { class: 'card nd-card' },
    el(
      'div',
      { class: 'card__content' },
      el(
        'div',
        { class: 'card__header' },
        el(
          'div',
          { class: 'card__heading' },
          el('h3', { class: 'card__title', text: title }),
        ),
        actions ? el('div', { class: 'cluster' }, actions) : null,
      ),
      el('div', { class: 'card__body' }, body),
    ),
  );
}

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
              'aria-label': `Copy ${title}`,
            },
          },
          el(
            'span',
            { class: 'btn__copy-icon', attrs: { 'aria-hidden': 'true' } },
            el('span', { class: 'btn__copy-glyph' }, icon('copy', 15)),
            icon('check', 15),
          ),
          el('span', { class: 'sr-only', text: 'Copy code' }),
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

/** Show a kit Toast in `#toast-region`. */
export function toast(message, variant = 'success', ms = 5000) {
  document.getElementById('toast-region')?.append(
    el(
      'div',
      {
        class: `toast toast--${variant}`,
        attrs: { 'data-dismissible': true, 'data-toast-autodismiss': ms },
      },
      el('div', { class: 'toast__body', text: message }),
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
export function empty(title, text, actions) {
  return el(
    'div',
    { class: 'empty' },
    el('span', { class: 'empty__icon' }, icon('table', 21)),
    el('span', { class: 'empty__title', text: title }),
    el('span', { class: 'empty__text', text }),
    actions ? el('span', { class: 'empty__actions' }, actions) : null,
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
    ...options.map((o) =>
      el('option', {
        value: o.value,
        selected: o.value === value,
        text: o.label,
      })
    ),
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
 * Run `change`, which replaces `scope` or what is inside it, and hand the
 * control that had focus in `scope` to its replacement (the control with
 * the same id): with the text typed into it, the caret, and its list open
 * again if it was open. Every control has an id from its place in the
 * design (entity, section, item, field), so a replacement is always found.
 */
export function keepFocus(scope, change) {
  const active = document.activeElement;
  if (
    active === null || active === document.body || !scope.contains(active)
  ) {
    change();
    return;
  }
  const open = active.closest('[data-combobox].combobox--open')
    ?.querySelector('[role="combobox"]')?.id;
  const id = open || active.id;
  const text = active.matches(TEXTUAL) ? active.value : undefined;
  let caret;
  try {
    caret = [active.selectionStart, active.selectionEnd];
  } catch {
    caret = undefined;
  }
  change();
  const node = id ? document.getElementById(id) : null;
  if (node === null) return;
  if (!open && text !== undefined && node.value !== text) node.value = text;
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
