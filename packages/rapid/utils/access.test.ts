/**
 * @fileoverview The access cycle: `app.auth()` identifies once and
 * `access` strings are judged on every path — the route, a socket
 * frame, a composed part — by the one binding; the boot refuses a declaration nobody can
 * judge; the failure modes of `authenticate` land where designed.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { docs, openapi } from '../endpoints/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import type { RapidAuthBinding, RapidContext } from '../types/mod.ts';
import { html, template } from '../ui/mod.ts';
import { buildOpenApi } from './buildOpenApi.ts';

const QUIET = { logger: { handlers: [] as never[] } };

/**
 * A binding with a trivial grammar: the `x-user` header names the caller
 * (`admin` holds everything, `member` holds `Posts:READ`), a socket
 * frame comes from `system`; `access` clauses are `|`-joined names of what the caller holds.
 */
const HOLDS: Record<string, readonly string[]> = {
  admin: ['Posts:READ', 'Posts:EDIT', 'signed-in'],
  member: ['Posts:READ', 'signed-in'],
};
const denials: string[] = [];
const binding: RapidAuthBinding = {
  authenticate: (ctx) => {
    if (ctx.type === 'SOCKET') return { subject: 'system' };
    const user = ctx.headers.get('x-user');
    if (user === 'broken') throw new Error('session store down');
    if (user === 'bad-token') {
      throw new RapidError('RAPID_UNAUTHENTICATED', {
        message: 'invalid credential',
      });
    }
    return user === null ? undefined : { subject: user };
  },
  authorize: (ctx, access) => {
    const subject = (ctx.auth as { subject?: string } | undefined)?.subject;
    const held = subject === 'system' ? ['system'] : HOLDS[subject ?? ''] ?? [];
    return access.split('|').some((clause) => held.includes(clause));
  },
  onDenied: (ctx, access) => {
    denials.push(`${ctx.action} ${access}`);
  },
};

const get = (
  app: Application,
  path: string,
  headers: Record<string, string> = {},
) => app.fetch(new Request(`http://app${path}`, { headers }));

const codeOf = async (res: Response): Promise<string | undefined> =>
  ((await res.json()) as { code?: string }).code;

describe('rapid.access: the binding identifies, access strings gate', () => {
  it('authenticate() answers ctx.auth; absent access is public; declared access is 401 / 403 / 200 by caller', async () => {
    const app = await Application.initialize({ name: 'acc1', ...QUIET });
    app.auth(binding);
    app.get('/whoami', (ctx) => ({ content: { auth: ctx.auth ?? null } }));
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'read' }));
    app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'edit' }));
    denials.length = 0;

    asserts.assertEquals(await (await get(app, '/whoami')).json(), {
      auth: null,
    });
    asserts.assertEquals(
      await (await get(app, '/whoami', { 'x-user': 'member' })).json(),
      { auth: { subject: 'member' } },
    );
    const anonymous = await get(app, '/read');
    asserts.assertEquals(anonymous.status, 401);
    asserts.assertEquals(await codeOf(anonymous), 'RAPID_UNAUTHENTICATED');
    const forbidden = await get(app, '/edit', { 'x-user': 'member' });
    asserts.assertEquals(forbidden.status, 403);
    asserts.assertEquals(await codeOf(forbidden), 'RAPID_ACCESS_DENIED');
    asserts.assertEquals(
      await (await get(app, '/edit', { 'x-user': 'admin' })).text(),
      'edit',
    );
    asserts.assertEquals(denials, [
      'GET /read Posts:READ',
      'GET /edit Posts:EDIT',
    ]);
  });

  it('a refusal keeps the route pattern in debug: PRODUCTION sends only the access string', async () => {
    const body = async (res: Response) => {
      const { requestId: _, ...rest } = await res.json();
      return rest;
    };
    const debugs: unknown[] = [];
    const app = await Application.initialize({ name: 'acc1b', ...QUIET });
    app.auth(binding);
    app.onError((error) => {
      debugs.push(error.context.debug);
    });
    app.get('/orgs/:org:/posts', { access: 'Posts:EDIT' }, () => ({
      content: 'edit',
    }));
    asserts.assertEquals(await body(await get(app, '/orgs/acme/posts')), {
      code: 'RAPID_UNAUTHENTICATED',
      message: 'Authentication required',
      details: { access: 'Posts:EDIT' },
    });
    asserts.assertEquals(
      await body(await get(app, '/orgs/acme/posts', { 'x-user': 'member' })),
      {
        code: 'RAPID_ACCESS_DENIED',
        message: 'Access denied',
        details: { access: 'Posts:EDIT' },
      },
    );
    asserts.assertEquals(debugs, [
      { action: 'GET /orgs/:org:/posts' },
      { action: 'GET /orgs/:org:/posts' },
    ]);
  });

  it('a route may name several clauses — any one the caller holds passes', async () => {
    const app = await Application.initialize({ name: 'acc2', ...QUIET });
    app.auth(binding);
    app.get(
      '/either',
      { access: 'Posts:EDIT|Posts:READ' },
      () => ({ content: 'ok' }),
    );
    asserts.assertEquals(
      (await get(app, '/either', { 'x-user': 'member' })).status,
      200,
    );
    asserts.assertEquals((await get(app, '/either')).status, 401);
  });

  it('onDenied is awaited, so a header it sets after a look-up reaches the refusal', async () => {
    const app = await Application.initialize({ name: 'acc3', ...QUIET });
    app.auth({
      ...binding,
      onDenied: async (ctx, access) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (ctx.type === 'HTTP') ctx.setHeader('x-needs', access);
      },
    });
    app.get('/edit', { access: 'Posts:EDIT' }, () => ({ content: 'edit' }));
    const res = await get(app, '/edit', { 'x-user': 'member' });
    asserts.assertEquals([res.status, res.headers.get('x-needs')], [
      403,
      'Posts:EDIT',
    ]);
  });

  it('the pre-auth phase runs before authenticate, use() after it, the guard after that', async () => {
    const order: string[] = [];
    const app = await Application.initialize({ name: 'acc3', ...QUIET });
    app.use(async (ctx, next) => {
      order.push(`use:${ctx.auth === undefined ? 'anon' : 'known'}`);
      await next();
    });
    app.preAuth(async (ctx, next) => {
      order.push(`pre:${ctx.auth === undefined ? 'anon' : 'known'}`);
      await next();
    });
    app.auth({
      ...binding,
      authorize: (ctx, access) => {
        order.push('guard');
        return binding.authorize(ctx, access);
      },
    });
    app.get('/read', { access: 'Posts:READ' }, () => {
      order.push('handler');
      return { content: 'ok' };
    });
    await get(app, '/read', { 'x-user': 'member' });
    asserts.assertEquals(order, ['pre:anon', 'use:known', 'guard', 'handler']);
  });

  it('finish() runs after a chain that completed, not after one that threw', async () => {
    const finished: string[] = [];
    const app = await Application.initialize({ name: 'acc4', ...QUIET });
    app.auth({
      ...binding,
      finish: (ctx) => {
        finished.push(ctx.action);
      },
    });
    app.get('/ok', () => ({ content: 'ok' }));
    app.get('/boom', () => {
      throw new RapidError('RAPID_CONFLICT');
    });
    await get(app, '/ok');
    await get(app, '/boom');
    asserts.assertEquals(finished, ['GET /ok']);
  });
});

describe('rapid.access: onDenied answers a redirect', () => {
  const Page = template<Record<string, unknown>>(
    (data) => html`<p>${JSON.stringify(data.parts ?? {})}</p>`,
    'Page',
  );
  const boot = async (onDenied: RapidAuthBinding['onDenied']) => {
    const app = await Application.initialize({
      name: 'acc-redirect',
      server: { port: 0 },
      ui: { prefer: 'html' },
      ...QUIET,
    });
    app.auth({ ...binding, onDenied });
    app.get('/edit', { access: 'Posts:EDIT', template: Page }, () => ({
      content: {},
    }));
    return app;
  };

  it('a page goes there, for a 401 and a 403, and whether the hook is async or not', async () => {
    const answers: RapidAuthBinding['onDenied'][] = [
      (ctx) => ({ redirect: ctx.auth === undefined ? '/login' : '/upgrade' }),
      async (ctx) => {
        await Promise.resolve();
        return { redirect: ctx.auth === undefined ? '/login' : '/upgrade' };
      },
    ];
    for (const onDenied of answers) {
      const app = await boot(onDenied);
      for (
        const [headers, target] of [
          [{}, '/login'],
          [{ 'x-user': 'member' }, '/upgrade'],
        ] as const
      ) {
        const res = await get(app, '/edit', headers);
        asserts.assertEquals([res.status, res.headers.get('location')], [
          302,
          target,
        ]);
      }
      asserts.assertEquals(
        (await get(app, '/edit', { 'x-user': 'admin' })).status,
        200,
      );
    }
  });

  it('any other answer is ignored: the refusal is the error page', async () => {
    const answers: unknown[] = [
      undefined,
      null,
      7,
      '/login',
      ['/login'],
      { redirect: 7 },
      { redirect: { url: '/login' } },
    ];
    for (const answer of answers) {
      const app = await boot(() => answer as undefined);
      const res = await get(app, '/edit');
      asserts.assertEquals(
        [res.status, res.headers.get('location')],
        [401, null],
        JSON.stringify(answer),
      );
      asserts.assertStringIncludes(await res.text(), 'Authentication required');
    }
  });

  it('a socket frame gets the refusal, not the redirect', async () => {
    const app = await boot(() => ({ redirect: '/login' }));
    app.socket('edit', { access: 'Posts:EDIT' }, () => ({ content: 'ran' }));
    await withSocket(app, async (call) => {
      asserts.assertEquals(await call('edit'), {
        ok: false,
        code: 'RAPID_ACCESS_DENIED',
      });
    });
  });

  it('a composed part is refused in its slot and the page stays', async () => {
    const app = await boot(() => ({ redirect: '/login' }));
    app.get('/page', { template: Page, compose: { edit: '/edit' } }, () => ({
      content: {},
    }));
    const res = await get(app, '/page');
    asserts.assertEquals([res.status, res.headers.get('location')], [
      200,
      null,
    ]);
    const body = await res.text();
    asserts.assertStringIncludes(body, 'status&quot;:401');
    asserts.assertEquals(body.includes('/login'), false);
  });

  it('a filtered API document only asks, so it neither runs the hook nor redirects', async () => {
    let denied = 0;
    const app = await boot(() => {
      denied++;
      return { redirect: '/login' };
    });
    app.get('/openapi.json', openapi({ expose: 'ALL', filter: 'access' }));
    docs(app, { expose: 'ALL', filter: 'access' });
    const doc = await get(app, '/openapi.json');
    asserts.assertEquals(
      Object.keys((await doc.json()).paths).includes('/edit'),
      false,
    );
    const page = await get(app, '/docs');
    asserts.assertEquals([doc.status, page.status, denied], [200, 200, 0]);
    await page.body?.cancel();
  });
});

describe('rapid.access: authenticate() failure modes', () => {
  it('a thrown 4xx RapidError is a refusal — answered as thrown, on a public route too', async () => {
    const app = await Application.initialize({ name: 'acc5', ...QUIET });
    app.auth(binding);
    app.get('/public', () => ({ content: 'ok' }));
    const res = await get(app, '/public', { 'x-user': 'bad-token' });
    asserts.assertEquals(res.status, 401);
    asserts.assertEquals(await codeOf(res), 'RAPID_UNAUTHENTICATED');
  });

  it('any other throw: a guarded route is 503, an unguarded one serves anonymous and sees authFailed', async () => {
    const app = await Application.initialize({ name: 'acc6', ...QUIET });
    app.auth(binding);
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'read' }));
    app.get('/public', (ctx) => ({
      content: {
        auth: ctx.auth ?? null,
        failed: ctx.authFailed instanceof Error ? ctx.authFailed.message : null,
      },
    }));
    const guarded = await get(app, '/read', { 'x-user': 'broken' });
    asserts.assertEquals(guarded.status, 503);
    asserts.assertEquals(await codeOf(guarded), 'RAPID_AUTH_UNAVAILABLE');
    asserts.assertEquals(
      await (await get(app, '/public', { 'x-user': 'broken' })).json(),
      { auth: null, failed: 'session store down' },
    );
  });

  it('a throw of undefined or null is an outage too', async () => {
    for (const thrown of [undefined, null]) {
      const app = await Application.initialize({ name: 'acc7', ...QUIET });
      app.auth({
        authenticate: () => Promise.reject(thrown),
        authorize: () => true,
      });
      app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'read' }));
      app.get('/public', (ctx) => ({
        content: { error: ctx.authFailed instanceof Error },
      }));
      const guarded = await get(app, '/read');
      asserts.assertEquals(guarded.status, 503, String(thrown));
      asserts.assertEquals(await codeOf(guarded), 'RAPID_AUTH_UNAVAILABLE');
      asserts.assertEquals(await (await get(app, '/public')).json(), {
        error: true,
      });
    }
  });
});

describe('rapid.access: the one boot failure — access declared, nothing bound', () => {
  it('fetch() and start() refuse with RAPID_AUTH_UNBOUND naming the action', async () => {
    const app = await Application.initialize({
      name: 'acc8',
      server: { enabled: false },
      ...QUIET,
    });
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'read' }));
    const unbound = (fn: () => unknown) => {
      const error = asserts.assertThrows(fn, RapidError);
      asserts.assertEquals(error.code, 'RAPID_AUTH_UNBOUND');
      asserts.assertStringIncludes(error.message, 'GET /read');
    };
    unbound(() => app.fetch(new Request('http://app/read')));
    await asserts.assertRejects(() => app.start(), RapidError, 'GET /read');
    const sockets = await Application.initialize({ name: 'acc8s', ...QUIET });
    sockets.socket('chat', { access: 'system' }, () => ({ content: 'ran' }));
    await asserts.assertRejects(
      () => sockets.start(),
      RapidError,
      "chat declares access 'system'",
    );
  });

  it('an app with no declarations boots without a binding — and stays public', async () => {
    const app = await Application.initialize({ name: 'acc9', ...QUIET });
    app.get('/open', () => ({ content: 'open' }));
    asserts.assertEquals((await get(app, '/open')).status, 200);
  });

  it('a command declaring access runs under the identity authenticate() gives a SOCKET', async () => {
    const app = await Application.initialize({
      name: 'acc10',
      server: { port: 0 },
      ...QUIET,
    });
    app.auth(binding);
    let ran = 0;
    const handler = () => {
      ran++;
      return { content: 'ran' };
    };
    app.socket('nightly', { access: 'system' }, handler);
    app.socket('forbidden', { access: 'Posts:EDIT' }, handler);
    await withSocket(app, async (call) => {
      asserts.assertEquals((await call('nightly')).ok, true);
      asserts.assertEquals(await call('forbidden'), {
        ok: false,
        code: 'RAPID_ACCESS_DENIED',
      });
    });
    asserts.assertEquals(ran, 1);
  });
});

describe('rapid.access: a composed part is judged for the CALLER', () => {
  type Part = { ok: boolean; status: number };
  const Any = template<Record<string, unknown>>(
    (data) => html`${JSON.stringify(data)}`,
    'Any',
  );
  const boot = async () => {
    const app = await Application.initialize({ name: 'acc-part', ...QUIET });
    app.auth(binding);
    app.get('/posts', { access: 'Posts:READ' }, () => ({ content: ['a'] }));
    app.get('/posts/edit', { access: 'Posts:EDIT' }, () => ({ content: {} }));
    app.get('/helper', () => ({ content: {} }));
    app.get(
      '/page',
      { template: Any, compose: { edit: '/posts/edit', open: '/helper' } },
      () => ({ content: {} }),
    );
    return app;
  };

  it("a public page showing a guarded route gets the caller's verdict in its slot", async () => {
    const app = await boot();
    const seen: Record<string, [number, number]> = {};
    for (const user of ['nobody', 'member', 'admin']) {
      const res = await get(
        app,
        '/page',
        user === 'nobody' ? {} : { 'x-user': user },
      );
      const { parts } = await res.json() as { parts: Record<string, Part> };
      seen[user] = [parts['edit']!.status, parts['open']!.status];
    }
    asserts.assertEquals(seen, {
      nobody: [401, 200],
      member: [403, 200],
      admin: [200, 200],
    });
    await app.stop();
  });

  it('accessReport() lists routes and socket commands once each, with the declared string', async () => {
    const app = await boot();
    app.socket('purge', { access: 'system' }, () => ({ content: 'ran' }));
    asserts.assertEquals(
      app.accessReport().map((r) => `${r.kind} ${r.action} ${r.access ?? '-'}`),
      [
        'HTTP GET /posts Posts:READ',
        'HTTP GET /posts/edit Posts:EDIT',
        'HTTP GET /helper -',
        'HTTP GET /page -',
        'SOCKET purge system',
      ],
    );
    await app.stop();
  });
});

describe('rapid.access: the declared string reaches the OpenAPI document', () => {
  it('emits x-access on the operation, as written, and nothing on an undeclared one', async () => {
    const app = await Application.initialize({ name: 'acc-oas', ...QUIET });
    app.auth(binding);
    app.get('/read', { access: 'Posts:READ' }, () => ({ content: 'r' }));
    app.get('/open', () => ({ content: 'o' }));
    const doc = buildOpenApi(app.routes, {}) as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    asserts.assertEquals(doc.paths['/read']!['get']!['x-access'], 'Posts:READ');
    asserts.assertEquals('x-access' in doc.paths['/open']!['get']!, false);
  });
});

describe('rapid.access: ctx.memo', () => {
  it('loads once per key for the invocation, concurrent callers included; a rejection is forgotten', async () => {
    const app = await Application.initialize({ name: 'memo', ...QUIET });
    let loads = 0;
    let fails = 0;
    app.get('/m', async (ctx: RapidContext) => {
      const [a, b] = await Promise.all([
        ctx.memo('k', () => ++loads),
        ctx.memo('k', () => ++loads),
      ]);
      const c = await ctx.memo('k', () => ++loads);
      await ctx.memo('bad', () => {
        fails++;
        throw new Error('no');
      }).catch(() => {});
      await ctx.memo('bad', () => {
        fails++;
        throw new Error('no');
      }).catch(() => {});
      return { content: { a, b, c, loads, fails } };
    });
    asserts.assertEquals(await (await get(app, '/m')).json(), {
      a: 1,
      b: 1,
      c: 1,
      loads: 1,
      fails: 2,
    });
  });
});

describe("rapid.access: the guard runs before a route's own middleware", () => {
  it('a refused caller never reaches it, on the route or on a part made of it', async () => {
    const app = await Application.initialize({ name: 'acc-order', ...QUIET });
    app.auth(binding);
    const ran: string[] = [];
    app.get('/posts', { access: 'Posts:READ' }, async (ctx, next) => {
      ran.push(ctx.url);
      await next();
    }, () => ({ content: ['a'] }));
    app.get('/page', { compose: { posts: '/posts' } }, () => ({ content: {} }));
    const slot = async (headers: Record<string, string> = {}) => {
      const { parts } = await (await get(app, '/page', headers)).json() as {
        parts: Record<string, { status: number }>;
      };
      return parts['posts']!.status;
    };
    asserts.assertEquals((await get(app, '/posts')).status, 401);
    asserts.assertEquals(ran, [], 'route');
    asserts.assertEquals(await slot(), 401);
    asserts.assertEquals(ran, [], 'part');
    // An allowed caller does reach it, both ways.
    await get(app, '/posts', { 'x-user': 'member' });
    asserts.assertEquals(await slot({ 'x-user': 'member' }), 200);
    asserts.assertEquals(ran, ['http://app/posts', 'http://app/page']);
  });
});
