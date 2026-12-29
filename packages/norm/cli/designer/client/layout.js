// The diagram's geometry, with no DOM access: card sizes, where cards go,
// the relations between them, and the zoom and pan of the view.
import { kindOf } from './model.js';

/** Card geometry, shared by the arrangement and the drawing. */
export const CARD = {
  width: 232,
  header: 42,
  row: 21,
  foot: 6,
  gapX: 88,
  gapY: 40,
};

// ---------------------------------------------------------------- cards

/** Per entity key, the columns foreign keys point at. */
function referencedColumns(design) {
  const out = new Map();
  for (const e of design.entities) {
    for (const fk of e.fk ?? []) {
      if (!out.has(fk.model)) out.set(fk.model, new Set());
      for (const c of Object.values(fk.on ?? {})) out.get(fk.model).add(c);
    }
  }
  return out;
}

/**
 * The columns each card lists, by entity key: every column, or with
 * `keysOnly` those of the primary key, of a foreign key, or pointed at by
 * one.
 */
export function shownColumns(design, keysOnly) {
  const referenced = referencedColumns(design);
  return new Map(design.entities.map((e) => {
    if (!keysOnly) return [e.key, e.columns];
    const keys = new Set([
      ...(Array.isArray(e.pk) ? e.pk : []),
      ...(e.fk ?? []).flatMap((fk) => Object.keys(fk.on ?? {})),
      ...(referenced.get(e.key) ?? []),
    ]);
    return [e.key, e.columns.filter((c) => keys.has(c.name))];
  }));
}

/** The height of a card listing `rows` lines. */
export const cardHeight = (rows) => CARD.header + CARD.row * rows + CARD.foot;

const heightOf = (entity) => cardHeight(entity.columns.length);

// ------------------------------------------------------------- relations

const sameSet = (a, b) =>
  a.length === b.length && a.every((name) => b.includes(name));

/**
 * The design's foreign keys as the diagram draws them. `many`: several
 * rows of `from` may point at one of `to`. That is norm's own rule (a
 * declared `reverseCardinality`, else one row when the columns are the
 * whole primary key), and a unique constraint on exactly those columns
 * also makes it one. `optional`: a column of the key is nullable, so a
 * row may point at none.
 */
export function relationsOf(design) {
  const keys = new Set(design.entities.map((e) => e.key));
  return design.entities.flatMap((e) =>
    (e.fk ?? []).filter((fk) => keys.has(fk.model)).map((fk) => {
      const pairs = Object.entries(fk.on ?? {});
      const local = pairs.map(([l]) => l);
      const one = fk.reverseCardinality === undefined
        ? [e.pk, ...(e.unique ?? []).map((u) => u.columns)].some((list) =>
          Array.isArray(list) && list.length > 0 && sameSet(local, list)
        )
        : fk.reverseCardinality === 'hasOne';
      return {
        from: e.key,
        to: fk.model,
        alias: fk.alias,
        pairs,
        many: !one,
        optional: e.columns.some((c) =>
          local.includes(c.name) && c.nullable === true
        ),
      };
    })
  );
}

/** The entity keys related to `key`, either way. */
export function neighboursOf(relations, key) {
  const out = new Set();
  for (const r of relations) {
    if (r.from === key) out.add(r.to);
    if (r.to === key) out.add(r.from);
  }
  out.delete(key);
  return out;
}

/** Whether foreign keys may start at `entity` or target it: not a query. */
export const canRelate = (entity) => kindOf(entity) !== 'QUERY';

/**
 * The foreign key a drag from `from.column` to `to` makes: `{ pair }`, or
 * `{ refused }` with the reason. `to.column` undefined means the drop was
 * on the card itself, which stands for its primary key when that is one
 * column. A drop back where it started is `{}`.
 */
export function relationByDrag(design, from, to) {
  const target = design.entities.find((e) => e.key === to.key);
  if (!canRelate(target)) {
    return { refused: `${to.key} is a query; a relation cannot target it.` };
  }
  let column = to.column;
  if (from.key === to.key && (column ?? from.column) === from.column) return {};
  if (column === undefined) {
    const pk = Array.isArray(target.pk) ? target.pk : [];
    if (pk.length !== 1) {
      return {
        refused: `${to.key} has ${
          pk.length === 0
            ? 'no primary key'
            : 'a primary key of several columns'
        }. Drop on one of its columns.`,
      };
    }
    [column] = pk;
  }
  const source = design.entities.find((e) => e.key === from.key);
  const there = source.fk?.some((fk) => {
    const pairs = Object.entries(fk.on ?? {});
    return fk.model === to.key && pairs.length === 1 &&
      pairs[0][0] === from.column && pairs[0][1] === column;
  });
  return there
    ? { refused: `${from.column} already references ${to.key}.${column}.` }
    : { pair: [from.column, column] };
}

// ----------------------------------------------------------------- lines

/** How far a line runs straight from a card, past its end marks. */
const STUB = 22;
/** How far a line passing a card stays from it, and from another line. */
const CLEAR = 12;
const LANE = 7;

/** The curve from `a` to `b`, level at both. */
const curve = (a, b) => {
  const bend = Math.max(16, Math.abs(b.x - a.x) / 2) * Math.sign(b.x - a.x);
  return `C${a.x + bend},${a.y} ${b.x - bend},${b.y} ${b.x},${b.y}`;
};

/** Whether that curve, from left to right, runs over the card at `c`. */
function runsOver(a, b, c) {
  for (let t = 0; t <= 1; t += 0.04) {
    const x = a.x + (b.x - a.x) * (1.5 * t * (1 - t) + t ** 3);
    const y = a.y + (b.y - a.y) * (3 * t * t - 2 * t ** 3);
    if (x > c.x && x < c.x + c.width && y > c.y && y < c.y + c.height) {
      return true;
    }
  }
  return false;
}

/** `boxes`, all of one width, in columns, left to right: those whose widths
 * overlap. */
function inColumns(boxes) {
  const out = [];
  for (const box of [...boxes].sort((a, b) => a.x - b.x)) {
    const last = out.at(-1);
    if (last !== undefined && box.x < last.right) {
      last.boxes.push(box);
      last.right = box.x + box.width;
    } else out.push({ x: box.x, right: box.x + box.width, boxes: [box] });
  }
  return out;
}

/**
 * How the lines of a diagram run past its cards (`boxes`). The function it
 * returns draws one line, from the row at height `from.row` of the card at
 * `from` to that of `to`: `{ d, ends }`, each end with the point `x`, `y`
 * and the direction `out` of the card there. A line leaves from the sides
 * that face each other, or round the left of both cards when they stand
 * in one column. Where it would run behind other cards it goes between
 * them, beside the lines already there.
 */
export function router(boxes) {
  const lanes = [];

  /** The height, near those of `a` and `b`, that is free past `column`. */
  function laneOf(column, a, b, target) {
    const there = boxes.filter((c) =>
      c.x < column.right && c.x + c.width > column.x
    );
    const middle = (column.x + column.right) / 2;
    const want = a.y + (b.y - a.y) * (middle - a.x) / (b.x - a.x);
    const free = (y) =>
      there.every((c) => y <= c.y - CLEAR || y >= c.y + c.height + CLEAR);
    const alone = (y) =>
      lanes.every((l) =>
        l.target === target || Math.abs(l.y - y) >= LANE ||
        l.x >= column.right || l.right <= column.x
      );
    const detour = (y) =>
      Math.abs(y - a.y) + Math.abs(y - b.y) + Math.abs(y - want) / 100;
    const ways = [want];
    for (const c of there) {
      for (let n = 0; n < 4; n++) {
        ways.push(c.y - CLEAR - n * LANE, c.y + c.height + CLEAR + n * LANE);
      }
    }
    const open = ways.filter(free);
    const best = open.filter(alone);
    return (best.length > 0 ? best : open)
      .reduce((p, q) => (detour(q) < detour(p) ? q : p));
  }

  /**
   * The points a line passes between `a` and `b`, `a` the left one: two
   * per column of cards in its way, level past them. Passing one card can
   * run into another, so the way is looked at again.
   */
  function past(a, b, target) {
    const near = boxes.filter((c) => c.x < b.x && c.x + c.width > a.x);
    const met = new Set();
    let used = [];
    let points = [];
    for (;;) {
      const line = [a, ...points, b];
      const hit = near.filter((c) =>
        !met.has(c) &&
        line.some((p, i) => i % 2 === 1 && runsOver(line[i - 1], p, c))
      );
      if (hit.length === 0) break;
      for (const c of hit) met.add(c);
      let at = a;
      used = inColumns([...met]).map((column) => {
        const y = laneOf(column, at, b, target);
        at = { x: column.right, y };
        return { ...column, y, target };
      });
      points = used.flatMap(({ x, right, y }) => [
        { x: Math.max(a.x, x - CLEAR), y },
        { x: Math.min(b.x, right + CLEAR), y },
      ]);
    }
    lanes.push(...used);
    return points;
  }

  return (from, to) => {
    const right = (at) => at.x + CARD.width;
    const [x1, out1, x2, out2] = to.x >= right(from) + 2 * STUB
      ? [right(from), 1, to.x, -1]
      : right(to) + 2 * STUB <= from.x
      ? [from.x, -1, right(to), 1]
      : [from.x, -1, to.x, -1];
    const ends = [{ x: x1, y: from.row, out: out1 }, {
      x: x2,
      y: to.row,
      out: out2,
    }];
    const a = { x: x1 + out1 * STUB, y: from.row };
    const b = { x: x2 + out2 * STUB, y: to.row };
    if (out1 === out2) {
      const left = Math.min(a.x, b.x) - 16;
      return {
        d: `M${x1},${a.y} H${a.x} C${left},${a.y} ${left},${b.y} ${b.x},${b.y} H${x2}`,
        ends,
      };
    }
    const target = `${x2},${to.row}`;
    const points = [
      a,
      ...(out1 === 1 ? past(a, b, target) : past(b, a, target).reverse()),
      b,
    ];
    return {
      d: `M${x1},${a.y} H${a.x} ${
        points.slice(1).map((p, i) =>
          i % 2 === 1 ? `H${p.x}` : curve(points[i], p)
        ).join(' ')
      } H${x2}`,
      ends,
    };
  };
}

// ----------------------------------------------------------- arrangement

/**
 * What each entity references inside `keys`, without the references that
 * would close a cycle (one to itself, or the one met last, in design order),
 * so the rest can be put in order.
 */
function acyclicParents(keys, relations) {
  const parents = new Map(keys.map((k) => [k, []]));
  for (const { from, to } of relations) {
    const list = parents.get(from);
    if (parents.has(to) && !list?.includes(to)) list?.push(to);
  }
  const state = new Map();
  const visit = (key) => {
    state.set(key, 'open');
    parents.set(
      key,
      parents.get(key).filter((p) => {
        if (state.get(p) === 'open') return false;
        if (!state.has(p)) visit(p);
        return true;
      }),
    );
    state.set(key, 'done');
  };
  for (const k of keys) if (!state.has(k)) visit(k);
  return parents;
}

/** `keys` split into groups connected by `relations`, in design order. */
function components(keys, relations) {
  const near = new Map(keys.map((k) => [k, []]));
  for (const { from, to } of relations) {
    if (!near.has(from) || !near.has(to)) continue;
    near.get(from).push(to);
    near.get(to).push(from);
  }
  const seen = new Set();
  const out = [];
  for (const start of keys) {
    if (seen.has(start)) continue;
    seen.add(start);
    const group = [start];
    for (const k of group) {
      for (const n of near.get(k)) {
        if (!seen.has(n)) {
          seen.add(n);
          group.push(n);
        }
      }
    }
    out.push(keys.filter((k) => group.includes(k)));
  }
  return out;
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

/** How often the links between two neighbouring layers cross. */
function crossings(links) {
  let n = 0;
  for (let i = 0; i < links.length; i++) {
    for (let j = i + 1; j < links.length; j++) {
      if ((links[i][0] - links[j][0]) * (links[i][1] - links[j][1]) < 0) n++;
    }
  }
  return n;
}

/**
 * The layers of a connected group, referenced entities first, each in an
 * order that keeps crossings low. A link that skips layers passes through
 * a stand-in in each, so it counts where it runs; the stand-ins are
 * dropped at the end.
 */
function orderedLayers(keys, parents) {
  const depth = new Map();
  const depthOf = (k) => {
    if (!depth.has(k)) {
      depth.set(k, Math.max(-1, ...parents.get(k).map(depthOf)) + 1);
    }
    return depth.get(k);
  };
  keys.forEach(depthOf);
  // An entity that references nothing moves next to the first that uses it.
  for (const k of keys) {
    if (parents.get(k).length > 0) continue;
    const users = keys.filter((c) => parents.get(c).includes(k));
    if (users.length > 0) depth.set(k, Math.min(...users.map(depthOf)) - 1);
  }
  let layers = Array.from(
    { length: Math.max(...depth.values()) + 1 },
    () => [],
  );
  for (const k of keys) layers[depth.get(k)].push(k);
  const links = layers.map(() => []); // links[d]: [node in d - 1, node in d]
  for (const k of keys) {
    for (const p of parents.get(k)) {
      let left = p;
      for (let d = depth.get(p) + 1; d < depth.get(k); d++) {
        const stand = { from: p, to: k };
        layers[d].push(stand);
        links[d].push([left, stand]);
        left = stand;
      }
      links[depth.get(k)].push([left, k]);
    }
  }
  const places = () =>
    new Map(layers.flatMap((l) => l.map((node, i) => [node, i])));
  const total = () => {
    const at = places();
    return links.reduce(
      (n, l) => n + crossings(l.map(([a, b]) => [at.get(a), at.get(b)])),
      0,
    );
  };
  // Each layer in turn is sorted by the average place of what it links to
  // in the layer before (left to right) or after (right to left).
  const sortLayer = (d, side) => {
    const at = places();
    const near = new Map(layers[d].map((n) => [n, []]));
    for (const [a, b] of links[side === 0 ? d : d + 1] ?? []) {
      near.get(side === 0 ? b : a).push(at.get(side === 0 ? a : b));
    }
    const rank = new Map(
      layers[d].map((n, i) => [n, near.get(n).length ? mean(near.get(n)) : i]),
    );
    layers[d] = [...layers[d]].sort((a, b) => rank.get(a) - rank.get(b));
  };
  let best = layers;
  let fewest = total();
  for (let round = 0; round < 8 && fewest > 0; round++) {
    for (let d = 1; d < layers.length; d++) sortLayer(d, 0);
    for (let d = layers.length - 2; d >= 0; d--) sortLayer(d, 1);
    const now = total();
    if (now < fewest) {
      fewest = now;
      best = [...layers];
    }
  }
  layers = best;
  return layers.map((l) => l.filter((n) => typeof n === 'string'));
}

/**
 * Tops for `items` (`{ height, want }`, `want` the wished middle) stacked
 * in order with a gap between them, as near to their wishes as that
 * allows (least squares: runs that would overlap share their average).
 */
function stack(items) {
  const runs = [];
  let offset = 0;
  for (const { height, want } of items) {
    let run = { at: want - height / 2 - offset, n: 1 };
    while (runs.length > 0 && runs.at(-1).at > run.at) {
      const last = runs.pop();
      const n = last.n + run.n;
      run = { at: (last.at * last.n + run.at * run.n) / n, n };
    }
    runs.push(run);
    offset += height + CARD.gapY;
  }
  const starts = runs.flatMap((r) => new Array(r.n).fill(r.at));
  offset = 0;
  return items.map(({ height }, i) => {
    const top = starts[i] + offset;
    offset += height + CARD.gapY;
    return top;
  });
}

const STEP_X = CARD.width + CARD.gapX;

/** The height past which a column of cards goes on in the next one. */
const columnLimit = (heights) =>
  Math.max(
    ...heights,
    Math.sqrt(heights.reduce((a, h) => a + (h + CARD.gapY) * STEP_X, 0)) * 1.1,
  );

/** Place a connected group: `{ at: Map(key → {x, y}), width, height }`. */
function placeGroup(keys, relations, heights) {
  const parents = acyclicParents(keys, relations);
  const limit = columnLimit(keys.map((k) => heights.get(k)));
  const columns = [];
  for (const layer of orderedLayers(keys, parents)) {
    let used = Infinity;
    for (const k of layer) {
      if (used + heights.get(k) > limit) {
        columns.push([]);
        used = 0;
      }
      columns.at(-1).push(k);
      used += heights.get(k) + CARD.gapY;
    }
  }
  const near = new Map(keys.map((k) => [k, []]));
  for (const [k, list] of parents) {
    for (const p of list) {
      near.get(k).push(p);
      near.get(p).push(k);
    }
  }
  const middle = new Map();
  const settle = (column) => {
    const tops = stack(column.map((k, i) => {
      const linked = near.get(k).filter((n) => middle.has(n));
      return {
        height: heights.get(k),
        want: linked.length > 0
          ? mean(linked.map((n) => middle.get(n)))
          : middle.get(k) ?? i,
      };
    }));
    column.forEach((k, i) => middle.set(k, tops[i] + heights.get(k) / 2));
  };
  columns.forEach(settle);
  [...columns].reverse().forEach(settle);
  columns.forEach(settle);
  const topOf = (k) => middle.get(k) - heights.get(k) / 2;
  const top = Math.min(...keys.map(topOf));
  const at = new Map();
  columns.forEach((column, c) => {
    for (const k of column) at.set(k, { x: c * STEP_X, y: topOf(k) - top });
  });
  return {
    at,
    width: columns.length * STEP_X - CARD.gapX,
    height: Math.max(...keys.map((k) => at.get(k).y + heights.get(k))),
  };
}

/** Unrelated entities, packed under the shortest of `count` columns. */
function placeLoose(keys, heights, count) {
  const bottoms = new Array(Math.max(1, Math.min(count, keys.length))).fill(0);
  const at = new Map();
  for (const k of keys) {
    const c = bottoms.indexOf(Math.min(...bottoms));
    at.set(k, { x: c * STEP_X, y: bottoms[c] });
    bottoms[c] += heights.get(k) + CARD.gapY;
  }
  return {
    at,
    width: bottoms.length * STEP_X - CARD.gapX,
    height: Math.max(...bottoms) - CARD.gapY,
  };
}

/**
 * A place for each of `entities`, by key: what is referenced stands in a
 * column left of what references it, groups with no relation between them
 * stand apart, and entities with no relation come last. The same design
 * always gives the same places.
 */
export function arrange(design, entities = design.entities) {
  if (entities.length === 0) return {};
  const relations = relationsOf(design);
  const heights = new Map(entities.map((e) => [e.key, heightOf(e)]));
  const groups = components(entities.map((e) => e.key), relations);
  const linked = groups.filter((g) => g.length > 1)
    .sort((a, b) => b.length - a.length);
  const loose = groups.filter((g) => g.length === 1).flat();
  const blocks = linked.map((g) => placeGroup(g, relations, heights));
  const area = [...heights.values()].reduce(
    (a, h) => a + (h + CARD.gapY) * STEP_X,
    0,
  );
  const width = Math.max(
    ...blocks.map((b) => b.width),
    Math.sqrt(area) * 1.3,
    CARD.width,
  );
  if (loose.length > 0) {
    blocks.push(
      placeLoose(loose, heights, Math.floor((width + CARD.gapX) / STEP_X)),
    );
  }
  // Blocks fill rows from the left, as wide as the widest block.
  const out = {};
  let x = 0;
  let y = 0;
  let tallest = 0;
  for (const block of blocks) {
    if (x > 0 && x + block.width > width) {
      x = 0;
      y += tallest + CARD.gapY * 2;
      tallest = 0;
    }
    for (const [key, at] of block.at) {
      out[key] = {
        x: Math.round(CARD.gapY + x + at.x),
        y: Math.round(CARD.gapY + y + at.y),
      };
    }
    x += block.width + CARD.gapX;
    tallest = Math.max(tallest, block.height);
  }
  return out;
}

/**
 * Where every card stands: its place in the design, else the one it was
 * last shown at (`shown`, by key), else a new one. New places never move
 * the others: they start under everything already placed.
 */
export function placesOf(design, shown = {}) {
  const out = {};
  const missing = [];
  for (const e of design.entities) {
    const at = design.layout?.[e.key] ?? shown[e.key];
    if (at === undefined) missing.push(e);
    else out[e.key] = { x: at.x, y: at.y };
  }
  if (missing.length === 0) return out;
  const placed = boundsOf(design, out);
  const fresh = arrange(design, missing);
  const dx = placed === undefined ? 0 : placed.x - CARD.gapY;
  const dy = placed === undefined ? 0 : placed.y + placed.height;
  for (const [k, at] of Object.entries(fresh)) {
    out[k] = { x: at.x + dx, y: at.y + dy };
  }
  return out;
}

/** The box around every placed card, or undefined when there is none.
 * `columns` (`shownColumns`) gives the heights when not all are listed. */
export function boundsOf(design, places, columns) {
  const boxes = design.entities.filter((e) => places[e.key] !== undefined)
    .map((e) => ({
      ...places[e.key],
      height: cardHeight((columns?.get(e.key) ?? e.columns).length),
    }));
  if (boxes.length === 0) return undefined;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x)) + CARD.width - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  };
}

/** A free place for a card of `height`, as near as possible to `near`
 * (the wished middle). */
export function freePlace(design, places, height, near) {
  const cards = design.entities.filter((e) => places[e.key] !== undefined)
    .map((e) => ({ ...places[e.key], height: heightOf(e) }));
  const pad = CARD.gapY / 2;
  const free = (x, y) =>
    cards.every((c) =>
      x + CARD.width + pad <= c.x || c.x + CARD.width + pad <= x ||
      y + height + pad <= c.y || c.y + c.height + pad <= y
    );
  const x0 = Math.round(near.x - CARD.width / 2);
  const y0 = Math.round(near.y - height / 2);
  const step = CARD.gapY;
  for (let ring = 0;; ring++) {
    let best;
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const far = i * i + j * j;
        if (best !== undefined && far >= best.far) continue;
        const at = { x: x0 + i * step, y: y0 + j * step };
        if (free(at.x, at.y)) best = { at, far };
      }
    }
    if (best !== undefined) return best.at;
  }
}

/** `design` with every card's place stored. */
export const withPlaces = (design, places) => ({
  ...design,
  layout: { ...design.layout, ...places },
});

// ------------------------------------------------------------------ view

/** The zoom levels the buttons step through; the ends are the limits. */
export const ZOOMS = [0.1, 0.17, 0.25, 0.33, 0.5, 0.67, 0.8, 1, 1.25, 1.5, 2];

const clampZoom = (k) => Math.min(ZOOMS.at(-1), Math.max(ZOOMS[0], k));

/** The next level of {@link ZOOMS} above (`1`) or below (`-1`) `k`. */
export const nextZoom = (k, direction) =>
  (direction > 0
    ? ZOOMS.find((z) => z > k + 0.001)
    : ZOOMS.findLast((z) => z < k - 0.001)) ?? clampZoom(k);

/**
 * `view` (`{ x, y, k }`: a design point p is drawn at `p * k + (x, y)`)
 * at zoom `k`, with the design point under `at` staying there.
 */
export function zoomAt(view, k, at) {
  const to = clampZoom(k);
  const by = to / view.k;
  return {
    k: to,
    x: at.x - (at.x - view.x) * by,
    y: at.y - (at.y - view.y) * by,
  };
}

/** The design point drawn at `at`. */
export const toDesign = (view, at) => ({
  x: (at.x - view.x) / view.k,
  y: (at.y - view.y) / view.k,
});

/** The zoom a ctrl + wheel turn or a pinch step of `deltaY` leads to. */
export const wheelZoom = (k, deltaY) =>
  k * Math.exp(-Math.max(-25, Math.min(25, deltaY)) * 0.01);

/** The room kept free around what is brought into view: the diagram's own
 * controls stand at the top and the bottom. */
const MARGIN = { side: 44, top: 60, bottom: 56 };

/** The view that shows all of `box` in `size`: centred along, from the top
 * down, and never larger than 100%. */
export function fitView(box, size) {
  const width = size.width - 2 * MARGIN.side;
  const height = size.height - MARGIN.top - MARGIN.bottom;
  const k = clampZoom(Math.min(1, width / box.width, height / box.height));
  return {
    k,
    x: MARGIN.side + Math.max(0, (width - box.width * k) / 2) - box.x * k,
    y: MARGIN.top - box.y * k,
  };
}

/**
 * `view` moved just enough to show the card at `box`; unchanged while its
 * full width, its header and its first rows are in sight.
 */
export function reveal(view, box, size) {
  const left = box.x * view.k + view.x;
  const top = box.y * view.k + view.y;
  const width = box.width * view.k;
  const height = box.height * view.k;
  const enough = Math.min(height, (CARD.header + 3 * CARD.row) * view.k);
  if (
    left >= 0 && left + width <= size.width &&
    top >= 0 && top + enough <= size.height
  ) return view;
  const into = (from, length, start, end) =>
    from < start || length > end - start
      ? start - from
      : Math.min(0, end - from - length);
  return {
    k: view.k,
    x: view.x + into(left, width, MARGIN.side, size.width - MARGIN.side),
    y: view.y + into(top, height, MARGIN.top, size.height - MARGIN.bottom),
  };
}

// ------------------------------------------------------------------ text

const cut = (text, room) =>
  text.length <= room ? text : `${text.slice(0, Math.max(1, room - 1))}…`;

/**
 * `left` and `right` as they fit on one line of `room` characters. The
 * right one gives way first, but keeps up to `keep` characters.
 */
export function fitLine(left, right, room, keep = 10) {
  const l = cut(left, Math.max(1, room - Math.min(keep, right.length) - 1));
  return [l, cut(right, room - l.length - 1)];
}
