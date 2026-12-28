/**
 * The posts routes without a server or a database: `client()` drives them
 * through `app.fetch`, and the store runs on a fake `Norm`.
 *
 * @module
 */
import { client, describe, it } from '@tundralibs/rapid/testing';
import * as asserts from '@std/asserts';
import type { Norm } from '@tundralibs/norm';
import { Application } from '@tundralibs/rapid';
import { posts } from './posts.ts';
import { blogStore } from './store.ts';
import type { Post } from './types.ts';

/** A Map-backed stand-in for `norm.use(BlogSchema)` — just the repo calls
 * the store makes for posts. No SQL, no engine. */
function fakeNorm(): Norm {
  const posts = new Map<string, Record<string, unknown>>();
  let seq = 0;
  const postsRepo = {
    insert: (row: Record<string, unknown>) => {
      const stored = {
        id: `p${++seq}`,
        published: false,
        createdAt: new Date('2026-01-01'),
        ...row,
      };
      posts.set(stored.id as string, stored);
      return { data: [stored] };
    },
    find: (
      filter?: { '@id'?: string },
      opts?: { limit?: number; offset?: number },
    ) => {
      const rows = filter?.['@id']
        ? [posts.get(filter['@id'])].filter(Boolean)
        : [...posts.values()];
      // Honor LIMIT/OFFSET so the paging test can actually fail on an
      // off-by-one in list()'s offset math.
      const start = opts?.offset ?? 0;
      const end = opts?.limit === undefined ? undefined : start + opts.limit;
      return { data: rows.slice(start, end) };
    },
    count: () => ({ count: posts.size }),
    update: (set: Record<string, unknown>, filter: { '@id': string }) => {
      const row = posts.get(filter['@id']);
      if (row) Object.assign(row, set);
      return { count: row ? 1 : 0 };
    },
    delete: (filter: { '@id': string }) => ({
      count: posts.delete(filter['@id']) ? 1 : 0,
    }),
  };
  return { use: () => ({ repo: () => postsRepo }) } as unknown as Norm;
}

const boot = async () => {
  const app = await Application.initialize({
    name: 'blog-test',
    logger: { handlers: [] },
    server: { versioning: { default: 'v1' } },
  });
  posts(app, blogStore(fakeNorm()));
  return client(app);
};
type List = { rows: Post[]; total: number; level?: string };

describe('blog posts (routes over a fake Norm)', () => {
  it('create → find round-trips, tags parsed, 201 status', async () => {
    const http = await boot();
    const created = await http.post<Post>('/posts', {
      body: { title: 'Hello', body: 'B', tags: ['a', 'b'] },
    });
    asserts.assertEquals(created.status, 201);
    asserts.assertEquals(created.body.tags, ['a', 'b']); // stored JSON → array
    asserts.assertEquals(created.body.createdAt, '2026-01-01T00:00:00.000Z');
    const found = await http.get<Post>(`/posts/${created.body.id}`);
    asserts.assertEquals(found.body.title, 'Hello');
  });

  it('a missing id is a 404 on every route that takes one', async () => {
    const http = await boot();
    const seen = await Promise.all([
      http.get('/posts/nope'),
      http.patch('/posts/nope', { body: { title: 'x' } }),
      http.delete('/posts/nope'),
      http.get('/posts/nope/comments'),
    ]);
    asserts.assertEquals(seen.map((r) => r.status), [404, 404, 404, 404]);
  });

  it('the list pages and reports the total', async () => {
    const http = await boot();
    for (const title of ['one', 'two']) {
      await http.post('/posts', { body: { title, body: 'b' } });
    }
    // One row per page but total 2. A wrong offset (e.g. page*size) returns
    // the wrong row or an empty page, so this pins the paging math.
    const pages = await Promise.all(
      ['1', '2'].map((page) =>
        http.get<List>('/posts', { query: { page, limit: '1' } })
      ),
    );
    asserts.assertEquals(
      pages.map(({ body }) => [body.total, body.rows.map((p) => p.title)]),
      [[2, ['one']], [2, ['two']]],
    );
  });

  it("?level= matches the views' badge fallback (missing level tag = beginner)", async () => {
    const http = await boot();
    await http.post('/posts', {
      body: {
        title: 'deep',
        body: 'b',
        tags: ['psychology', 'advanced', '20 min'],
      },
    });
    // No tags at all — the page renders its level badge as 'beginner',
    // so the beginner chip must surface it too.
    await http.post('/posts', { body: { title: 'untagged', body: 'b' } });
    const { body } = await http.get<List>('/posts', {
      query: { level: 'beginner' },
    });
    asserts.assertEquals(body.rows.map((r) => r.title), ['untagged']);
    asserts.assertEquals([body.total, body.level], [1, 'beginner']);
    // An EMPTY ?level= means no filter — not "match nothing".
    const all = await http.get<List>('/posts', { query: { level: '' } });
    asserts.assertEquals(all.body.rows.length, 2);
  });
});
