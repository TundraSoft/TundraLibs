/**
 * The board's routes — every one the page runs on, plus the teammate
 * bot. One route per REGION: the page (`/board/ui`) composes the
 * same payloads the fragment routes serve, and every route answers JSON
 * to a plain request (`prefer` defaults to `'json'`) — the whole app is
 * curl-able. Mutations go through the {@link TaskStore}, whose
 * activity seam is what makes the live channel fire (wired in main.ts).
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import type { Application } from '@tundralibs/rapid';
import { param, payload, query } from '@tundralibs/rapid/binders';
import { RapidError } from '@tundralibs/rapid/errors';
import { formState } from '@tundralibs/rapid/ui';
import type { RapidContextQuery } from '@tundralibs/rapid/types';
import type { TaskStore } from './store.ts';
import { LANES } from './types.ts';
import {
  ActivityView,
  AppView,
  BoardView,
  ComposerView,
  Chrome,
  PrintView,
  StatsView,
} from './views.ts';

/** The bot's occasional new cards — ops chatter for the demo. */
const BOT_CARDS = [
  'Investigate the 3am latency blip',
  'Bump the runtime cache headers',
  'Triage the flaky reconnect report',
  'Refresh the on-call runbook',
];

/** What a filed card must look like — validates AND documents the body. */
const TaskBody = Guardian.object({
  title: Guardian.string().trim().minLength(1, 'A card needs a title.'),
  owner: Guardian.string().trim().optional(),
  tag: Guardian.string().test(
    (t) => ['feature', 'bug', 'ops'].includes(t),
    'tag must be feature, bug or ops',
  ).optional(),
});

// What each route answers with — checked against the reply in
// DEVELOPMENT, shown in the OpenAPI document, typed by `rapid sdk`.
const TaskShape = Guardian.object({
  id: Guardian.string(),
  title: Guardian.string(),
  owner: Guardian.string(),
  tag: Guardian.enum(['bug', 'feature', 'ops'] as const),
  lane: Guardian.enum(LANES),
  updatedAt: Guardian.string(),
}).describe({ title: 'Task' });
const BoardShape = Guardian.object({
  lanes: Guardian.object({
    todo: Guardian.array(TaskShape),
    doing: Guardian.array(TaskShape),
    review: Guardian.array(TaskShape),
    done: Guardian.array(TaskShape),
  }),
  owners: Guardian.array(Guardian.string()),
  owner: Guardian.string().optional(),
}).describe({ title: 'Board' });
const StatsShape = Guardian.object({
  counts: Guardian.object({
    todo: Guardian.number(),
    doing: Guardian.number(),
    review: Guardian.number(),
    done: Guardian.number(),
  }),
});
const ActivityShape = Guardian.object({
  rows: Guardian.array(
    Guardian.object({ at: Guardian.string(), text: Guardian.string() }),
  ),
});
// The composer's union: a clean form, or `formState()`'s error arm.
const ComposerShape = Guardian.discriminatedUnion('state', [
  Guardian.object({ state: Guardian.literal('clean') }),
  Guardian.object({
    state: Guardian.literal('error'),
    message: Guardian.string(),
    fields: Guardian.record(Guardian.string()),
    values: Guardian.record(Guardian.string()),
  }),
]);

/** `?owner=` as the chips send it (empty string = no filter). */
const ownerOf = ({ filters }: RapidContextQuery): string | undefined =>
  (filters['owner'] as { $eq?: string } | undefined)?.$eq || undefined;

/** Register the board's routes on `app`. */
export function board(app: Application, store: TaskStore): void {
  // `layout` is the group's TIER-2 chrome, nesting inside the app core
  // (main.ts's `ui: { core: BoardCore }`); /print below opts out of it.
  const group = app.group('/board', { layout: Chrome });

  const snapshot = (asked: RapidContextQuery) => {
    const owner = ownerOf(asked);
    return {
      lanes: store.lanes(owner),
      owners: store.owners(),
      ...(owner !== undefined ? { owner } : {}),
    };
  };

  // The board region — fragment on a swap, JSON otherwise. The chips
  // filter by `?owner=` via withQuery; the move buttons re-request this
  // same shape through their own route below.
  group.get('/', {
    bind: [query()],
    openapi: { description: 'The board: tasks per lane, owners, active filter.' },
    template: BoardView,
    response: BoardShape,
  }, (asked) => ({ content: snapshot(asked) }));

  // The PAGE — one payload feeding AppView, which composes the fragment
  // templates, all wrapped in the group's layout (prefer: 'html').
  group.get('/ui', {
    bind: [query()],
    openapi: { description: 'The Flightdeck page — the same regions, composed.' },
    template: { render: AppView, prefer: 'html' },
  }, (asked) => ({
    content: {
      ...snapshot(asked),
      counts: store.counts(),
      rows: store.activity(),
    },
  }));

  // The PRINT view: `layout: false` opts this one route out of the
  // chrome — straight into the core (document + css, no masthead, no
  // composer). Same board data, same ?owner= filter.
  group.get('/print', {
    bind: [query()],
    openapi: { description: 'A print-friendly board snapshot.' },
    template: {
      render: PrintView,
      prefer: 'html',
      layout: false,
      title: 'Flightdeck — print',
    },
  }, (asked) => ({ content: snapshot(asked) }));

  group.get('/stats', {
    openapi: { description: 'Lane tallies (the stats rail).' },
    template: StatsView,
    response: StatsShape,
  }, () => ({ content: { counts: store.counts() } }));

  group.get('/activity', {
    openapi: { description: 'Newest-first activity feed.' },
    template: ActivityView,
    response: ActivityShape,
  }, () => ({ content: { rows: store.activity() } }));

  // The composer POST answers with the COMPOSER fragment: `formState()`
  // runs the schema and, on failure, hands back the union's error arm
  // ready to render (message + per-field problems + the values kept, as
  // a 200 — the runtime never swaps a non-2xx, so recoverable input
  // problems are state, not failures). Success returns a clean form;
  // app.js chains the board + stats refreshes off rapid:swapped.
  group.post('/tasks', {
    bind: [payload()],
    openapi: { description: 'File a card. Fields: title, owner, tag.' },
    template: ComposerView,
    response: ComposerShape,
  }, async (body) => {
    const form = await formState(TaskBody, body);
    if (!form.ok) return { content: form.error };
    const { title, owner, tag } = form.data;
    store.add(
      title,
      owner || 'Unassigned',
      (tag ?? 'feature') as 'feature' | 'bug' | 'ops', // test() proved it
    );
    return { content: { state: 'clean' } };
  });

  // Moves ride the URL entirely (`:dir:` is a param, the filter comes
  // along as `?owner=` via withQuery), so the buttons need no body —
  // and the response is the SAME board payload the GET serves, filter
  // intact, for the button's outer swap of `#board`.
  group.post('/tasks/:id:/move/:dir:', {
    bind: [param('id'), param('dir'), query()],
    openapi: {
      description: 'Advance a card one lane (`fwd`) or pull it back.',
    },
    template: BoardView,
    response: BoardShape,
  }, (id, dir, asked) => {
    if (dir !== 'fwd' && dir !== 'back') {
      throw new RapidError('RAPID_VALIDATION_FAILED', {
        details: { fields: { dir: "must be 'fwd' or 'back'" } },
      });
    }
    if (store.move(id, dir) === undefined) {
      throw new RapidError('RAPID_NOT_FOUND', { details: { id } });
    }
    return { content: snapshot(asked) };
  });
}

/**
 * One turn of the teammate bot, which main.ts takes on a timer. Its store
 * mutations broadcast through the same activity seam as everyone else's.
 */
export function botTurn(store: TaskStore): void {
  const candidate = store.candidate();
  if (candidate !== undefined && Math.random() < 0.7) {
    store.move(candidate.id, 'fwd');
    return;
  }
  const title = BOT_CARDS[Math.floor(Math.random() * BOT_CARDS.length)]!;
  store.add(title, 'Bot', 'ops');
}
