/**
 * @fileoverview Tests for undo and redo (client/history.js).
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import * as h from './client/history.js';

// deno-lint-ignore no-explicit-any
type Any = any;

const design = (...keys: string[]): Any => ({
  format: 1,
  name: 'T',
  entities: keys.map((key) => ({ key, name: key, columns: [] })),
});

describe('history', () => {
  it('walks back and forward through every state', () => {
    let history: Any = h.emptyHistory();
    for (const state of ['a', 'b', 'c']) history = h.record(history, state);
    let now: Any = 'd';
    const seen: Any[] = [];
    for (const step of [h.undo, h.undo, h.undo, h.redo, h.redo, h.redo]) {
      const r = step(history, now)!;
      now = r.state;
      history = r.history;
      seen.push(now);
    }
    asserts.assertEquals(seen, ['c', 'b', 'a', 'b', 'c', 'd']);
    asserts.assertEquals(h.redo(history, now), undefined);
    asserts.assertEquals(h.undo(h.emptyHistory() as Any, 'a'), undefined);
  });

  it('forgets what was undone once something else changes', () => {
    const { history } = h.undo(h.record(h.emptyHistory() as Any, 'a'), 'b')!;
    asserts.assertEquals(h.redo(h.record(history, 'a'), 'c'), undefined);
  });

  it(`keeps the last ${h.HISTORY_LIMIT} steps`, () => {
    let history: Any = h.emptyHistory();
    for (let i = 0; i < h.HISTORY_LIMIT + 5; i++) {
      history = h.record(history, i);
    }
    asserts.assertEquals(history.past.length, h.HISTORY_LIMIT);
    asserts.assertEquals([history.past[0], history.past.at(-1)], [
      5,
      h.HISTORY_LIMIT + 4,
    ]);
  });

  it('knows the saved design again by its content', () => {
    asserts.assert(h.sameDesign(design('A'), design('A')));
    asserts.assert(!h.sameDesign(design('A'), design('A', 'B')));
  });
});

describe('history: the entity shown after a step', () => {
  const changed = (d: Any, key: string) => ({
    ...d,
    entities: d.entities.map((e: Any) =>
      e.key === key ? { ...e, comment: 'x' } : e
    ),
  });

  it('is the one the step brought back', () => {
    const show = (selected?: string) =>
      h.entityToShow(design('A'), design('A', 'B'), selected);
    asserts.assertEquals([show('A'), show()], ['B', 'B']);
  });

  it('stays the selected one while it is there and concerned', () => {
    const two = design('A', 'B');
    asserts.assertEquals(h.entityToShow(two, changed(two, 'B'), 'B'), 'B');
    asserts.assertEquals(h.entityToShow(two, changed(two, 'A'), 'B'), 'A');
    asserts.assertEquals(h.entityToShow(two, structuredClone(two), 'B'), 'B');
  });

  it('is none after a step that brought several back, as an import undone', () => {
    const show = (selected: string) =>
      h.entityToShow(design('X'), design('A', 'B', 'X'), selected);
    asserts.assertEquals(show('Gone'), undefined);
    asserts.assertEquals(show('X'), 'X');
  });
});
