/**
 * @fileoverview Tests for the diagram's geometry (client/layout.js): the
 * relations and their cardinality, a relation made by dragging, the
 * arrangement, lines that go round cards, and the math of zoom and pan.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import * as l from './client/layout.js';

// deno-lint-ignore no-explicit-any
type Any = any;

/** A table with an `id`, and a foreign key per name in `targets`. */
const table = (key: string, targets: string[] = [], extra: Any = {}): Any => ({
  key,
  name: key.toLowerCase(),
  columns: [
    { name: 'id', use: 'ulid' },
    ...targets.map((t) => ({ name: `${t}Id`, use: 'varchar', length: 26 })),
  ],
  pk: ['id'],
  fk: targets.map((t) => ({ alias: t, model: t, on: { [`${t}Id`]: 'id' } })),
  ...extra,
});

const design = (...entities: Any[]): Any => ({
  format: 1,
  name: 'T',
  entities,
});

const boxesOf = (d: Any, places: Any) =>
  d.entities.map((e: Any) => ({
    key: e.key,
    ...places[e.key],
    width: l.CARD.width,
    height: l.cardHeight(e.columns.length),
  }));

/** The pairs of cards closer than `gap`. */
function tooClose(d: Any, places: Any, gap = 1): string[] {
  const boxes = boxesOf(d, places);
  return boxes.flatMap((a: Any, i: number) =>
    boxes.slice(i + 1).filter((b: Any) =>
      a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
      a.y < b.y + b.height + gap && b.y < a.y + a.height + gap
    ).map((b: Any) => `${a.key}/${b.key}`)
  );
}

/** 60 tables with relations from a fixed sequence, cycles included. */
function bigDesign(): Any {
  let seed = 7;
  const next = (n: number) =>
    (seed = (seed * 1103515245 + 12345) % 2 ** 31) % n;
  return design(...Array.from({ length: 60 }, (_, i) => {
    const targets = new Set(
      Array.from({ length: next(4) }, () => `T${next(48)}`),
    );
    const e = table(`T${i}`, i < 48 ? [...targets] : []);
    for (let c = next(14); c > 0; c--) {
      e.columns.push({ name: `field${c}`, use: 'text' });
    }
    return e;
  }));
}

describe('layout: relations', () => {
  const people = table('People');
  const relation = (extra: Any = {}) =>
    l.relationsOf(design(people, table('Cards', ['People'], extra)))[0];

  it('says how many rows may point at one, by the rule norm derives', () => {
    asserts.assertEquals(relation().many, true);
    const cases: [Any, boolean, string][] = [
      [{ pk: ['PeopleId'] }, false, 'the whole primary key'],
      [{ pk: ['id', 'PeopleId'] }, true, 'a part of the primary key'],
      [
        { unique: [{ name: 'u', columns: ['PeopleId'] }] },
        false,
        'a unique constraint',
      ],
      [
        { unique: [{ name: 'u', columns: ['PeopleId', 'id'] }] },
        true,
        'a part of a unique constraint',
      ],
    ];
    for (const [extra, many, why] of cases) {
      asserts.assertEquals(relation(extra).many, many, why);
    }
    const fk = (reverseCardinality: string) => ({
      pk: ['PeopleId'],
      fk: [{
        alias: 'P',
        model: 'People',
        on: { PeopleId: 'id' },
        reverseCardinality,
      }],
    });
    asserts.assertEquals(relation(fk('hasMany')).many, true, 'as declared');
    asserts.assertEquals(relation(fk('hasOne')).many, false, 'as declared');
  });

  it('is optional while a column of the key is nullable', () => {
    asserts.assertEquals(relation().optional, false);
    const columns = [
      { name: 'id', use: 'ulid' },
      { name: 'PeopleId', use: 'ulid', nullable: true },
    ];
    asserts.assertEquals(relation({ columns }).optional, true);
    columns[0] = { ...columns[0], nullable: true };
    columns[1] = { name: 'PeopleId', use: 'ulid' };
    asserts.assertEquals(relation({ columns }).optional, false);
  });

  it('leaves out a relation to an entity that is not there', () => {
    asserts.assertEquals(l.relationsOf(design(table('A', ['Gone']))), []);
  });

  it('finds the neighbours both ways, never the entity itself', () => {
    const relations = l.relationsOf(
      design(table('A', ['A', 'B']), table('B'), table('C', ['A']), table('D')),
    );
    asserts.assertEquals([...l.neighboursOf(relations, 'A')], ['B', 'C']);
    asserts.assertEquals([...l.neighboursOf(relations, 'D')], []);
  });

  it('lists only key columns with keysOnly', () => {
    const d = design(
      table('A', [], {
        columns: [{ name: 'id' }, { name: 'code' }, { name: 'x' }],
      }),
      table('B', ['A'], {
        columns: [{ name: 'id' }, { name: 'AId' }, { name: 'y' }],
        fk: [{ alias: 'A', model: 'A', on: { AId: 'code' } }],
      }),
    );
    const names = (keysOnly: boolean) =>
      [...l.shownColumns(d, keysOnly)].map(([key, columns]: Any) => [
        key,
        columns.map((c: Any) => c.name).join(),
      ]);
    asserts.assertEquals(names(true), [['A', 'id,code'], ['B', 'id,AId']]);
    asserts.assertEquals(names(false), [['A', 'id,code,x'], ['B', 'id,AId,y']]);
  });
});

describe('layout: a relation made by dragging', () => {
  const d = design(
    table('Users'),
    table('Orders', ['Users']),
    table('Lines', [], { pk: ['id', 'line'] }),
    table('Loose', [], { pk: undefined }),
    table('Report', [], { type: 'QUERY', pk: undefined }),
  );
  const drag = (from: string, to: string) => {
    const at = (text: string) => {
      const [key, column] = text.split('.');
      return { key, column };
    };
    return l.relationByDrag(d, at(from), at(to)) as Any;
  };

  it('takes the column dropped on, or the single primary key of the card', () => {
    asserts.assertEquals(drag('Lines.id', 'Users').pair, ['id', 'id']);
    asserts.assertEquals(drag('Orders.id', 'Orders.UsersId').pair, [
      'id',
      'UsersId',
    ]);
    asserts.assertEquals(drag('Orders.id', 'Lines.line').pair, ['id', 'line']);
  });

  it('refuses, saying why, what the drop does not settle', () => {
    asserts.assertMatch(drag('Orders.id', 'Lines').refused, /several columns/);
    asserts.assertMatch(drag('Orders.id', 'Loose').refused, /no primary key/);
    asserts.assertMatch(drag('Orders.id', 'Report').refused, /is a query/);
    asserts.assertMatch(
      drag('Orders.UsersId', 'Users').refused,
      /already references Users\.id/,
    );
  });

  it('is nothing when dropped back where it started', () => {
    asserts.assertEquals(drag('Orders.id', 'Orders.id'), {});
    asserts.assertEquals(drag('Orders.id', 'Orders'), {});
  });
});

describe('layout: arrange', () => {
  it('puts what is referenced in a column left of what references it', () => {
    // Listed against the order of their references.
    const d = design(
      table('Lines', ['Orders', 'Products']),
      table('Orders', ['Users']),
      table('Products'),
      table('Users'),
    );
    const at: Any = l.arrange(d);
    for (const { from, to } of l.relationsOf(d)) {
      asserts.assert(
        at[to].x + l.CARD.width < at[from].x,
        `${to} is left of ${from}`,
      );
    }
    asserts.assertEquals(tooClose(d, at, l.CARD.gapY), []);
  });

  it('orders a column so that its lines do not cross', () => {
    const d = design(
      table('P1'),
      table('P2'),
      table('P3'),
      table('C3', ['P3']),
      table('C2', ['P2', 'P3']),
      table('C1', ['P1', 'P2']),
    );
    const at: Any = l.arrange(d);
    const down = (keys: string[]) => keys.sort((a, b) => at[a].y - at[b].y);
    const parents = down(['P1', 'P2', 'P3']).join();
    const children = down(['C1', 'C2', 'C3']).join();
    asserts.assertEquals(children, parents.replaceAll('P', 'C'));
  });

  it('stands a table level with the middle of those that reference it', () => {
    const d = design(
      table('Root'),
      table('C1', ['Root']),
      table('C2', ['Root']),
      table('C3', ['Root']),
    );
    const at: Any = l.arrange(d);
    const height = l.cardHeight(2) - l.cardHeight(1);
    asserts.assertAlmostEquals(at.Root.y, at.C2.y + height / 2, 1);
  });

  it('handles cycles and self references', () => {
    const d = design(
      table('A', ['C', 'A']),
      table('B', ['A']),
      table('C', ['B']),
      table('Self', ['Self']),
    );
    const at: Any = l.arrange(d);
    asserts.assertEquals(Object.keys(at).sort(), ['A', 'B', 'C', 'Self']);
    asserts.assertEquals(tooClose(d, at, l.CARD.gapY), []);
    asserts.assertEquals(
      new Set([at.A.x, at.B.x, at.C.x]).size,
      3,
      'a cycle still reads left to right',
    );
  });

  it('sets unrelated tables apart, after the related ones', () => {
    const d = design(table('Alone'), table('Child', ['Root']), table('Root'));
    const at: Any = l.arrange(d);
    asserts.assert(at.Alone.y > at.Child.y || at.Alone.x > at.Child.x);
    asserts.assertEquals(tooClose(d, at, l.CARD.gapY), []);
  });

  it('spreads many tables that reference one over several columns', () => {
    const d = design(
      table('Root'),
      ...Array.from({ length: 30 }, (_, i) => table(`C${i}`, ['Root'])),
    );
    const at: Any = l.arrange(d);
    const columns = new Set(Object.values(at).map((p: Any) => p.x));
    asserts.assert(columns.size > 3, `${columns.size} columns`);
    asserts.assertEquals(tooClose(d, at, l.CARD.gapY), []);
  });

  it('never overlaps cards, and gives the same places every time', () => {
    const d = bigDesign();
    const at = l.arrange(d);
    asserts.assertEquals(Object.keys(at).length, 60);
    asserts.assertEquals(tooClose(d, at, l.CARD.gapY), []);
    asserts.assertEquals(l.arrange(structuredClone(d)), at);
  });

  it('places nothing for no entities', () => {
    asserts.assertEquals(l.arrange(design()), {});
  });
});

describe('layout: places', () => {
  it('keeps stored and shown places, and puts new cards under them', () => {
    const d = {
      ...design(table('A'), table('B', ['A']), table('C', ['A'])),
      layout: { A: { x: 900, y: 15 } },
    };
    const at: Any = l.placesOf(d, { A: { x: 1, y: 1 }, B: { x: 7, y: 400 } });
    asserts.assertEquals([at.A, at.B], [{ x: 900, y: 15 }, { x: 7, y: 400 }]);
    asserts.assert(at.C.y >= 400 + l.cardHeight(2), 'under the lowest card');
    asserts.assertEquals(tooClose(d, at), []);
  });

  it('finds the free place nearest to the wished one', () => {
    const d = design(table('A'));
    const height = l.cardHeight(1);
    const wished = { x: 384, y: 266 };
    const near = {
      x: wished.x + l.CARD.width / 2,
      y: wished.y + height / 2,
    };
    asserts.assertEquals(l.freePlace(d, {}, height, near), wished);
    const taken = { A: wished };
    const at = l.freePlace(d, taken, height, near);
    asserts.assertEquals(
      tooClose(design(table('A'), table('B')), { ...taken, B: at }, 1),
      [],
    );
    asserts.assert(Math.abs(at.y - wished.y) <= height + 2 * l.CARD.gapY);
  });

  it('measures the box round the cards by the rows they show', () => {
    const d = design(table('A'), table('B', ['A']));
    const at = { A: { x: 10, y: 40 }, B: { x: 400, y: 5 } };
    asserts.assertEquals(l.boundsOf(d, at), {
      x: 10,
      y: 5,
      width: 390 + l.CARD.width,
      height: 35 + l.cardHeight(1),
    });
    const none = new Map([['A', []], ['B', []]]);
    asserts.assertEquals(l.boundsOf(d, at, none)!.height, 35 + l.cardHeight(0));
    asserts.assertEquals(l.boundsOf(d, {}), undefined);
  });
});

/** Points along the path `d` (M, H and C commands), close together. */
function trace(d: string): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  let at = { x: 0, y: 0 };
  for (const [, op, args] of d.matchAll(/([MHC])([^MHC]*)/g)) {
    const n = args.trim().split(/[ ,]+/).map(Number);
    if (op === 'M') at = { x: n[0], y: n[1] };
    const p = op === 'C'
      ? [at, { x: n[0], y: n[1] }, { x: n[2], y: n[3] }, { x: n[4], y: n[5] }]
      : [at, at, { x: n[0], y: at.y }, { x: n[0], y: at.y }];
    if (op !== 'M') {
      for (let t = 0; t <= 1; t += 0.01) {
        const w = [
          (1 - t) ** 3,
          3 * t * (1 - t) ** 2,
          3 * t * t * (1 - t),
          t ** 3,
        ];
        out.push({
          x: w.reduce((a, k, i) => a + k * p[i].x, 0),
          y: w.reduce((a, k, i) => a + k * p[i].y, 0),
        });
      }
      at = p[3];
    }
  }
  return out;
}

const over = (points: { x: number; y: number }[], box: Any) =>
  points.some((p) =>
    p.x > box.x && p.x < box.x + box.width && p.y > box.y &&
    p.y < box.y + box.height
  );

describe('layout: lines', () => {
  const card = (x: number, y: number) => ({
    x,
    y,
    width: l.CARD.width,
    height: 200,
  });
  const left = card(0, 0);
  const middle = card(400, 0);
  const right = card(800, 0);
  const row = (c: Any, y = 60) => ({ x: c.x, row: c.y + y });

  it('leave from the sides that face each other, whichever way', () => {
    const line = l.router([left, right]);
    const { ends } = line(row(left), row(right));
    asserts.assertEquals(ends, [
      { x: l.CARD.width, y: 60, out: 1 },
      { x: 800, y: 60, out: -1 },
    ]);
    const back = line(row(right), row(left)).ends;
    asserts.assertEquals(back, [ends[1], ends[0]]);
  });

  it('go round a card that stands between', () => {
    const straight = trace(l.router([left, right])(row(left), row(right)).d);
    asserts.assert(over(straight, middle), 'it would run behind the card');
    const line = l.router([left, middle, right]);
    for (const [a, b] of [[left, right], [right, left]]) {
      const { d, ends } = line(row(a), row(b));
      const points = trace(d);
      asserts.assert(!over(points, middle), d);
      asserts.assertEquals([points[0].x, points.at(-1)!.x].map(Math.round), [
        ends[0].x,
        ends[1].x,
      ]);
    }
  });

  it('run beside each other past a card, not on top of each other', () => {
    const line = l.router([left, middle, right]);
    const lanes = [60, 100].map((y) =>
      trace(line(row(left, y), row(right, y)).d)
        .find((p) => p.x >= middle.x + middle.width / 2)!.y
    );
    asserts.assert(Math.abs(lanes[0] - lanes[1]) >= 5, lanes.join());
  });

  it('go round the left of two cards in one column', () => {
    const below = card(20, 300);
    const { d, ends } = l.router([left, below])(row(left), row(below));
    asserts.assertEquals(ends.map((e: Any) => e.out), [-1, -1]);
    const points = trace(d);
    asserts.assert(!over(points, left) && !over(points, below), d);
  });
});

describe('layout: zoom and pan', () => {
  const view = { x: 30, y: -40, k: 0.8 };
  const at = { x: 210, y: 95 };

  it('keeps the design point under the pointer while zooming', () => {
    for (const k of [0.25, 1, 2]) {
      const to = l.zoomAt(view, k, at);
      asserts.assertEquals(to.k, k);
      const before = l.toDesign(view, at);
      const after = l.toDesign(to, at);
      asserts.assertAlmostEquals(after.x, before.x, 1e-9);
      asserts.assertAlmostEquals(after.y, before.y, 1e-9);
    }
  });

  it('stays between 25% and 200%', () => {
    asserts.assertEquals(l.zoomAt(view, 0.01, at).k, 0.25);
    asserts.assertEquals(l.zoomAt(view, 9, at).k, 2);
    asserts.assertEquals(l.nextZoom(2, 1), 2);
    asserts.assertEquals(l.nextZoom(0.25, -1), 0.25);
  });

  it('steps from any zoom to the level next to it', () => {
    asserts.assertEquals([l.nextZoom(1, 1), l.nextZoom(1, -1)], [1.25, 0.8]);
    asserts.assertEquals([l.nextZoom(0.9, 1), l.nextZoom(0.9, -1)], [1, 0.8]);
  });

  it('zooms in for a turn up, out for a turn down, never in one leap', () => {
    asserts.assert(l.wheelZoom(1, -4) > 1 && l.wheelZoom(1, 4) < 1);
    asserts.assertAlmostEquals(l.wheelZoom(l.wheelZoom(1, 9), -9), 1, 1e-9);
    asserts.assertEquals(l.wheelZoom(1, -500), l.wheelZoom(1, -25));
  });

  /** The box as drawn. */
  const drawn = (v: Any, box: Any) => ({
    left: box.x * v.k + v.x,
    top: box.y * v.k + v.y,
    right: (box.x + box.width) * v.k + v.x,
    bottom: (box.y + box.height) * v.k + v.y,
  });
  const size = { width: 1000, height: 700 };

  it('fits the whole box, and never enlarges it', () => {
    const wide = { x: -200, y: 50, width: 3000, height: 900 };
    const v = l.fitView(wide, size);
    const d = drawn(v, wide);
    asserts.assert(d.left >= 0 && d.right <= size.width);
    asserts.assert(d.top >= 0 && d.bottom <= size.height);
    asserts.assert(v.k < 1);
    const long = { x: 0, y: 0, width: 300, height: 1500 };
    asserts.assert(drawn(l.fitView(long, size), long).bottom <= size.height);
    const small = { x: 0, y: 0, width: 200, height: 100 };
    asserts.assertEquals(l.fitView(small, size).k, 1);
    const huge = { x: 0, y: 0, width: 90000, height: 100 };
    asserts.assertEquals(l.fitView(huge, size).k, 0.25);
  });

  it('brings a card into view, and moves nothing when it is in view', () => {
    const box = { x: 0, y: 0, width: 232, height: 300 };
    const still = { x: 100, y: 100, k: 1 };
    asserts.assertStrictEquals(l.reveal(still, box, size), still);
    for (const [x, y] of [[-900, 0], [5000, 0], [100, -800], [100, 5000]]) {
      const d = drawn(l.reveal({ x, y, k: 0.5 }, box, size), box);
      asserts.assert(d.left >= 0 && d.right <= size.width, `${x},${y}`);
      asserts.assert(d.top >= 0 && d.bottom <= size.height, `${x},${y}`);
    }
    const tall = { ...box, height: 4000 };
    for (const y of [-900, 900]) {
      const { top } = drawn(l.reveal({ x: 100, y, k: 1 }, tall, size), tall);
      asserts.assert(top >= 0 && top < 100, 'its header, when it is too tall');
    }
  });
});

describe('layout: text of a card row', () => {
  it('cuts the type before the name, and always fits the row', () => {
    asserts.assertEquals(l.fitLine('id', 'ulid', 30), ['id', 'ulid']);
    asserts.assertEquals(l.fitLine('status', 'enum(draft, placed)', 20), [
      'status',
      'enum(draft, …',
    ]);
    for (const room of [12, 20, 30]) {
      const [a, b] = l.fitLine('a'.repeat(40), 'varchar(255)', room);
      asserts.assert(a.length + b.length + 1 <= room, `${a} ${b}`);
      asserts.assert(a.endsWith('…'));
    }
  });
});
