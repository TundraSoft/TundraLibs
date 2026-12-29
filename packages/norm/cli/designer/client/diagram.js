// The relationship diagram: plain SVG, one card per entity and one line per
// foreign-key pair, coloured by the kit's tokens through app.css. The SVG
// and its listeners stay; `render` refills it. Dragging needs a pointer:
// moving cards has no keyboard way, relating columns has one in the
// inspector (Add a relation to…).
import { button, el, segmented, svg } from './kit.js';
import {
  boundsOf,
  canRelate,
  CARD,
  cardHeight,
  fitLine,
  fitView,
  neighboursOf,
  nextZoom,
  relationsOf,
  reveal,
  router,
  shownColumns,
  toDesign,
  wheelZoom,
  zoomAt,
} from './layout.js';
import { kindOf, typeLabel } from './model.js';

/** How far a pointer moves before a press becomes a drag. */
const DRAG_START = 4;
const DOTS = 22;
const PAN_STEP = 60;

const text = (cls, x, y, content, attrs = {}) => {
  const node = svg('text', { class: cls, x, y, ...attrs });
  node.textContent = content;
  return node;
};

const titled = (content) => {
  const node = svg('title');
  node.textContent = content;
  return node;
};

/** The mark at an end: a crow's foot for many, a bar for one. */
const endMark = ({ x, y, out }, many) =>
  many
    ? `M${x},${y - 6} L${x + out * 11},${y} L${x},${y + 6}`
    : `M${x + out * 9},${y - 6} V${y + 6}`;

function drawEdge(r, [local, remote], { d, ends: [start, end] }, selected) {
  const state = selected === undefined
    ? ''
    : r.from === selected || r.to === selected
    ? ' is-related'
    : ' is-dim';
  return svg(
    'g',
    { class: `dg-edge${state}` },
    titled(
      `${r.alias}: ${r.from}.${local} → ${r.to}.${remote}. ${
        r.many ? 'Many' : 'One'
      } to ${r.optional ? 'one or none' : 'one'}.`,
    ),
    svg('path', { class: 'dg-edge__hit', d }),
    svg('path', { d }),
    svg('path', { d: endMark(start, r.many) }),
    svg('path', { d: endMark(end, false) }),
    r.optional
      ? svg('circle', { cx: end.x + end.out * 16, cy: end.y, r: 4 })
      : undefined,
  );
}

function drawRow(col, i, keys) {
  const y = CARD.header + CARD.row * i;
  const pk = keys.pk.has(col.name);
  const fk = keys.fk.has(col.name);
  const type = typeLabel(col);
  const [name, short] = fitLine(col.name, type, 26);
  return svg(
    'g',
    { class: 'dg-row', 'data-column': col.name },
    titled(
      [
        `${col.name} ${type}`,
        pk ? 'primary key' : '',
        fk ? 'foreign key' : '',
        col.nullable === true ? 'nullable' : '',
        col.encrypt === true ? 'encrypted' : '',
      ].filter(Boolean).join(', '),
    ),
    svg('rect', {
      class: 'dg-row__hit',
      x: 1,
      y,
      width: CARD.width - 2,
      height: CARD.row,
    }),
    pk ? text('dg-mark dg-mark--pk', 12, y + 14, 'PK') : undefined,
    fk ? text('dg-mark dg-mark--fk', pk ? 28 : 12, y + 14, 'FK') : undefined,
    text('dg-col', 46, y + 14, name),
    text(
      'dg-type',
      CARD.width - 12,
      y + 14,
      short + (col.nullable === true ? '?' : ''),
      { 'text-anchor': 'end' },
    ),
  );
}

function drawCard(entity, columns, at, opts) {
  const keys = {
    pk: new Set(Array.isArray(entity.pk) ? entity.pk : []),
    fk: new Set((entity.fk ?? []).flatMap((fk) => Object.keys(fk.on ?? {}))),
  };
  const kind = kindOf(entity);
  const [title, sub] = fitLine(
    entity.key,
    kind === 'TABLE' ? entity.name : `${kind.toLowerCase()} · ${entity.name}`,
    29,
  );
  const w = CARD.width;
  return svg(
    'g',
    {
      class: `dg-card nd-tint-${opts.tint(entity)}`,
      transform: `translate(${at.x},${at.y})`,
      'data-key': entity.key,
    },
    svg('rect', {
      class: 'dg-card__box',
      width: w,
      height: cardHeight(columns.length),
      rx: 8,
    }),
    svg('path', {
      class: 'dg-card__head',
      d: `M0,8 a8,8 0 0 1 8,-8 h${w - 16} a8,8 0 0 1 8,8 v28 h${-w} z`,
    }),
    text('dg-title', 13, 23, title),
    text('dg-sub', w - 12, 23, sub, { 'text-anchor': 'end' }),
    ...columns.map((col, i) => drawRow(col, i, keys)),
    ...(canRelate(entity)
      ? columns.map((col, i) =>
        svg(
          'g',
          {
            class: 'dg-handle',
            'data-column': col.name,
            transform: `translate(${w},${
              CARD.header + CARD.row * i + CARD.row / 2
            })`,
          },
          titled('Drag to the column, or the table, that this one refers to'),
          svg('circle', { class: 'dg-handle__hit', r: 10 }),
          svg('circle', { class: 'dg-handle__dot', r: 4 }),
        )
      )
      : []),
    svg(
      'g',
      { class: 'dg-problem', transform: `translate(${w - 8},0)` },
      titled('Has problems'),
      svg('circle', { r: 8 }),
      text('dg-problem__mark', 0, 4, '!', { 'text-anchor': 'middle' }),
    ),
  );
}

/**
 * The diagram in `container`. `on`: `select(key)` (undefined: the empty
 * canvas was clicked), `move(places)` (a card was dropped; every card's
 * place), `relate(from, to)` (`{ key, column? }` each), `keysOnly(on)` and
 * `arrange()`.
 */
export function createDiagram(container, on) {
  const dots = svg('pattern', {
    id: 'dg-dots',
    patternUnits: 'userSpaceOnUse',
  });
  dots.append(svg('circle', { class: 'dg-dot', cx: 1, cy: 1, r: 1 }));
  const edges = svg('g');
  const cards = svg('g');
  const link = svg('path', { class: 'dg-link' });
  const linkText = text('dg-link__text', 0, 0, '');
  const viewport = svg('g', {}, edges, cards, link);
  const root = svg(
    'svg',
    {
      class: 'dg',
      id: 'nd-diagram-view',
      tabindex: 0,
      role: 'group',
      'aria-label':
        'Relationship diagram. Arrow keys move it, plus and minus zoom.',
    },
    svg('defs', {}, dots),
    svg('rect', { width: '100%', height: '100%', fill: 'url(#dg-dots)' }),
    viewport,
    linkText,
  );
  const percent = el('button', {
    type: 'button',
    class: 'nd-zoom__percent',
    id: 'nd-zoom-reset',
    attrs: { 'data-tip': 'Back to 100%' },
    on: { click: () => zoom(1) },
  });
  const step = (label, glyph, id, direction) =>
    button(label, {
      variant: 'ghost',
      size: 'sm',
      iconOnly: true,
      icon: glyph,
      id,
      onClick: () => zoom(nextZoom(view.k, direction)),
    });
  container.replaceChildren(
    root,
    el(
      'div',
      { class: 'nd-canvas-bar' },
      segmented({
        id: 'nd-columns-shown',
        ariaLabel: 'Columns shown',
        value: 'all',
        options: [
          { value: 'all', label: 'All columns' },
          { value: 'keys', label: 'Keys only' },
        ],
        onChange: (v) => on.keysOnly(v === 'keys'),
      }),
      button('Auto-arrange', {
        size: 'sm',
        variant: 'outline',
        id: 'nd-arrange',
        onClick: () => on.arrange(),
      }),
    ),
    el(
      'div',
      { class: 'nd-zoom', attrs: { role: 'group', 'aria-label': 'Zoom' } },
      step('Zoom out', 'minus', 'nd-zoom-out', -1),
      percent,
      step('Zoom in', 'plus', 'nd-zoom-in', 1),
      button('Fit', {
        size: 'sm',
        variant: 'ghost',
        id: 'nd-zoom-fit',
        onClick: () => fit(),
      }),
    ),
  );

  let view = { x: 0, y: 0, k: 1 };
  let shown; // what `render` was last given
  let places = {};
  let columns = new Map();
  let relations = [];
  let unseen = true; // no view chosen yet: fit at the first chance
  let drag;

  const size = () => ({
    width: container.clientWidth,
    height: container.clientHeight,
  });
  const boxOf = (key) => ({
    ...places[key],
    width: CARD.width,
    height: cardHeight(columns.get(key).length),
  });
  const bounds = () => boundsOf(shown.design, places, columns);

  function setView(next) {
    view = next;
    const { x, y, k } = view;
    viewport.setAttribute('transform', `translate(${x},${y}) scale(${k})`);
    // The dots keep their distance on screen between one and two steps.
    let gap = DOTS * k;
    while (gap < DOTS * 0.75) gap *= 2;
    dots.setAttribute('width', gap);
    dots.setAttribute('height', gap);
    dots.setAttribute('patternTransform', `translate(${x},${y})`);
    const label = `${Math.round(k * 100)}%`;
    percent.textContent = label;
    percent.setAttribute('aria-label', `Zoom ${label}, back to 100%`);
  }

  /** Zoom to `k` around `at` (a point of the container; its middle). */
  function zoom(k, at) {
    const { width, height } = size();
    setView(zoomAt(view, k, at ?? { x: width / 2, y: height / 2 }));
  }

  function fit() {
    const box = bounds();
    if (box !== undefined) setView(fitView(box, size()));
  }

  function drawEdges() {
    const rowY = (key, column) => {
      const i = columns.get(key).findIndex((c) => c.name === column);
      return i < 0
        ? CARD.header / 2 + places[key].y
        : places[key].y + CARD.header + CARD.row * i + CARD.row / 2;
    };
    const way = router([...columns.keys()].map(boxOf));
    const lines = relations.flatMap((r) =>
      r.pairs.map((p) =>
        drawEdge(
          r,
          p,
          way(
            { ...places[r.from], row: rowY(r.from, p[0]) },
            { ...places[r.to], row: rowY(r.to, p[1]) },
          ),
          shown.selected,
        )
      )
    );
    // Those of the selected card last, over the others.
    const top = (n) => n.classList.contains('is-related');
    edges.replaceChildren(
      ...lines.filter((n) => !top(n)),
      ...lines.filter(top),
    );
  }

  /** Mark the selected card, its neighbours, and dim the others. */
  function drawSelection() {
    const near = neighboursOf(relations, shown.selected);
    for (const card of cards.children) {
      const key = card.getAttribute('data-key');
      card.classList.toggle('is-selected', key === shown.selected);
      card.classList.toggle(
        'is-dim',
        shown.selected !== undefined && key !== shown.selected &&
          !near.has(key),
      );
    }
  }

  /**
   * Draw `next`: `design`, `places` (by key), `selected` (a key), `tint(entity)`
   * and `keysOnly`.
   */
  function render(next) {
    shown = next;
    places = { ...next.places };
    columns = shownColumns(next.design, next.keysOnly);
    relations = relationsOf(next.design);
    cards.replaceChildren(
      ...next.design.entities.map((e) =>
        drawCard(e, columns.get(e.key), places[e.key], next)
      ),
    );
    drawSelection();
    drawEdges();
    if (unseen && size().width > 0 && next.design.entities.length > 0) {
      unseen = false;
      fit();
    }
  }

  // ------------------------------------------------------------- pointer

  const pointOf = (ev) => {
    const box = container.getBoundingClientRect();
    return { x: ev.clientX - box.left, y: ev.clientY - box.top };
  };

  /** What a relation dropped at the pointer would land on. */
  function targetAt(ev) {
    const hit = document.elementFromPoint(ev.clientX, ev.clientY);
    const card = root.contains(hit) ? hit.closest('.dg-card') : null;
    return card === null ? undefined : {
      node: hit.closest('.dg-row') ?? card,
      key: card.getAttribute('data-key'),
      column: hit.closest('[data-column]')?.getAttribute('data-column'),
    };
  }

  const markTarget = (node) => {
    for (const n of cards.querySelectorAll('.is-target')) {
      n.classList.remove('is-target');
    }
    node?.classList.add('is-target');
  };

  function begin(ev) {
    if (ev.button !== 0 || drag !== undefined) return;
    const card = ev.target.closest('.dg-card');
    const key = card?.getAttribute('data-key');
    const column = ev.target.closest('.dg-handle')?.getAttribute('data-column');
    drag = {
      kind: card === null ? 'pan' : column === undefined ? 'card' : 'link',
      id: ev.pointerId,
      from: { x: ev.clientX, y: ev.clientY },
      view,
      card,
      key,
      column,
      at: places[key],
      moved: false,
    };
    root.setPointerCapture(ev.pointerId);
  }

  function move(ev) {
    if (drag?.id !== ev.pointerId) return;
    const dx = ev.clientX - drag.from.x;
    const dy = ev.clientY - drag.from.y;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_START) return;
    if (!drag.moved) {
      drag.moved = true;
      root.classList.add(`is-${drag.kind}`);
    }
    if (drag.kind === 'pan') {
      setView({ ...drag.view, x: drag.view.x + dx, y: drag.view.y + dy });
    } else if (drag.kind === 'card') {
      place(drag, {
        x: Math.round(drag.at.x + dx / view.k),
        y: Math.round(drag.at.y + dy / view.k),
      });
    } else {
      const i = columns.get(drag.key).findIndex((c) => c.name === drag.column);
      const x = drag.at.x + CARD.width;
      const y = drag.at.y + CARD.header + CARD.row * i + CARD.row / 2;
      const to = toDesign(view, pointOf(ev));
      link.setAttribute('d', `M${x},${y} L${to.x},${to.y}`);
      const target = targetAt(ev);
      markTarget(target?.node);
      // Which side holds the foreign key is easy to get backwards.
      linkText.textContent = target === undefined
        ? ''
        : `${drag.key}.${drag.column} refers to ${target.key}${
          target.column === undefined ? '' : `.${target.column}`
        }`;
      // Beside the pointer, as large at any zoom.
      const at = pointOf(ev);
      linkText.setAttribute('x', String(at.x + 14));
      linkText.setAttribute('y', String(at.y - 12));
    }
  }

  function place({ card, key }, at) {
    places[key] = at;
    card.setAttribute('transform', `translate(${at.x},${at.y})`);
    drawEdges();
  }

  /** The drag is over: tidy up, and hand it back when it happened. */
  function finish() {
    const done = drag;
    drag = undefined;
    root.classList.remove('is-pan', 'is-card', 'is-link');
    link.removeAttribute('d');
    linkText.textContent = '';
    markTarget();
    return done;
  }

  function end(ev) {
    if (drag?.id !== ev.pointerId) return;
    const target = drag.kind === 'link' ? targetAt(ev) : undefined;
    const { kind, key, column, moved } = finish();
    if (kind === 'card' && moved) on.move(places);
    else if (kind === 'link' && moved) {
      if (target !== undefined) {
        on.relate({ key, column }, { key: target.key, column: target.column });
      }
    } else if (!moved) on.select(key);
  }

  function cancel() {
    if (drag === undefined) return;
    const { kind, card, key, at, view: before, moved } = finish();
    if (!moved) return;
    if (kind === 'card') place({ card, key }, at);
    else if (kind === 'pan') setView(before);
  }

  root.addEventListener('pointerdown', begin);
  root.addEventListener('pointermove', move);
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', cancel);
  document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !drag?.moved) return;
    ev.preventDefault();
    ev.stopPropagation();
    cancel();
  }, true);

  // ------------------------------------------------------ wheel, keyboard

  root.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (drag !== undefined) return;
    const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
    const dx = ev.deltaX * unit;
    const dy = ev.deltaY * unit;
    // A trackpad pinch arrives as a wheel with ctrlKey set.
    if (ev.ctrlKey || ev.metaKey) {
      return zoom(wheelZoom(view.k, dy), pointOf(ev));
    }
    const sideways = ev.shiftKey && dx === 0;
    setView({
      ...view,
      x: view.x - (sideways ? dy : dx),
      y: view.y - (sideways ? 0 : dy),
    });
  }, { passive: false });
  // Safari reports a pinch as gesture events instead.
  let pinch;
  root.addEventListener('gesturestart', (ev) => {
    ev.preventDefault();
    pinch = view.k;
  });
  root.addEventListener('gesturechange', (ev) => {
    ev.preventDefault();
    zoom(pinch * ev.scale, pointOf(ev));
  });
  root.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const by = ev.shiftKey ? PAN_STEP * 4 : PAN_STEP;
    const pan = {
      ArrowLeft: [by, 0],
      ArrowRight: [-by, 0],
      ArrowUp: [0, by],
      ArrowDown: [0, -by],
    }[ev.key];
    const direction = { '+': 1, '=': 1, '-': -1, '_': -1 }[ev.key];
    if (pan !== undefined) {
      setView({ ...view, x: view.x + pan[0], y: view.y + pan[1] });
    } else if (direction !== undefined) zoom(nextZoom(view.k, direction));
    else if (ev.key === '0') zoom(1);
    else return;
    ev.preventDefault();
  });

  setView(view);
  return {
    render,
    fit,
    /** Forget the view: the next render fits the whole design. */
    reset: () => (unseen = true),
    /** Bring the card of `key` into view when it is not. */
    show: (key) => {
      if (places[key] !== undefined && size().width > 0) {
        setView(reveal(view, boxOf(key), size()));
      }
    },
    /** The design point in the middle of what is in view. */
    middle: () => {
      const { width, height } = size();
      return toDesign(view, { x: width / 2, y: height / 2 });
    },
  };
}
