// The relationship diagram: plain SVG, one card per entity and one line
// per foreign-key pair, coloured by the kit's tokens through app.css.
// Pointer-only: drag a card to move it, drag the background to pan.
import { icon, svg } from './kit.js';
import { autoArrange, CARD, cardHeight, kindOf } from './model.js';

/** The pan offset survives re-renders; `resetView` puts it back. */
const view = { x: 0, y: 0 };

export function resetView() {
  view.x = 0;
  view.y = 0;
}

const DOUBLE_CLICK_MS = 400;
let lastClick = { key: '', at: 0 };

/** A column's type as the card prints it: `varchar(255)`, `decimal(12,2)`. */
function typeLabel(col) {
  const args = [col.length, col.size, col.precision, col.scale].filter((v) =>
    typeof v === 'number'
  );
  return `${col.use}${args.length > 0 ? `(${args.join(',')})` : ''}${
    col.nullable === true ? '?' : ''
  }`;
}

/** The y of a column row's middle, relative to its card. */
const rowY = (entity, column) => {
  const i = entity.columns.findIndex((c) => c.name === column);
  return CARD.header + CARD.row * Math.max(0, i) + CARD.row / 2;
};

function edgePath(from, fromY, to, toY, self) {
  if (self) {
    const x = from.x + CARD.width;
    const a = from.y + fromY;
    const b = from.y + toY;
    return `M${x},${a} C${x + 50},${a} ${x + 50},${b} ${x},${b}`;
  }
  const rightward = to.x >= from.x + CARD.width / 2;
  const x1 = rightward ? from.x + CARD.width : from.x;
  const x2 = rightward ? to.x : to.x + CARD.width;
  const bend = Math.max(40, Math.abs(x2 - x1) / 2) * (rightward ? 1 : -1);
  const y1 = from.y + fromY;
  const y2 = to.y + toY;
  return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
}

function drawEdges(group, design, positions) {
  group.replaceChildren();
  for (const e of design.entities) {
    for (const fk of e.fk ?? []) {
      const target = design.entities.find((t) => t.key === fk.model);
      if (target === undefined) continue;
      for (const [local, remote] of Object.entries(fk.on ?? {})) {
        const path = svg('path', {
          class: 'dg-edge',
          d: edgePath(
            positions[e.key],
            rowY(e, local),
            positions[target.key],
            rowY(target, remote),
            target === e,
          ),
          'marker-end': 'url(#dg-arrow)',
        });
        path.append(svg('title'));
        path.firstChild.textContent =
          `${e.key}.${local} → ${target.key}.${remote} (${fk.alias})`;
        group.append(path);
      }
    }
  }
}

function drawCard(entity, at, opts) {
  const pk = new Set(Array.isArray(entity.pk) ? entity.pk : []);
  const fkCols = new Set(
    (entity.fk ?? []).flatMap((fk) => Object.keys(fk.on ?? {})),
  );
  const height = cardHeight(entity);
  const classes = ['dg-card', `nd-tint-${opts.tint(entity)}`];
  if (entity.key === opts.selected) classes.push('is-selected');
  if (opts.errorKeys.has(entity.key)) classes.push('has-error');
  const card = svg('g', {
    class: classes.join(' '),
    transform: `translate(${at.x},${at.y})`,
    'data-key': entity.key,
  });
  const title = svg('text', { class: 'dg-title', x: 14, y: 20 });
  title.textContent = entity.key;
  const sub = svg('text', { class: 'dg-sub', x: 14, y: 36 });
  sub.textContent = [
    kindOf(entity).toLowerCase(),
    entity.name,
    entity.dbSchema ? `schema ${entity.dbSchema}` : '',
  ].filter(Boolean).join(' · ');
  card.append(
    svg('rect', { class: 'dg-card__box', width: CARD.width, height, rx: 6 }),
    svg('rect', {
      class: 'dg-card__head',
      width: CARD.width,
      height: CARD.header,
      rx: 6,
    }),
    svg('rect', { class: 'dg-card__stripe', width: 4, height, rx: 2 }),
    title,
    sub,
  );
  entity.columns.forEach((col, i) => {
    const y = CARD.header + CARD.row * i + 15;
    const row = svg('g', {});
    const tip = svg('title');
    tip.textContent = [
      col.name,
      typeLabel(col),
      pk.has(col.name) ? 'primary key' : '',
      fkCols.has(col.name) ? 'foreign key' : '',
      col.encrypt === true ? 'encrypted' : '',
      col.nullable === true ? 'nullable' : '',
    ].filter(Boolean).join(', ');
    row.append(tip);
    const mark = pk.has(col.name) && fkCols.has(col.name)
      ? ['PF', 'pk']
      : pk.has(col.name)
      ? ['PK', 'pk']
      : fkCols.has(col.name)
      ? ['FK', 'fk']
      : undefined;
    if (mark !== undefined) {
      const m = svg('text', { class: `dg-mark dg-mark--${mark[1]}`, x: 12, y });
      m.textContent = mark[0];
      row.append(m);
    }
    if (col.encrypt === true) {
      const lock = icon('lock', 11);
      lock.setAttribute('x', '30');
      lock.setAttribute('y', String(y - 9));
      lock.setAttribute('class', 'dg-mark--enc');
      row.append(lock);
    }
    const name = svg('text', { class: 'dg-col', x: 44, y });
    name.textContent = col.name;
    const type = svg('text', {
      class: 'dg-type',
      x: CARD.width - 10,
      y,
      'text-anchor': 'end',
    });
    type.textContent = typeLabel(col);
    row.append(name, type);
    card.append(row);
  });
  return card;
}

/**
 * Draw `design` into `container`. `opts`: `selected` (entity key),
 * `errorKeys` (Set of keys with an error), `tint(entity)` (a tint index),
 * `onSelect(key)`, `onOpen(key)` (a double click), `onMove(key, x, y)`.
 */
export function renderDiagram(container, design, opts) {
  const positions = Object.fromEntries(
    Object.entries(autoArrange(design).layout ?? {}).map((
      [k, v],
    ) => [k, { ...v }]),
  );
  const marker = svg(
    'marker',
    {
      id: 'dg-arrow',
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: 'auto-start-reverse',
    },
    svg('path', { class: 'dg-edge-end', d: 'M0,0 L10,5 L0,10 z' }),
  );
  const edges = svg('g', { class: 'dg-edges' });
  const cards = svg('g', { class: 'dg-cards' });
  const viewport = svg(
    'g',
    { transform: `translate(${view.x},${view.y})` },
    edges,
    cards,
  );
  const root = svg(
    'svg',
    { role: 'img', 'aria-label': 'Relationship diagram of the design' },
    svg('defs', {}, marker),
    viewport,
  );
  for (const e of design.entities) {
    cards.append(drawCard(e, positions[e.key], opts));
  }
  drawEdges(edges, design, positions);

  let drag;
  root.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const card = ev.target.closest('.dg-card');
    drag = {
      key: card?.getAttribute('data-key'),
      card,
      startX: ev.clientX,
      startY: ev.clientY,
      origin: card
        ? { ...positions[card.getAttribute('data-key')] }
        : { ...view },
      moved: false,
    };
    root.setPointerCapture(ev.pointerId);
    if (card === null) root.classList.add('is-panning');
  });
  root.addEventListener('pointermove', (ev) => {
    if (drag === undefined) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (!drag.moved) return;
    if (drag.card) {
      const at = positions[drag.key];
      at.x = Math.max(0, drag.origin.x + dx);
      at.y = Math.max(0, drag.origin.y + dy);
      drag.card.setAttribute('transform', `translate(${at.x},${at.y})`);
      drawEdges(edges, design, positions);
    } else {
      view.x = drag.origin.x + dx;
      view.y = drag.origin.y + dy;
      viewport.setAttribute('transform', `translate(${view.x},${view.y})`);
    }
  });
  const end = (ev) => {
    if (drag === undefined) return;
    const { key, moved, card } = drag;
    drag = undefined;
    root.classList.remove('is-panning');
    if (ev.type === 'pointercancel') return;
    if (card && moved) {
      opts.onMove(key, positions[key].x, positions[key].y);
    } else if (card) {
      const now = Date.now();
      const double = lastClick.key === key &&
        now - lastClick.at < DOUBLE_CLICK_MS;
      lastClick = { key: double ? '' : key, at: now };
      if (double) opts.onOpen(key);
      else opts.onSelect(key);
    }
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  container.replaceChildren(root);
}
