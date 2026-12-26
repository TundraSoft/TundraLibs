/**
 * @fileoverview The route cache: a GET's data reply stored under
 * route · surface · params (+ key binders) in the bound store, looked up
 * AFTER access, shared between a composed part and a direct visit; the
 * key must cover what the handler reads; the boot refuses a cache with no
 * store.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import type { HTTPContext } from '../context/HTTPContext.ts';
import {
  auth,
  cookie,
  header,
  paging,
  param,
  query,
  state,
} from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { getSession, session } from '../middlewares/session.ts';
import type {
  RapidAuthBinding,
  RapidCacheStore,
  RapidComposeSlot,
} from '../types/mod.ts';
import { html, template } from '../ui/html.ts';
import { formatAccessReport } from '../cli/commands/access.ts';
import { buildOpenApi } from './buildOpenApi.ts';
import { memoryStore } from './memoryStore.ts';

const QUIET = {
  logger: { handlers: [] as never[] },
  server: { requireResponse: false },
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const binding: RapidAuthBinding = {
  authenticate: (ctx) =>
    ctx.type === 'HTTP' && ctx.headers.get('x-user') !== null
      ? { subject: ctx.headers.get('x-user') }
      : undefined,
  authorize: (ctx) =>
    (ctx.auth as { subject?: string } | undefined)?.subject === 'admin',
};

async function boot(
  mode: 'DEVELOPMENT' | 'PRODUCTION' = 'PRODUCTION',
  store: RapidCacheStore | null = memoryStore(), // null: bind nothing
) {
  const app = await Application.initialize({ name: 'cache', mode, ...QUIET });
  app.auth(binding);
  if (store !== null) app.cache(store);
  return app;
}

const get = (app: Application, path: string, user?: string) =>
  app.fetch(
    new Request(`http://app${path}`, {
      headers: user === undefined ? {} : { 'x-user': user },
    }),
  );

describe('rapid.cache: memoryStore()', () => {
  it('reads what it wrote until the seconds pass, evicts the oldest past max, invalidates one key or a prefix', async () => {
    const store = memoryStore({ max: 2 });
    await store.write('rapid:a:1', 1, 0.05);
    asserts.assertEquals(await store.read('rapid:a:1'), 1);
    await sleep(70);
    asserts.assertEquals(await store.read('rapid:a:1'), undefined);
    await store.write('rapid:a:1', 1, 60);
    await store.write('rapid:a:2', 2, 60);
    await store.write('rapid:b:1', 3, 60); // past max: the oldest goes
    asserts.assertEquals(await store.read('rapid:a:1'), undefined);
    asserts.assertEquals(await store.read('rapid:a:2'), 2);
    await store.invalidate('rapid:a:2');
    asserts.assertEquals(await store.read('rapid:a:2'), undefined);
    await store.write('rapid:b:2', 4, 60);
    await store.invalidate({ prefix: 'rapid:b:' });
    asserts.assertEquals(await store.read('rapid:b:1'), undefined);
    asserts.assertEquals(await store.read('rapid:b:2'), undefined);
  });
});

describe('rapid.cache: a cached route', () => {
  it('serves the stored reply for the same route · surface · params, runs the handler again for other params or after invalidateCache()', async () => {
    const app = await boot();
    let runs = 0;
    app.get('/items/:id:', { cache: { seconds: 60 } }, (ctx) => {
      runs++;
      return { content: { id: ctx.params.id, runs } };
    });
    asserts.assertEquals(await (await get(app, '/items/1')).json(), {
      id: '1',
      runs: 1,
    });
    asserts.assertEquals(await (await get(app, '/items/1')).json(), {
      id: '1',
      runs: 1,
    });
    asserts.assertEquals((await (await get(app, '/items/2')).json()).runs, 2);
    await app.invalidateCache('GET /items/:id:');
    asserts.assertEquals((await (await get(app, '/items/1')).json()).runs, 3);
  });

  it("access runs first: a denied caller never reaches the store, and the admin's entry is never served to anyone else", async () => {
    const app = await boot();
    let runs = 0;
    app.get('/secret/:id:', { access: 'Admin', cache: { seconds: 60 } }, () => {
      runs++;
      return { content: { secret: 'x' } };
    });
    asserts.assertEquals((await get(app, '/secret/1', 'admin')).status, 200);
    const denied = await get(app, '/secret/1', 'member');
    asserts.assertEquals(denied.status, 403);
    asserts.assertEquals((await denied.text()).includes('"x"'), false);
    asserts.assertEquals((await get(app, '/secret/1')).status, 401);
    asserts.assertEquals(runs, 1);
  });

  it('key binders split entries: query() per filter set, auth() per identity; the api surface is its own entry', async () => {
    const app = await Application.initialize({
      name: 'cache-keys',
      mode: 'PRODUCTION',
      ...QUIET,
      server: { api: { prefix: '/api' } },
    });
    app.auth(binding);
    app.cache(memoryStore());
    let runs = 0;
    app.get(
      '/list',
      { cache: { seconds: 60, key: [query(), auth()] } },
      (ctx) => {
        runs++;
        return {
          content: {
            runs,
            filters: ctx.args.query.filters,
            who: (ctx.auth as { subject?: string } | undefined)?.subject ??
              null,
          },
        };
      },
    );
    const runsOf = async (path: string, user?: string) =>
      (await (await get(app, path, user)).json() as { runs: number }).runs;
    asserts.assertEquals(await runsOf('/list'), 1);
    asserts.assertEquals(await runsOf('/list'), 1);
    asserts.assertEquals(await runsOf('/list?name=ada'), 2);
    asserts.assertEquals(await runsOf('/list?name=ada'), 2);
    asserts.assertEquals(await runsOf('/list', 'admin'), 3);
    asserts.assertEquals(await runsOf('/list', 'admin'), 3);
    asserts.assertEquals(await runsOf('/api/list'), 4);
  });

  it('a handler reading a channel the key does not carry is served uncached — a warning in PRODUCTION, a RAPID_CONFIG in DEVELOPMENT', async () => {
    let runs = 0;
    const leaky = (app: Application) =>
      app.get('/page', { cache: { seconds: 60 } }, (ctx) => {
        runs++;
        return { content: { page: ctx.args.paging.page, runs } };
      });
    const prod = await boot('PRODUCTION');
    leaky(prod);
    asserts.assertEquals((await (await get(prod, '/page')).json()).runs, 1);
    asserts.assertEquals((await (await get(prod, '/page')).json()).runs, 2);
    const dev = await boot('DEVELOPMENT');
    leaky(dev);
    const res = await get(dev, '/page');
    asserts.assertEquals(res.status, 500);
    asserts.assertEquals((await res.json()).code, 'RAPID_CONFIG');
  });

  it('a raw read of a state key this request set needs state(key) in the key — an app-wide state value does not', async () => {
    const shared = { region: 'eu' };
    const tenantApp = async (
      mode: 'DEVELOPMENT' | 'PRODUCTION',
      key: readonly ReturnType<typeof state>[] = [],
    ) => {
      const app = await Application.initialize(
        { name: 'cache-state', mode, ...QUIET },
        { shared, org: null as string | null },
      );
      app.cache(memoryStore());
      // A reach middleware: the tenant comes from the request.
      app.use((ctx, next) => {
        if (ctx.type === 'HTTP') ctx.state.org = ctx.headers.get('x-org');
        return next();
      });
      let runs = 0;
      app.get('/rows', { cache: { seconds: 60, key } }, (ctx) => {
        runs++;
        return {
          content: {
            org: ctx.state.org,
            region: ctx.state.shared.region,
            runs,
          },
        };
      });
      const as = async (org: string) =>
        await (await app.fetch(
          new Request('http://app/rows', { headers: { 'x-org': org } }),
        )).json();
      return { app, as };
    };

    // Unkeyed: never one tenant's rows for another — uncached in PRODUCTION.
    const prod = await tenantApp('PRODUCTION');
    asserts.assertEquals((await prod.as('acme')).org, 'acme');
    asserts.assertEquals((await prod.as('globex')).org, 'globex');
    const dev = await tenantApp('DEVELOPMENT');
    const refused = await dev.app.fetch(
      new Request('http://app/rows', { headers: { 'x-org': 'acme' } }),
    );
    asserts.assertEquals(refused.status, 500);
    asserts.assertStringIncludes(
      (await refused.json()).message,
      "state('org')",
    );

    // Keyed by the tenant: cached per tenant, and the shared value is fine.
    const keyed = await tenantApp('DEVELOPMENT', [state('org')]);
    asserts.assertEquals(await keyed.as('acme'), {
      org: 'acme',
      region: 'eu',
      runs: 1,
    });
    asserts.assertEquals((await keyed.as('globex')).runs, 2);
    asserts.assertEquals((await keyed.as('acme')).runs, 1);
  });

  it('requests that miss one key together share one run — and a run that stores nothing is shared with no one', async () => {
    const app = await boot();
    const runs = { kept: 0, gone: 0 };
    app.get('/kept', { cache: { seconds: 60 } }, async () => {
      const n = ++runs.kept;
      await sleep(20);
      return { content: { n } };
    });
    app.get('/gone', { cache: { seconds: 60 } }, async () => {
      const n = ++runs.gone;
      await sleep(20);
      return { status: 404, content: { n } };
    });
    const together = (path: string) =>
      Promise.all(Array.from({ length: 20 }, () => get(app, path)));
    const kept = await together('/kept');
    asserts.assertEquals(runs.kept, 1);
    for (const res of kept) asserts.assertEquals(await res.json(), { n: 1 });
    const gone = await together('/gone');
    asserts.assertEquals(runs.gone, 20);
    asserts.assertEquals(
      (await Promise.all(gone.map((res) => res.json()))).map((b) => b.n).sort(
        (x, y) => x - y,
      ),
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });

  it('only a 2xx data reply without cookies is stored', async () => {
    const app = await boot();
    const runs = { miss: 0, redirect: 0, cookie: 0 };
    app.get('/miss', { cache: { seconds: 60 } }, () => {
      runs.miss++;
      return { status: 404, content: { gone: true } };
    });
    app.get('/go', { cache: { seconds: 60 } }, (ctx) => {
      runs.redirect++;
      return ctx.redirect('/miss');
    });
    app.get('/cookie', { cache: { seconds: 60 } }, () => {
      runs.cookie++;
      return { content: { ok: true }, cookies: [{ name: 'seen', value: '1' }] };
    });
    for (const path of ['/miss', '/go', '/cookie']) {
      await get(app, path);
      await get(app, path);
    }
    asserts.assertEquals(runs, { miss: 2, redirect: 2, cookie: 2 });
  });

  it('a store that throws is a miss on read and a logged failure on write — the reply still goes out', async () => {
    const broken: RapidCacheStore = {
      read: () => {
        throw new Error('down');
      },
      write: () => {
        throw new Error('down');
      },
      invalidate: () => {},
    };
    const app = await boot('PRODUCTION', broken);
    app.get(
      '/x',
      { cache: { seconds: 60 } },
      () => ({ content: { ok: true } }),
    );
    asserts.assertEquals(await (await get(app, '/x')).json(), { ok: true });
  });
});

const STATS = template<{ code: string; n: number }>((d) =>
  html`<b>${d.code}:${d.n}</b>`
);
const PAGE = template<{ parts: Record<string, RapidComposeSlot> }>((d) =>
  html`<main>${d.parts.stats?.html}</main>`
);
let statsRuns = 0;

const stats = (app: Application) =>
  app.get('/orgs/:code:/stats', {
    bind: [param('code')],
    template: STATS,
    cache: { seconds: 60 },
  }, (code) => ({ content: { code, n: ++statsRuns } }))
    .get(
      '/orgs/:code:',
      { template: PAGE, compose: { stats: '/orgs/:code:/stats' } },
      () => ({ content: {} }),
    );

describe('rapid.cache: binders and composition', () => {
  it("a composed part inherits its route's cache, and a direct visit shares the entry", async () => {
    statsRuns = 0;
    const app = await Application.initialize({
      name: 'cache-compose',
      mode: 'PRODUCTION',
      ...QUIET,
      ui: { prefer: 'html' },
    });
    app.auth(binding);
    app.cache(memoryStore());
    stats(app);
    asserts.assertStringIncludes(
      await (await get(app, '/orgs/acme')).text(),
      '<b>acme:1</b>',
    );
    asserts.assertStringIncludes(
      await (await get(app, '/orgs/acme')).text(),
      '<b>acme:1</b>',
    );
    asserts.assertStringIncludes(
      await (await get(app, '/orgs/acme/stats')).text(),
      '<b>acme:1</b>',
    );
    asserts.assertStringIncludes(
      await (await get(app, '/orgs/other/stats')).text(),
      '<b>other:2</b>',
    );
    await app.invalidateCache('GET /orgs/:code:/stats');
    asserts.assertStringIncludes(
      await (await get(app, '/orgs/acme')).text(),
      '<b>acme:3</b>',
    );
  });

  it('a route whose binders read what the key does not carry is refused at registration', async () => {
    const app = await boot();
    const error = asserts.assertThrows(
      () =>
        app.get('/people/:code:', {
          bind: [param('code'), paging()],
          cache: { seconds: 60 },
        }, (code, { page }) => ({ content: { code, page } })),
      RapidError,
    );
    asserts.assertEquals(error.code, 'RAPID_CONFIG');
    asserts.assertStringIncludes(error.message, 'add paging() to key');
  });
});

describe('rapid.cache: the declaration and the store', () => {
  it('cache on a non-GET route, bad seconds and a non-key binder are refused at registration', async () => {
    const app = await boot();
    const refused = (fn: () => unknown, fragment: string) => {
      const error = asserts.assertThrows(fn, RapidError);
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
      asserts.assertStringIncludes(error.message, fragment);
    };
    const handler = () => ({ content: {} });
    refused(
      () => app.post('/w', { cache: { seconds: 1 } }, handler),
      'cache is for GET routes',
    );
    refused(
      () => app.get('/s', { cache: { seconds: 0 } }, handler),
      'positive number of seconds',
    );
    refused(
      () =>
        app.get('/k', { cache: { seconds: 1, key: [param('x')] } }, handler),
      'cache.key takes',
    );
  });

  it('a route declaring cache with no store fails the boot; app.cache() binds once and checks the shape', async () => {
    const app = await boot('PRODUCTION', null);
    app.get('/x', { cache: { seconds: 1 } }, () => ({ content: {} }));
    const error = await asserts.assertRejects(
      async () => await get(app, '/x'),
      RapidError,
    );
    asserts.assertEquals(error.code, 'RAPID_CACHE_UNBOUND');
    await asserts.assertRejects(
      () => app.invalidateCache('GET /x'),
      RapidError,
      'needs a cache store',
    );
    app.cache(memoryStore());
    asserts.assertThrows(
      () => app.cache(memoryStore()),
      RapidError,
      'binds once',
    );
    const other = await Application.initialize({ name: 'shape', ...QUIET });
    asserts.assertThrows(
      () => other.cache({ read: () => undefined } as never),
      RapidError,
      'takes { read, write, invalidate }',
    );
  });

  it('invalidateCache() with a name no cached route has: refused in DEVELOPMENT, one warning per name in PRODUCTION', async () => {
    const routes = (app: Application) =>
      app.get('/x/:id:', { cache: { seconds: 60 } }, () => ({ content: {} }))
        .get('/plain', () => ({ content: {} }));
    const dev = await boot('DEVELOPMENT');
    routes(dev);
    for (const name of ['GET /x/7', 'GET /plain', '/x/:id:']) {
      const error = await asserts.assertRejects(
        () => dev.invalidateCache(name),
        RapidError,
        `'${name}'`,
      );
      asserts.assertEquals(error.code, 'RAPID_CONFIG');
    }
    await dev.invalidateCache('GET /x/:id:');

    const prod = await boot('PRODUCTION');
    routes(prod);
    const warned: unknown[] = [];
    prod.log.warn = (_message: string, context?: Record<string, unknown>) => {
      warned.push(context?.action);
    };
    for (
      const name of ['GET /x/7', 'GET /x/7', 'GET /plain', 'GET /x/:id:']
    ) await prod.invalidateCache(name);
    asserts.assertEquals(warned, ['GET /x/7', 'GET /plain']);
  });

  it('the audit and OpenAPI show the cache policy', async () => {
    const app = await boot();
    app.get(
      '/items/:id:',
      { cache: { seconds: 30, key: [query()] } },
      () => ({ content: {} }),
    );
    const row = app.accessReport().find((r) => r.action === 'GET /items/:id:')!;
    asserts.assertEquals(row.cache, '30s +query');
    asserts.assertStringIncludes(
      formatAccessReport([row]),
      'GET /items/:id:  public  cache 30s +query',
    );
    const doc = buildOpenApi(app.routes, {}) as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    asserts.assertEquals(doc.paths['/items/{id}']!['get']!['x-cache'], 30);
  });
});

const tile = { runs: 0, down: false };
const vaultRoutes = (app: Application) =>
  app.get('/vault/:code:/secret', {
    bind: [param('code')],
    template: STATS,
    cache: { seconds: 60 },
    access: 'Admin',
  }, (code) => {
    tile.runs++;
    return { content: { code: `secret-${code}`, n: 1 } };
  })
    .get('/vault/:code:/health', {
      bind: [param('code')],
      template: STATS,
      cache: { seconds: 60 },
    }, (code) => {
      tile.runs++;
      return tile.down
        ? { status: 503, content: { code: 'down', n: 0 } }
        : { content: { code, n: tile.runs } };
    })
    .get('/vault/:code:', {
      template: template<{ parts: Record<string, RapidComposeSlot> }>((d) =>
        html`<main>${d.parts.secret?.html}${d.parts.health?.html}</main>`
      ),
      compose: {
        secret: '/vault/:code:/secret',
        health: '/vault/:code:/health',
      },
    }, () => ({ content: {} }));

describe('rapid.cache: what a stored reply may reach', () => {
  const vault = async (mode: 'DEVELOPMENT' | 'PRODUCTION' = 'PRODUCTION') => {
    tile.runs = 0;
    tile.down = false;
    const app = await Application.initialize({
      name: 'cache-vault',
      mode,
      ...QUIET,
      ui: { prefer: 'html' },
    });
    app.auth(binding);
    app.cache(memoryStore());
    vaultRoutes(app);
    return app;
  };
  const text = async (app: Application, path: string, user?: string) =>
    await (await get(app, path, user)).text();

  it("a composed part's stored reply is reached only by a caller its access lets through", async () => {
    const app = await vault();
    asserts.assertStringIncludes(
      await text(app, '/vault/acme', 'admin'),
      '<b>secret-acme:1</b>',
    );
    for (const [user, status] of [['member', 403], [undefined, 401]] as const) {
      const page = await text(app, '/vault/acme', user);
      asserts.assertStringIncludes(
        page,
        `data-part="secret" data-status="${status}"`,
      );
      asserts.assertEquals(page.includes('secret-acme'), false);
    }
    // The admin still reads the stored tile: neither handler ran again.
    const runs = tile.runs;
    asserts.assertStringIncludes(
      await text(app, '/vault/acme', 'admin'),
      '<b>secret-acme:1</b>',
    );
    asserts.assertEquals(tile.runs, runs);
  });

  it('a part stores only what a direct visit would, and the two share the entry in both directions', async () => {
    const app = await vault('DEVELOPMENT');
    // Direct visit first: stored, and the page then reads that entry.
    asserts.assertStringIncludes(await text(app, '/vault/a/health'), 'a:1');
    asserts.assertStringIncludes(
      await text(app, '/vault/a', 'admin'),
      'data-part="health" data-status="200"><b>a:1</b>',
    );
    // A 503 from the part is shown but never stored.
    tile.down = true;
    asserts.assertStringIncludes(await text(app, '/vault/b', 'admin'), 'down');
    tile.down = false;
    asserts.assertEquals((await get(app, '/vault/b/health')).status, 200);
  });

  it('a session read in a cached handler needs the session cookie in the key, though the session was loaded before the handler ran', async () => {
    for (const mode of ['PRODUCTION', 'DEVELOPMENT'] as const) {
      const app = await Application.initialize({
        name: 'cache-session',
        mode,
        secret: 'x'.repeat(40),
        ...QUIET,
      });
      app.preAuth(session());
      app.auth({
        authenticate: async (ctx) => {
          const user = (await getSession(ctx))?.get('user');
          return user === undefined ? undefined : { subject: user };
        },
        authorize: () => true,
      });
      app.cache(memoryStore());
      app.get('/login/:user:', async (ctx) => {
        (await getSession(ctx))!.set('user', ctx.args.params.user);
        return { content: {} };
      });
      const me = async (ctx: HTTPContext) => ({
        content: { me: (await getSession(ctx))?.get('user') },
      });
      app.get('/me', { cache: { seconds: 60 } }, me);
      app.get(
        '/me/keyed',
        { cache: { seconds: 60, key: [cookie('sid')] } },
        me,
      );
      const as = async (user: string, path: string) => {
        const login = await app.fetch(new Request(`http://app/login/${user}`));
        const sid = login.headers.getSetCookie().map((c) => c.split(';')[0])
          .join('; ');
        return await app.fetch(
          new Request(`http://app${path}`, { headers: { cookie: sid } }),
        );
      };
      await as('alice', '/me');
      const bob = await as('bob', '/me');
      if (mode === 'PRODUCTION') {
        asserts.assertEquals(await bob.json(), { me: 'bob' });
      } else {
        asserts.assertStringIncludes(
          (await bob.json()).message,
          "cookie('sid')",
        );
      }
      await as('alice', '/me/keyed');
      asserts.assertEquals(await (await as('bob', '/me/keyed')).json(), {
        me: 'bob',
      });
    }
  });

  it('reads through ctx.url and ctx.request are seen, and a header or cookie is covered by name, not by any binder of its kind', async () => {
    const app = await boot();
    const who = (via: 'headers' | 'request') => (c: HTTPContext) => {
      return {
        content: {
          who: (via === 'headers' ? c.headers : c.request.headers).get('x-who'),
          q: new URL(via === 'headers' ? c.url : c.request.url).searchParams
            .get('q'),
        },
      };
    };
    app.get('/a', { cache: { seconds: 60 } }, who('headers'));
    app.get('/b', { cache: { seconds: 60 } }, who('request'));
    // A header binder for ANOTHER header, and query(), are in the key.
    app.get(
      '/c',
      { cache: { seconds: 60, key: [header('accept-language'), query()] } },
      who('headers'),
    );
    app.get(
      '/d',
      { cache: { seconds: 60, key: [header('X-Who'), query()] } },
      who('headers'),
    );
    const ask = async (path: string, name: string) =>
      await (await app.fetch(
        new Request(`http://app${path}?q=${name}`, {
          headers: { 'x-who': name },
        }),
      )).json();
    for (const path of ['/a', '/b', '/c', '/d']) {
      await ask(path, 'alice');
      asserts.assertEquals(await ask(path, 'bob'), { who: 'bob', q: 'bob' });
    }

    const strict = await boot();
    const error = asserts.assertThrows(
      () =>
        strict.get('/token', {
          bind: [header('authorization')],
          cache: { seconds: 60, key: [header('accept-language')] },
        }, (value) => ({ content: { value } })),
      RapidError,
    );
    asserts.assertStringIncludes(error.message, "header('authorization')");
  });

  it('two versions of one path never share an entry, HEAD shares its GET entry, and one invalidation drops them all', async () => {
    const app = await Application.initialize({
      name: 'cache-versions',
      mode: 'PRODUCTION',
      ...QUIET,
      server: { versioning: { mode: 'path' } },
    });
    app.cache(memoryStore());
    let runs = 0;
    for (const version of ['v1', 'v2']) {
      app.get('/v', { version, cache: { seconds: 60 } }, () => ({
        content: `${version}:${++runs}`,
      }));
    }
    const ask = async (path: string, method = 'GET') => {
      const reply = await app.fetch(
        new Request(`http://app${path}`, { method }),
      );
      return method === 'GET'
        ? await reply.text()
        : reply.headers.get('content-length');
    };
    asserts.assertEquals(await ask('/v1/v'), 'v1:1');
    asserts.assertEquals(await ask('/v2/v'), 'v2:2');
    asserts.assertEquals(await ask('/v1/v', 'HEAD'), '4');
    asserts.assertEquals(runs, 2);
    await app.invalidateCache('GET /v');
    asserts.assertEquals(await ask('/v2/v'), 'v2:3');
    asserts.assertEquals(await ask('/v1/v'), 'v1:4');
  });

  it("a hit replays the reply's headers and those the handler set on the context", async () => {
    const app = await boot();
    app.get('/csv', { cache: { seconds: 60 } }, (ctx) => {
      ctx.setHeader('x-rows', '2');
      return { content: 'a,b', headers: { 'content-type': 'text/csv' } };
    });
    for (const _ of [1, 2]) {
      const reply = await get(app, '/csv');
      asserts.assertEquals(reply.headers.get('content-type'), 'text/csv');
      asserts.assertEquals(reply.headers.get('x-rows'), '2');
    }
  });

  it('a BigInt in a key value is keyed, not a 500', async () => {
    const app = await Application.initialize({
      name: 'cache-bigint',
      mode: 'PRODUCTION',
      ...QUIET,
    });
    app.auth({
      authenticate: (ctx) =>
        ctx.type === 'HTTP'
          ? { grants: BigInt(ctx.headers.get('x-grants') ?? '0') }
          : undefined,
      authorize: () => true,
    });
    app.cache(memoryStore());
    let runs = 0;
    app.get('/g', { cache: { seconds: 60, key: [auth()] } }, () => ({
      content: { runs: ++runs },
    }));
    const ask = async (grants: string) =>
      await (await app.fetch(
        new Request('http://app/g', { headers: { 'x-grants': grants } }),
      )).json();
    asserts.assertEquals(await ask('1'), { runs: 1 });
    asserts.assertEquals(await ask('1'), { runs: 1 });
    asserts.assertEquals(await ask('2'), { runs: 2 });
  });
});

describe('rapid.cache: what a hit does not replay', () => {
  it('a reply that sets a cookie is not stored, however the handler set it', async () => {
    const app = await boot();
    let runs = 0;
    const reply = () => ({ content: { runs: ++runs } });
    const cached = { cache: { seconds: 60 } };
    app.get('/set', cached, (ctx) => {
      ctx.setCookie('visit', 'v');
      return reply();
    })
      .get('/delete', cached, (ctx) => {
        ctx.deleteCookie('visit');
        return reply();
      })
      .get('/append', cached, (ctx) => {
        ctx.appendHeader('set-cookie', 'visit=v');
        return reply();
      })
      .get('/headers', cached, () => ({
        ...reply(),
        headers: { 'Set-Cookie': 'visit=v' },
      }));
    for (const path of ['/set', '/delete', '/append', '/headers']) {
      runs = 0;
      for (const n of [1, 2]) {
        const res = await get(app, path);
        asserts.assertEquals(res.headers.getSetCookie().length, 1, path);
        asserts.assertEquals(await res.json(), { runs: n }, path);
      }
    }
  });

  it("a cookie the app's middleware set does not keep the handler's reply out of the store", async () => {
    const app = await boot();
    let visits = 0;
    app.use((ctx, next) => {
      if (ctx.type === 'HTTP') ctx.setCookie('visit', String(++visits));
      return next();
    });
    let runs = 0;
    app.get('/x', { cache: { seconds: 60 } }, () => ({
      content: { runs: ++runs },
    }));
    for (const visit of ['1', '2']) {
      const reply = await get(app, '/x');
      asserts.assertStringIncludes(
        reply.headers.getSetCookie().join(),
        `visit=${visit}`,
      );
      asserts.assertEquals(await reply.json(), { runs: 1 });
    }
  });

  it("a header the app's middleware set is each request's own", async () => {
    const app = await boot();
    let visits = 0;
    app.use(async (ctx, next) => {
      if (ctx.type === 'HTTP') ctx.setHeader('x-visit', String(++visits));
      await next();
    });
    let runs = 0;
    app.get('/x', { cache: { seconds: 60 } }, () => ({
      content: { runs: ++runs },
    }));
    for (const visit of ['1', '2']) {
      const reply = await get(app, '/x');
      asserts.assertEquals(reply.headers.get('x-visit'), visit);
      asserts.assertEquals(await reply.json(), { runs: 1 });
    }
  });
});

describe('rapid.cache: a reply made while auth is down', () => {
  const outageApp = async (mode: 'DEVELOPMENT' | 'PRODUCTION') => {
    const auth = { down: true };
    const app = await Application.initialize({
      name: 'outage',
      mode,
      ...QUIET,
    });
    app.cache(memoryStore());
    app.auth({
      authenticate: () => {
        if (auth.down) throw new Error('session store down');
        return undefined;
      },
      authorize: () => true,
    });
    return { app, auth };
  };

  it('is not stored when the handler read ctx.authFailed, nor handed to a waiting request', async () => {
    for (const mode of ['DEVELOPMENT', 'PRODUCTION'] as const) {
      const { app, auth } = await outageApp(mode);
      let runs = 0;
      app.get('/x', { cache: { seconds: 60 } }, async (ctx) => {
        const n = ++runs;
        await sleep(5);
        return { content: { down: ctx.authFailed !== undefined, n } };
      });
      const ask = async () => await (await get(app, '/x')).json();
      const together = await Promise.all([ask(), ask()]);
      asserts.assertEquals(together.map((reply) => reply.down), [true, true]);
      asserts.assertEquals(runs, 2, mode);
      auth.down = false;
      asserts.assertEquals(await ask(), { down: false, n: 3 });
      // Read while undefined, it keeps nothing out of the store.
      asserts.assertEquals(await ask(), { down: false, n: 3 });
    }
  });

  it('is not stored for a part of a composed page either', async () => {
    const { app, auth } = await outageApp('PRODUCTION');
    app.get('/who', { cache: { seconds: 60 } }, (ctx) => ({
      content: { down: ctx.authFailed !== undefined },
    }));
    app.get('/page', { compose: { who: '/who' } }, () => ({ content: {} }));
    const part = async () =>
      (await (await get(app, '/page')).json()).parts.who.content;
    asserts.assertEquals(await part(), { down: true });
    auth.down = false;
    asserts.assertEquals(await part(), { down: false });
  });

  it('is stored when the handler never read ctx.authFailed', async () => {
    const { app } = await outageApp('PRODUCTION');
    let runs = 0;
    app.get('/x', { cache: { seconds: 60 } }, () => ({
      content: { runs: ++runs },
    }));
    for (let i = 0; i < 2; i++) {
      asserts.assertEquals(await (await get(app, '/x')).json(), { runs: 1 });
    }
  });
});

describe('rapid.cache: state the reply was built from', () => {
  type State = {
    user: { id: string | null };
    tags: Map<string, string>;
    db: { n: () => number };
    org?: string;
  };
  const MODES = ['DEVELOPMENT', 'PRODUCTION'] as const;
  const stateApp = async (
    mode: 'DEVELOPMENT' | 'PRODUCTION',
    stateMode: 'CLONE' | 'PROTOTYPE' | 'SHARE' = 'CLONE',
  ) => {
    const app = await Application.initialize<State>(
      { name: 'cache-written', mode, stateMode, ...QUIET },
      { user: { id: null }, tags: new Map(), db: { n: () => 1 } },
    );
    app.cache(memoryStore());
    return app;
  };
  const ask = (app: Application<State>, path: string, user?: string) =>
    app.fetch(
      new Request(`http://app${path}`, {
        headers: user === undefined ? {} : { 'x-user': user },
      }),
    );

  it('a value written inside a default state value is never served to a caller with another one', async () => {
    for (const mode of MODES) {
      for (const stateMode of ['CLONE', 'PROTOTYPE', 'SHARE'] as const) {
        const app = await stateApp(mode, stateMode);
        app.use((ctx, next) => {
          if (ctx.type === 'HTTP') {
            const user = ctx.headers.get('x-user') ?? 'nobody';
            const own = ctx.state as State;
            own.user.id = user;
            own.tags.set('user', user);
          }
          return next();
        });
        let runs = 0;
        app.get('/me', { cache: { seconds: 60 } }, async (ctx) => {
          runs++;
          const me = ctx.state.user.id;
          await sleep(5);
          return { content: { me } };
        });
        app.get('/tag', { cache: { seconds: 60 } }, (ctx) => ({
          content: { me: ctx.state.tags.get('user') },
        }));
        app.get('/db', { cache: { seconds: 60 } }, (ctx) => ({
          content: { n: ctx.state.db.n(), runs: ++runs },
        }));
        // A copy is this request's own, so the write is seen and refused. In
        // the other modes the default itself changed: a miss, never a mix-up.
        const refused = mode === 'DEVELOPMENT' && stateMode === 'CLONE';
        for (const [path, key] of [['/me', 'user'], ['/tag', 'tags']]) {
          for (const user of ['alice', 'bob', undefined, 'alice']) {
            const reply = await (await ask(app, path!, user)).json();
            const label = `${mode} ${stateMode} ${path}`;
            if (refused) {
              asserts.assertStringIncludes(reply.message, `state('${key}')`);
            } else {
              asserts.assertEquals(reply, { me: user ?? 'nobody' }, label);
            }
          }
        }
        const db = await (await ask(app, '/db', 'alice')).json();
        asserts.assertEquals(await (await ask(app, '/db', 'bob')).json(), db);
        if (stateMode !== 'CLONE') {
          const before = runs;
          await ask(app, '/me', 'alice'); // whose reply is the stored one
          asserts.assertEquals(runs, before);
        }
      }
    }
  });

  it('a handler that reads the default state is cached in every stateMode, and a key written over it is per request', async () => {
    for (const mode of MODES) {
      for (const stateMode of ['CLONE', 'PROTOTYPE', 'SHARE'] as const) {
        const app = await stateApp(mode, stateMode);
        let runs = 0;
        app.get('/app', { cache: { seconds: 60 } }, (ctx) => ({
          content: { id: ctx.state.user.id, n: ctx.state.db.n(), r: ++runs },
        }));
        app.get('/over', { cache: { seconds: 60 } }, (ctx, next) => {
          ctx.state.user = { id: 'own' };
          return next();
        }, (ctx) => ({
          content: { id: (ctx.state as State).user.id, r: ++runs },
        }));
        for (const _ of [1, 2]) {
          const reply = await ask(app, '/app');
          asserts.assertEquals(
            await reply.json(),
            { id: null, n: 1, r: 1 },
            `${mode} ${stateMode}`,
          );
        }
        const over = await (await ask(app, '/over')).json();
        if (mode === 'PRODUCTION') asserts.assertEquals(over.id, 'own');
        else asserts.assertStringIncludes(over.message, "state('user')");
      }
    }
  });

  it('callers that miss together share a run only when their state is the same', async () => {
    const app = await stateApp('PRODUCTION');
    app.use((ctx, next) => {
      if (ctx.type === 'HTTP') {
        (ctx.state as State).user.id = ctx.headers.get('x-user');
      }
      return next();
    });
    app.get('/me', { cache: { seconds: 60 } }, async (ctx) => {
      const me = ctx.state.user.id;
      await sleep(20);
      return { content: { me } };
    });
    // The first one runs with the default state, so its reply is kept.
    const users = [undefined, 'alice', 'bob', undefined];
    const replies = await Promise.all(users.map((u) => ask(app, '/me', u)));
    asserts.assertEquals(
      await Promise.all(replies.map(async (r) => (await r.json()).me)),
      [null, 'alice', 'bob', null],
    );
  });

  it('a nested write with no state() binder is one warning in PRODUCTION, and cached once the key carries it', async () => {
    const app = await stateApp('PRODUCTION');
    const warned: string[] = [];
    app.log.warn = (message: string) => void warned.push(message);
    app.use((ctx, next) => {
      if (ctx.type === 'HTTP') {
        (ctx.state as State).user.id = ctx.headers.get('x-user');
      }
      return next();
    });
    let runs = 0;
    const me = (ctx: HTTPContext<State>) => ({
      content: { me: ctx.state.user.id, runs: ++runs },
    });
    app.get('/nested', { cache: { seconds: 60 } }, me);
    app.get('/nested/keyed', {
      cache: { seconds: 60, key: [state('user')] },
    }, me);
    for (const _ of [1, 2]) await ask(app, '/nested', 'alice');
    asserts.assertEquals(runs, 2);
    asserts.assertEquals(warned.length, 1);
    asserts.assertStringIncludes(warned[0]!, "state('user')");
    for (const [user, n] of [['alice', 3], ['bob', 4], ['alice', 3]] as const) {
      asserts.assertEquals(
        await (await ask(app, '/nested/keyed', user)).json(),
        { me: user, runs: n },
      );
    }
  });

  it("a part of a composed page is refused for the page's nested write", async () => {
    const app = await stateApp('DEVELOPMENT');
    app.use((ctx, next) => {
      (ctx.state as State).user.id = 'alice';
      return next();
    });
    app.get('/me', { cache: { seconds: 60 } }, (ctx) => ({
      content: { me: ctx.state.user.id },
    }));
    app.get('/page', { compose: { me: '/me' } }, () => ({ content: {} }));
    const { parts } = await (await ask(app, '/page')).json();
    asserts.assertStringIncludes(parts.me.content.message, "state('user')");
  });

  it('a hit for a request that never used its state does not build it', async () => {
    let built = 0;
    const app = await Application.initialize(
      { name: 'cache-untouched', mode: 'DEVELOPMENT', ...QUIET },
      {
        get config() {
          built++;
          return { region: 'eu' };
        },
      },
    );
    app.cache(memoryStore());
    app.get('/x', { cache: { seconds: 60 } }, (ctx) => ({
      content: { region: ctx.state.config.region },
    }));
    await get(app as never, '/x');
    const before = built;
    asserts.assertEquals(await (await get(app as never, '/x')).json(), {
      region: 'eu',
    });
    asserts.assertEquals(built, before);
  });

  it('a default the app changed is still the default, and one that cannot be compared is served uncached', async () => {
    const defaults = { board: { cards: 1 }, failure: new Error('x') };
    const app = await Application.initialize(
      { name: 'cache-defaults', mode: 'DEVELOPMENT', ...QUIET },
      defaults,
    );
    app.cache(memoryStore());
    app.get('/board', { cache: { seconds: 60 } }, (ctx) => ({
      content: { cards: ctx.state.board.cards },
    }));
    let runs = 0;
    app.get('/failure', { cache: { seconds: 60 } }, (ctx) => ({
      content: { message: ctx.state.failure.message, runs: ++runs },
    }));
    const ask = async (path: string) =>
      await (await get(app as never, path)).json();
    asserts.assertEquals(await ask('/board'), { cards: 1 });
    defaults.board.cards = 2;
    await app.invalidateCache('GET /board');
    asserts.assertEquals(await ask('/board'), { cards: 2 });
    for (const n of [1, 2]) {
      asserts.assertEquals(await ask('/failure'), { message: 'x', runs: n });
    }
  });

  it('listing the keys is covered by a state() binder for the one that was added', async () => {
    const app = await stateApp('DEVELOPMENT');
    app.use((ctx, next) => {
      if (ctx.type === 'HTTP') ctx.state.org = ctx.headers.get('x-user');
      return next();
    });
    let runs = 0;
    app.get('/all', { cache: { seconds: 60, key: [state('org')] } }, (ctx) => ({
      content: { org: { ...ctx.state }.org, runs: ++runs },
    }));
    for (const [org, n] of [['a', 1], ['b', 2], ['a', 1]] as const) {
      asserts.assertEquals(await (await ask(app, '/all', org)).json(), {
        org,
        runs: n,
      });
    }
  });

  it('a state replaced as a whole is per request like a key written on its own', async () => {
    for (const mode of MODES) {
      const app = await stateApp(mode);
      app.use((ctx, next) => {
        if (ctx.type === 'HTTP') {
          ctx.state = { ...ctx.state, org: ctx.headers.get('x-user')! };
        }
        return next();
      });
      app.get('/org', { cache: { seconds: 60 } }, (ctx) => ({
        content: { org: ctx.state.org },
      }));
      app.get(
        '/keyed',
        { cache: { seconds: 60, key: [state('org')] } },
        (ctx) => ({ content: { org: ctx.state.org } }),
      );
      for (const org of ['alice', 'bob']) {
        const reply = await ask(app, '/org', org);
        if (mode === 'PRODUCTION') {
          asserts.assertEquals(await reply.json(), { org });
        } else {
          asserts.assertStringIncludes(
            (await reply.json()).message,
            "state('org')",
          );
        }
        asserts.assertEquals(await (await ask(app, '/keyed', org)).json(), {
          org,
        });
      }
    }
  });

  it('a reply built while a key was absent is not served to a caller who has it', async () => {
    const app = await stateApp('PRODUCTION');
    app.use((ctx, next) => {
      const user = ctx.type === 'HTTP' ? ctx.headers.get('x-user') : null;
      if (user !== null) ctx.state.org = user;
      return next();
    });
    app.get('/org', { cache: { seconds: 60 } }, (ctx) => ({
      content: { org: ctx.state.org ?? 'none' },
    }));
    app.get('/keys', { cache: { seconds: 60 } }, (ctx) => ({
      content: { org: Object.keys(ctx.state).includes('org') },
    }));
    await ask(app, '/org');
    await ask(app, '/keys');
    asserts.assertEquals(await (await ask(app, '/org', 'acme')).json(), {
      org: 'acme',
    });
    asserts.assertEquals(await (await ask(app, '/keys', 'acme')).json(), {
      org: true,
    });
  });
});

describe('rapid.cache: what the handler took from ctx.memo()', () => {
  const memoApp = async (mode: 'DEVELOPMENT' | 'PRODUCTION') => {
    const app = await boot(mode);
    const row = (ctx: HTTPContext) =>
      ctx.memo('row', () => `row-of-${ctx.headers.get('x-user')}`);
    app.get(`/early/${mode}`, { cache: { seconds: 60 } }, async (ctx, next) => {
      if (ctx.type === 'HTTP') await row(ctx);
      await next();
    }, async (ctx) => ({ content: { row: await row(ctx) } }));
    app.get('/late', { cache: { seconds: 60 } }, async (ctx) => ({
      content: { row: await row(ctx) },
    }));
    app.get('/page', { compose: { early: `/early/${mode}` } }, async (ctx) => {
      await row(ctx);
      return { content: {} };
    });
    return app;
  };

  it('a value memoised before the handler ran keeps the reply out of the store, and one warning names the route', async () => {
    for (const mode of ['DEVELOPMENT', 'PRODUCTION'] as const) {
      const app = await memoApp(mode);
      const warned: unknown[] = [];
      app.log.warn = (message: string, context?: Record<string, unknown>) => {
        if (message.includes('ctx.memo()')) warned.push(context?.action);
      };
      for (const user of ['alice', 'bob']) {
        asserts.assertEquals(
          await (await get(app, `/early/${mode}`, user)).json(),
          { row: `row-of-${user}` },
          mode,
        );
        asserts.assertEquals(
          (await (await get(app, '/page', user)).json()).parts.early.content,
          { row: `row-of-${user}` },
          mode,
        );
      }
      asserts.assertEquals(warned, [`GET /early/${mode}`]);
    }
  });

  it('what a loader the handler started reads is checked against the key', async () => {
    const dev = await memoApp('DEVELOPMENT');
    asserts.assertStringIncludes(
      (await (await get(dev, '/late', 'alice')).json()).message,
      "header('x-user')",
    );
    const store = memoryStore();
    let writes = 0;
    const app = await boot('DEVELOPMENT', {
      ...store,
      write: (...args) => (writes++, store.write(...args)),
    });
    app.get(
      '/keyed',
      { cache: { seconds: 60, key: [header('x-user')] } },
      async (ctx) => {
        const load = () => ctx.memo('row', () => ctx.headers.get('x-user'));
        await load();
        return { content: { row: await load() } };
      },
    );
    for (const user of ['alice', 'bob', 'alice']) {
      asserts.assertEquals(await (await get(app, '/keyed', user)).json(), {
        row: user,
      });
    }
    asserts.assertEquals(writes, 2);
  });
});

describe('rapid.cache: an invalidation while a miss is running', () => {
  it('the run it overtook stores nothing, and a later caller starts its own', async () => {
    const app = await boot();
    let db = 'old';
    let runs = 0;
    const gate = Promise.withResolvers<void>();
    app.get('/x', { cache: { seconds: 60 } }, async () => {
      const n = ++runs;
      const value = db;
      if (n === 1) await gate.promise;
      return { content: { value, n } };
    });
    const first = get(app, '/x');
    await sleep(5);
    const joined = get(app, '/x');
    await sleep(5);
    db = 'new';
    await app.invalidateCache('GET /x');
    const later = get(app, '/x');
    await sleep(5);
    gate.resolve();
    asserts.assertEquals(await (await later).json(), { value: 'new', n: 2 });
    asserts.assertEquals(await (await first).json(), { value: 'old', n: 1 });
    asserts.assertEquals((await (await joined).json()).value, 'new');
    asserts.assertEquals((await (await get(app, '/x')).json()).value, 'new');
  });

  it('old data already on its way to the store does not outlive it', async () => {
    const store = memoryStore();
    const app = await boot('PRODUCTION', {
      ...store,
      write: async (...args) => {
        await sleep(20);
        await store.write(...args);
      },
    });
    let db = 'old';
    app.get('/x', { cache: { seconds: 60 } }, () => ({
      content: { value: db },
    }));
    const first = get(app, '/x');
    await sleep(5);
    db = 'new';
    await app.invalidateCache('GET /x');
    await first;
    asserts.assertEquals(await (await get(app, '/x')).json(), { value: 'new' });
  });
});

/** The `rapid_cache_total` samples of a scrape, as `action result count`. */
const counted = (app: Application) =>
  String(app.meter!.collect('PROMETHEUS'))
    .split('\n')
    .filter((line) => line.startsWith('rapid_cache_total{'))
    .map((line) =>
      `${/action="([^"]*)"/.exec(line)![1]} ${
        /result="([^"]*)"/.exec(line)![1]
      } ${line.slice(line.lastIndexOf(' ') + 1)}`
    )
    .sort();

describe('rapid.cache: what the meter counts', () => {
  const metered = async (
    options: {
      metrics?: boolean | { cache: boolean };
      mode?: 'DEVELOPMENT' | 'PRODUCTION';
      store?: RapidCacheStore;
    } = {},
  ) => {
    const app = await Application.initialize({
      name: 'cache-metered',
      mode: options.mode ?? 'PRODUCTION',
      ...QUIET,
      server: { ...QUIET.server, metrics: options.metrics ?? true },
      ui: { prefer: 'html' },
    });
    app.auth(binding);
    app.cache(options.store ?? memoryStore());
    return app;
  };
  const ok = () => ({ content: { ok: true } });
  const hit = async (app: Application, path: string) =>
    await (await get(app, path)).body?.cancel();

  it('counts a stored reply as hit, a run that stored as miss, one that did not as uncached', async () => {
    const app = await metered();
    app.get('/a/:id:', { cache: { seconds: 60 } }, (ctx) => ({
      content: {},
      ...(ctx.params.id === 'c'
        ? { cookies: [{ name: 'k', value: 'v' }] }
        : {}),
    }));
    for (const path of ['/a/1', '/a/1', '/a/c']) await hit(app, path);
    await app.fetch(new Request('http://app/a/1', { method: 'HEAD' }));
    asserts.assertEquals(counted(app), [
      'GET /a/:id: hit 1',
      'GET /a/:id: miss 1',
      'GET /a/:id: uncached 1',
      'HEAD /a/:id: hit 1', // the label its request series has
    ]);
  });

  it('counts a run that threw, was refused in DEVELOPMENT or could not be written as uncached', async () => {
    const app = await metered({ mode: 'DEVELOPMENT' });
    app.get('/throws', { cache: { seconds: 60 } }, () => {
      throw new Error('boom');
    });
    app.get('/leaks', { cache: { seconds: 60 } }, (ctx) => ({
      content: { page: ctx.args.paging.page },
    }));
    for (const path of ['/throws', '/leaks']) await hit(app, path);
    asserts.assertEquals(counted(app), [
      'GET /leaks uncached 1',
      'GET /throws uncached 1',
    ]);
    const unwritable = await metered({
      store: {
        ...memoryStore(),
        write: () => Promise.reject(new Error('down')),
      },
    });
    unwritable.get('/w', { cache: { seconds: 60 } }, ok);
    await hit(unwritable, '/w');
    asserts.assertEquals(counted(unwritable), ['GET /w uncached 1']);
  });

  it("counts the request that waited for another one's run as a hit", async () => {
    const app = await metered();
    app.get('/slow', { cache: { seconds: 60 } }, async () => {
      await sleep(20);
      return ok();
    });
    await Promise.all([hit(app, '/slow'), hit(app, '/slow')]);
    asserts.assertEquals(counted(app), [
      'GET /slow hit 1',
      'GET /slow miss 1',
    ]);
  });

  it("counts a composed part under its own route's action", async () => {
    statsRuns = 0;
    const app = await metered();
    stats(app);
    await hit(app, '/orgs/acme');
    await hit(app, '/orgs/acme/stats');
    asserts.assertEquals(counted(app), [
      'GET /orgs/:code:/stats hit 1',
      'GET /orgs/:code:/stats miss 1',
    ]);
  });

  it('declares no rapid_cache_total series with the family off', async () => {
    const app = await metered({ metrics: { cache: false } });
    app.get('/a', { cache: { seconds: 60 } }, ok);
    await hit(app, '/a');
    await hit(app, '/a');
    const text = String(app.meter!.collect('PROMETHEUS'));
    asserts.assertStringIncludes(text, 'rapid_requests_total{');
    asserts.assertEquals(text.includes('rapid_cache_total'), false);
  });
});

describe('rapid.cache: the rapid-cache header', () => {
  const boots = async (mode: 'DEVELOPMENT' | 'PRODUCTION') => {
    const app = await Application.initialize({
      name: 'cache-header',
      mode,
      ...QUIET,
      ui: { prefer: 'html' },
    });
    app.auth(binding);
    app.cache(memoryStore());
    app.get('/a', { cache: { seconds: 60 } }, () => ({ content: {} }));
    app.get('/c', { cache: { seconds: 60 } }, () => ({
      content: {},
      cookies: [{ name: 'k', value: 'v' }],
    }));
    stats(app);
    return app;
  };
  const said = async (app: Application, paths: string[]) => {
    const seen: (string | null)[] = [];
    for (const path of paths) {
      const res = await get(app, path);
      await res.body?.cancel();
      seen.push(res.headers.get('rapid-cache'));
    }
    return seen;
  };

  it('says miss, then hit, and uncached for a reply with a cookie, in DEVELOPMENT', async () => {
    const app = await boots('DEVELOPMENT');
    asserts.assertEquals(await said(app, ['/a', '/a', '/c']), [
      'miss',
      'hit',
      'uncached',
    ]);
  });

  it('is not sent in PRODUCTION', async () => {
    const app = await boots('PRODUCTION');
    asserts.assertEquals(await said(app, ['/a', '/a', '/c']), [
      null,
      null,
      null,
    ]);
  });

  it('is not added to a page by its cached part', async () => {
    statsRuns = 0;
    const app = await boots('DEVELOPMENT');
    asserts.assertEquals(
      await said(app, ['/orgs/acme', '/orgs/acme/stats']),
      [null, 'hit'],
    );
  });
});
