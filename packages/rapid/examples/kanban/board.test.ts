/**
 * The board's routes over a fresh in-memory store, driven through
 * `client()`: no port, no timers.
 *
 * @module
 */
import { client, describe, it } from '@tundralibs/rapid/testing';
import * as asserts from '@std/asserts';
import { Application } from '@tundralibs/rapid';
import { board } from './board.ts';
import { TaskStore } from './store.ts';
import type { BoardData, ComposerData } from './views.ts';

const boot = async () => {
  const app = await Application.initialize({
    name: 'kanban-test',
    logger: { handlers: [] },
  });
  board(app, new TaskStore());
  return client(app);
};

describe('kanban board (routes over a fresh store)', () => {
  it('the board groups by lane; ?owner= narrows lanes but not the chip roster', async () => {
    const http = await boot();
    const { body: all } = await http.get<BoardData>('/board');
    asserts.assertEquals(all.owners, ['Ada', 'Grace', 'Lin']);
    asserts.assertEquals(all.lanes.todo.length, 3);
    const { body: filtered } = await http.get<BoardData>('/board', {
      query: { owner: 'Ada' },
    });
    asserts.assertEquals(filtered.owner, 'Ada');
    const owners = Object.values(filtered.lanes).flat().map((t) => t.owner);
    asserts.assertEquals([...new Set(owners)], ['Ada']);
    // The chips must keep rendering EVERY owner while filtered.
    asserts.assertEquals(filtered.owners, ['Ada', 'Grace', 'Lin']);
  });

  it('a move walks the lane order, keeps the filter, and is a 404 or a 400 otherwise', async () => {
    const http = await boot();
    const { body: start } = await http.get<BoardData>('/board');
    const { id, owner } = start.lanes.todo[0]!;
    const { body: after } = await http.post<BoardData>(
      `/board/tasks/${id}/move/fwd`,
      { query: { owner } },
    );
    asserts.assert(after.lanes.doing.some((t) => t.id === id));
    asserts.assertEquals(after.owner, owner);
    const refused = await Promise.all([
      http.post('/board/tasks/nope/move/fwd'),
      http.post(`/board/tasks/${id}/move/sideways`),
    ]);
    asserts.assertEquals(refused.map((r) => r.status), [404, 400]);
  });

  it('the composer answers its union: an error keeps the values, success lands in todo', async () => {
    const http = await boot();
    // formState()'s error arm IS the union's error state — per-field
    // problems under `fields`, the submitted primitives under `values`.
    const { status, body: rejected } = await http.post<ComposerData>(
      '/board/tasks',
      { body: { title: '  ', owner: 'Ada' } },
    );
    asserts.assertEquals([status, rejected.state], [200, 'error']);
    if (rejected.state !== 'error') throw new Error('unreachable');
    asserts.assertEquals(rejected.values['owner'], 'Ada');
    asserts.assertEquals(Object.keys(rejected.fields), ['title']);

    const { body: accepted } = await http.post<ComposerData>('/board/tasks', {
      body: { title: 'Ship it', owner: 'Ada', tag: 'bug' },
    });
    asserts.assertEquals(accepted.state, 'clean');
    const { body: now } = await http.get<BoardData>('/board');
    asserts.assertEquals(
      now.lanes.todo.find((t) => t.title === 'Ship it')?.tag,
      'bug',
    );
  });
});
