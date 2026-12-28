/**
 * Everything the blog reads and writes, over one norm schema. It knows nothing
 * of HTTP but the framework's 404, so `main.ts`'s demo timer uses it as freely
 * as the routes do.
 *
 * @module
 */

import type { Norm } from '@tundralibs/norm';
import { RapidError } from '@tundralibs/rapid/errors';
import type { RapidContextPaging } from '@tundralibs/rapid/types';
import { BlogSchema } from './models/mod.ts';
import type { Comment, Post } from './types.ts';

/** A stored posts row as norm hands it back (tags is JSON text). */
type PostRow = {
  id: string;
  title: string;
  body: string;
  tags: string;
  published: boolean;
  createdAt: Date | string;
};

/** What the demo's fake commenters say. */
const FAKE_AUTHORS = ['Ada', 'Grace', 'Edsger', 'Barbara', 'Donald', 'Radia'];
const FAKE_QUIPS = [
  'Shipping this to prod right now.',
  'Same route gave me JSON a second ago. Witchcraft.',
  'The escaping caught my <script> — rude, but fair.',
  'htmx drives this too? Take my money.',
  'A timer wrote this comment. Beep boop.',
  'Fragments over the wire, like it is 2004 again — but typed.',
];
const pick = <T>(from: readonly T[]): T =>
  from[Math.floor(Math.random() * from.length)]!;

/** Never let one bad row 500 the whole list — fall back to no tags. */
const parseTags = (raw: string): string[] => {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed as string[] : [];
  } catch {
    return [];
  }
};

/** Map a stored row to the API shape (tags parsed, date normalized). */
const present = (row: PostRow): Post => ({
  id: row.id,
  title: row.title,
  body: row.body,
  tags: parseTags(row.tags),
  published: Boolean(row.published),
  createdAt: new Date(row.createdAt).toISOString(),
});

export type BlogStore = ReturnType<typeof blogStore>;

export function blogStore(norm: Norm) {
  const db = norm.use(BlogSchema);
  const posts = db.repo('Posts');
  const comments = db.repo('Comments');

  /** @throws {RapidError} RAPID_NOT_FOUND */
  const get = async (id: string): Promise<Post> => {
    const row = (await posts.find({ '@id': id })).data[0] as
      | PostRow
      | undefined;
    if (row !== undefined) return present(row);
    throw new RapidError('RAPID_NOT_FOUND', { details: { id } });
  };

  const comment = async (
    postId: string,
    { author, body }: { author: string; body: string },
  ) => {
    await get(postId);
    return (await comments.insert({ postId, author, body })).data[0]!;
  };

  return {
    get,
    comment,

    /**
     * One page, newest first: LIMIT/OFFSET in SQLite plus a COUNT. `level`
     * is applied after the fetch, on the page window — demo-sized, with what
     * that implies: a filtered page can come back EMPTY while later windows
     * still hold matches, and `total` counts the window, not the table. A
     * real app pushes the predicate into norm's filters.
     */
    async list({ page, size }: RapidContextPaging, level?: string) {
      const found = await posts.find(undefined, {
        orderBy: { '@createdAt': 'DESC' },
        limit: size,
        offset: (page - 1) * size,
      });
      const rows = (found.data as PostRow[]).map(present);
      if (!level) return { rows, total: (await posts.count()).count as number };
      // The SAME fallback the views' level badge renders — a post with a
      // missing level tag wears "beginner" and must match that chip too.
      const matching = rows.filter((p) => (p.tags[1] ?? 'beginner') === level);
      return { rows: matching, total: matching.length };
    },

    async create(
      { title, body, tags = [] }: {
        title: string;
        body: string;
        tags?: string[];
      },
    ): Promise<Post> {
      const { data } = await posts.insert({
        title,
        body,
        tags: JSON.stringify(tags),
      });
      return present(data[0] as PostRow);
    },

    async update(
      id: string,
      { tags, ...changes }: {
        title?: string;
        body?: string;
        published?: boolean;
        tags?: string[];
      },
    ): Promise<Post> {
      await get(id); // 404 before we touch anything
      await posts.update({
        ...changes,
        ...(tags === undefined ? {} : { tags: JSON.stringify(tags) }),
      }, { '@id': id });
      return await get(id);
    },

    async remove(id: string): Promise<void> {
      await get(id);
      await posts.delete({ '@id': id });
    },

    /**
     * Newest first with an explicit window: a find() without a limit pages at
     * norm's default (10), which would freeze a live comments stream at the
     * ten OLDEST rows. `total` rides along so the count survives the window.
     */
    async comments(postId: string) {
      await get(postId);
      const { data } = await comments.find({ '@postId': postId }, {
        orderBy: { '@createdAt': 'DESC' },
        limit: 20,
      });
      const { count } = await comments.count({ '@postId': postId });
      return { rows: data, total: count as number };
    },

    /** Drop a canned comment on a random recent post, for the live page. */
    async fakeComment(): Promise<
      { postId: string; postTitle: string } & Pick<Comment, 'author' | 'body'>
    > {
      const { data } = await posts.find(undefined, {
        orderBy: { '@createdAt': 'DESC' },
        limit: 50,
      });
      const post = pick(data as PostRow[]);
      const said = { author: pick(FAKE_AUTHORS), body: pick(FAKE_QUIPS) };
      await comment(post.id, said);
      return { postId: post.id, postTitle: post.title, ...said };
    },
  };
}
