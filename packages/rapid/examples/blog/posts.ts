/**
 * The posts routes — every HTTP verb, a nested comments resource, route
 * versioning and one socket command, in function style: `bind` says where each
 * argument comes from, and the handler gets the values. The data access is in
 * `store.ts`.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import { type Application, validated } from '@tundralibs/rapid';
import { paging, param, payload, query } from '@tundralibs/rapid/binders';
import type {
  RapidContextPaging,
  RapidContextQuery,
} from '@tundralibs/rapid/types';
import {
  CommentShape,
  CreateCommentBody,
  CreateCommentViaSocketBody,
  CreatePostBody,
  PostList,
  PostShape,
  PostWithLinks,
  UpdatePostBody,
} from './schemas.ts';
import type { BlogStore } from './store.ts';
import {
  CommentsView,
  PostDetailView,
  PostListView,
  PublicChrome,
} from './views.ts';

/** Register the posts routes on `app`. */
export function posts(app: Application, store: BlogStore): void {
  // What every route below shares: the prefix, the default version, and the
  // page layout of those with a template. A route's own option wins.
  const group = app.group('/posts', { version: 'v1', layout: PublicChrome });

  // Truthiness on purpose — an empty `?level=` means "no filter".
  const list = async (
    { filters }: RapidContextQuery,
    window: RapidContextPaging,
  ) => {
    const level = (filters['level'] as { $eq?: string } | undefined)?.$eq;
    const { rows, total } = await store.list(window, level);
    return {
      content: { rows, total, paging: window, ...(level ? { level } : {}) },
    };
  };

  // TWO routes, ONE handler, ONE data shape: `/posts` stays API-first (JSON
  // unless swapped — `prefer` defaults to 'json'), while `/posts/ui` is the
  // browsable PAGE (`prefer: 'html'`, wrapped in the group's layout).
  group.get('/', {
    bind: [query(), paging()],
    openapi: { description: 'List posts, filterable/sortable/paginated.' },
    // The LIST envelope, not one post — DEVELOPMENT enforces this shape.
    response: PostList,
    template: PostListView,
  }, list);
  group.get('/ui', {
    bind: [query(), paging()],
    openapi: {
      description: 'The blog page — same handler, HTML representation.',
    },
    // `title`/`meta` are the CORE's per-page edits — the <title> for the
    // tab, description/og for a shared link. Static here; a per-content
    // page would compute them from the reply (`title: (data) => …`) —
    // the dashboard example does.
    template: {
      render: PostListView,
      prefer: 'html',
      title: 'The Library — a rAPId demo',
      meta: {
        description: 'Money, explained slowly — a rAPId demo library.',
        'og:title': 'The Library',
      },
    },
  }, list);

  // No `version` — it is the group's 'v1', which is ALSO
  // `server.versioning.default`, so a plain request (no header) lands here.
  group.get('/:id:', {
    bind: [param('id')],
    openapi: { description: 'Fetch one post by id.' },
    template: PostDetailView,
    response: PostShape,
  }, async (id) => ({ content: await store.get(id) }));

  // Real version evolution: v2 adds hypermedia `_links`. Same path, same
  // param; the router resolves by version + path together.
  group.get('/:id:', {
    bind: [param('id')],
    version: 'v2',
    openapi: { description: 'Fetch one post by id (v2: adds _links).' },
    response: PostWithLinks,
  }, async (id) => ({
    content: {
      ...(await store.get(id)),
      _links: { comments: `/posts/${id}/comments` },
    },
  }));

  group.post('/', {
    bind: [payload(validated(CreatePostBody))],
    openapi: { description: 'Create a post.' },
    response: PostShape,
  }, async (body) => {
    const post = await store.create(body);
    app.log.info('post created', { id: post.id });
    return { status: 201, content: post };
  });

  group.patch('/:id:', {
    bind: [param('id'), payload(validated(UpdatePostBody))],
    openapi: { description: 'Partially update a post.' },
    response: PostShape,
  }, async (id, body) => ({ content: await store.update(id, body) }));

  group.delete('/:id:', {
    bind: [param('id')],
    openapi: { description: 'Delete a post.' },
    response: 'none',
  }, async (id) => {
    await store.remove(id);
    app.log.info('post deleted', { id });
    return { status: 204, content: '' };
  });

  // The param is named `:id:` — the SAME as above at the identical position;
  // the router requires one param name per position.
  group.get('/:id:/comments', {
    bind: [param('id')],
    openapi: { description: "List a post's comments." },
    template: CommentsView,
    response: Guardian.array(CommentShape),
  }, async (id) => {
    // A pure collection: the rows ARE the body, and the count rides the
    // `paging` key — which becomes response headers for a JSON caller and
    // `view.paging` for the template. Contrast `list` above, which keeps an
    // object because it also carries filter state.
    const { rows, total } = await store.comments(id);
    return { content: rows, paging: { total } };
  });

  group.post('/:id:/comments', {
    bind: [param('id'), payload(validated(CreateCommentBody))],
    openapi: { description: 'Add a comment to a post.' },
    response: CommentShape,
  }, async (id, body) => ({
    status: 201,
    content: await store.comment(id, body),
  }));
}

/**
 * The `comments.create` command: the route's write over the websocket, and a
 * missing post is the same 404. Apart from `posts()`, because an app with a
 * command must listen, and the tests drive the routes without a port.
 */
export function comments(app: Application, store: BlogStore): void {
  app.socket(
    'comments.create',
    { bind: [payload(validated(CreateCommentViaSocketBody))] },
    async ({ postId, author, body }) => ({
      status: 201,
      content: await store.comment(postId, { author, body }),
    }),
  );
}
