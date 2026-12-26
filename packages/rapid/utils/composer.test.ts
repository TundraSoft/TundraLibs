/**
 * @fileoverview The composer: a page's parts run in-process under ONE
 * request, each judged by its own `access` for the page's caller and
 * rendered by its own template; deferred parts come back through one
 * `?parts=` fetch; the boot refuses what cannot run; the caps hold.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { inject, label } from '@tundralibs/doctor';
import { Application } from '../Application.ts';
import { auth, header, paging, param, payload, state } from '../binders/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { getSession, session } from '../middlewares/mod.ts';
import type {
  RapidApplicationOptions,
  RapidAuthBinding,
  RapidComposeSlot,
  RapidHTTPMiddleware,
} from '../types/mod.ts';
import { html, template } from '../ui/html.ts';
import { UI_RUNTIME } from '../ui/ui.ts';
import { memoryStore } from './memoryStore.ts';
import { buildOpenApi } from './buildOpenApi.ts';

const QUIET = { logger: { handlers: [] as never[] } };

/** `x-user` names the caller; `admin` sees billing, `member` does not; `broken` breaks the store. */
const HOLDS: Record<string, readonly string[]> = {
  admin: ['Org:VIEW', 'Billing:VIEW'],
  member: ['Org:VIEW'],
};
const binding: RapidAuthBinding = {
  authenticate: (ctx) => {
    if (ctx.type !== 'HTTP') return undefined;
    const user = ctx.headers.get('x-user');
    if (user === 'broken') throw new Error('session store down');
    return user === null ? undefined : { subject: user };
  },
  authorize: (ctx, access) => {
    const subject = (ctx.auth as { subject?: string } | undefined)?.subject;
    return (HOLDS[subject ?? ''] ?? []).includes(access);
  },
};

type Dash = { title: string; parts: Record<string, RapidComposeSlot> };
const DASH = template<Dash>((d) =>
  html`<h1>${d.title}</h1>${d.parts.stats?.html}${d.parts.billing?.html}${d.parts.people?.html}${d.parts.slow?.html}`
);
const STATS = template<{ code: string; total: number }>((d) =>
  html`<b>${d.code}:${d.total}</b>`
);
const SUB = template<{ plan: string }>((d) => html`<i>${d.plan}</i>`);
const PEOPLE = template<{ code: string; page: number }>((d) =>
  html`<ul data-code="${d.code}">page ${d.page}</ul>`
);

/** How many parts ran at once, at most — what `concurrency` bounds. */
let inflight = 0;
let peak = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A part that takes 20ms and counts itself in. */
const counted = async <T>(content: T): Promise<{ content: T }> => {
  inflight++;
  peak = Math.max(peak, inflight);
  await sleep(20);
  inflight--;
  return { content };
};

/** The parts, each a route of its own, then the pages made of them. */
function register(app: Application): void {
  app.get(
    '/orgs/:code:/stats',
    { bind: [param('code')], access: 'Org:VIEW', template: STATS },
    (code) => counted({ code, total: 3 }),
  )
    // This one reads the context: a part's params are its own there too.
    .get(
      '/accounts/:org:/subscription',
      { access: 'Billing:VIEW', template: SUB },
      (ctx) => counted({ plan: ctx.params['org'] === 'acme' ? 'pro' : 'none' }),
    )
    .get('/orgs/:code:/plan', () => ({ content: { tier: 1 } }))
    .post('/orgs/:code:/rename', () => ({ content: { ok: true } }))
    .get(
      '/orgs/:code:/people',
      { bind: [param('code'), paging()], access: 'Org:VIEW', template: PEOPLE },
      (code, { page }) => ({ content: { code, page } }),
    )
    .get('/orgs/:code:/slow', { template: SUB }, async () => {
      await sleep(150);
      return { content: { plan: 'late' } };
    })
    .get(
      '/orgs/:code:',
      {
        bind: [param('code')],
        access: 'Org:VIEW',
        template: DASH,
        compose: {
          stats: '/orgs/:code:/stats',
          billing: {
            route: '/accounts/:org:/subscription',
            params: { org: 'code' },
          },
          people: { route: '/orgs/:code:/people', defer: true },
          raw: '/orgs/:code:/plan',
        },
      },
      (code) => ({ content: { title: `Dash ${code}` } }),
    )
    // The page's path param under another name, mapped onto the part's.
    .get(
      '/teams/:team:',
      {
        bind: [param('team')],
        access: 'Org:VIEW',
        template: DASH,
        compose: {
          stats: { route: '/orgs/:code:/stats', params: { code: 'team' } },
        },
      },
      (team) => ({ content: { title: team } }),
    )
    // A public page with a guarded part — where an auth outage shows per part.
    .get(
      '/public/:code:',
      {
        bind: [param('code')],
        template: DASH,
        compose: { stats: '/orgs/:code:/stats' },
      },
      (code) => ({ content: { title: `Open ${code}` } }),
    );
}

async function boot(
  ui: RapidApplicationOptions['ui'] = { prefer: 'html' },
  extra: (app: Application) => void = () => {},
) {
  const app = await Application.initialize({ name: 'compose', ...QUIET, ui });
  app.auth(binding);
  extra(app);
  register(app);
  return app;
}

const get = (app: Application, path: string, user?: string) =>
  app.fetch(
    new Request(`http://app${path}`, {
      headers: user === undefined ? {} : { 'x-user': user },
    }),
  );

const bootError = async (
  app: Application,
  path: string,
  code: string,
  fragment: string,
) => {
  const error = await asserts.assertRejects(
    async () => await get(app, path, 'admin'),
    RapidError,
  );
  asserts.assertEquals(error.code, code);
  asserts.assertStringIncludes(error.message, fragment);
};

describe('rapid.compose: first paint', () => {
  it("runs the immediate parts for the page's caller, renders each through its own template, places a one-fetch loader for the deferred ones", async () => {
    const app = await boot();
    const res = await get(app, '/orgs/acme', 'admin');
    asserts.assertEquals(res.status, 200);
    asserts.assertEquals(res.headers.get('cache-control'), 'private, no-store');
    const body = await res.text();
    asserts.assertStringIncludes(body, '<h1>Dash acme</h1>');
    asserts.assertStringIncludes(
      body,
      '<div data-part="stats" data-status="200"><b>acme:3</b></div>',
    );
    asserts.assertStringIncludes(
      body,
      '<div data-part="billing" data-status="200"><i>pro</i></div>',
    );
    asserts.assertStringIncludes(
      body,
      '<div data-part="people" data-status="202" data-action="/orgs/acme?parts=people" data-load data-compose aria-busy="true"></div>',
    );
  });

  it('a part the caller may not reach is its 403 fragment — never its content; the page still renders', async () => {
    const app = await boot();
    const body = await (await get(app, '/orgs/acme', 'member')).text();
    asserts.assertStringIncludes(body, '<b>acme:3</b>');
    asserts.assertStringIncludes(
      body,
      '<div data-part="billing" data-status="403">',
    );
    asserts.assertStringIncludes(body, 'Access denied');
    asserts.assertEquals(body.includes('pro'), false);
    // The page's own access gates everything first.
    asserts.assertEquals((await get(app, '/orgs/acme')).status, 401);
  });

  it('a part error tells its template it is a part: data.part is the slot name, and the default page renders a notice, not a page', async () => {
    const plain = await boot();
    const body = await (await get(plain, '/orgs/acme', 'member')).text();
    const billing = body.slice(body.indexOf('<div data-part="billing"'));
    asserts.assertStringIncludes(billing, 'class="rapid-error" role="status"');
    asserts.assertEquals(billing.includes('<h1'), false);

    const seen: unknown[] = [];
    const custom = await boot({
      prefer: 'html',
      errorTemplates: {
        default: template<Record<string, unknown>>((e) => {
          seen.push(e.part);
          return html`<em>${e.status}</em>`;
        }),
      },
    });
    await (await get(custom, '/orgs/acme', 'member')).body?.cancel();
    asserts.assertEquals(seen, ['billing']);
  });

  it('the JSON face carries the data envelopes: content for a reachable part, the error envelope for a denied one, 202 for a deferred one', async () => {
    const app = await boot({ prefer: 'json' });
    const body = await (await get(app, '/orgs/acme', 'member')).json() as Dash;
    asserts.assertEquals(body.parts.stats, {
      status: 200,
      content: { code: 'acme', total: 3 },
    });
    asserts.assertEquals(body.parts.raw, { status: 200, content: { tier: 1 } });
    asserts.assertEquals(body.parts.people, { status: 202, deferred: true });
    asserts.assertEquals(body.parts.billing!.status, 403);
    asserts.assertEquals(
      (body.parts.billing!.content as { code: string }).code,
      'RAPID_ACCESS_DENIED',
    );
    asserts.assertEquals(
      'plan' in (body.parts.billing!.content as object),
      false,
    );
  });

  it('params: { target: pageParam } feeds a part from a differently named path param', async () => {
    const app = await boot();
    const body = await (await get(app, '/teams/t-1', 'admin')).text();
    asserts.assertStringIncludes(body, '<b>t-1:3</b>');
  });

  it('an auth outage: a public page serves, its guarded part answers 503', async () => {
    const app = await boot();
    const res = await get(app, '/public/acme', 'broken');
    asserts.assertEquals(res.status, 200);
    asserts.assertStringIncludes(
      await res.text(),
      '<div data-part="stats" data-status="503">',
    );
  });

  it('a composed handler must reply with object content; a redirect passes through untouched', async () => {
    const app = await boot(undefined, (a) => {
      a.get(
        '/bad/:code:',
        { compose: { stats: '/orgs/:code:/stats' } },
        () => ({ content: 'text' }),
      );
      a.get(
        '/go/:code:',
        { compose: { stats: '/orgs/:code:/stats' } },
        (ctx) => ctx.redirect('/orgs/acme'),
      );
    });
    asserts.assertEquals((await get(app, '/bad/acme', 'admin')).status, 500);
    const res = await get(app, '/go/acme', 'admin');
    asserts.assertEquals(res.status, 302);
    asserts.assertEquals(res.headers.get('location'), '/orgs/acme');
  });
});

describe('rapid.compose: the follow-up fetch', () => {
  it('?parts=a,b answers exactly those wrappers, in declaration order, as a no-store fragment; a non-deferred part may be asked for too', async () => {
    const app = await boot();
    const res = await get(app, '/orgs/acme?parts=people,stats&page=2', 'admin');
    asserts.assertEquals(res.status, 200);
    asserts.assertStringIncludes(res.headers.get('content-type')!, 'text/html');
    asserts.assertEquals(res.headers.get('cache-control'), 'private, no-store');
    asserts.assertEquals(
      await res.text(),
      '<div data-part="stats" data-status="200"><b>acme:3</b></div>' +
        '<div data-part="people" data-status="200"><ul data-code="acme">page 2</ul></div>',
    );
    // The page's access gates the fetch too.
    asserts.assertEquals(
      (await get(app, '/orgs/acme?parts=people')).status,
      401,
    );
  });

  it('a selection outside the declared set is a 400 naming why', async () => {
    const app = await boot({ prefer: 'json' }); // errors as JSON envelopes
    const reason = async (query: string) => {
      const res = await get(app, `/orgs/acme?${query}`, 'admin');
      asserts.assertEquals(res.status, 400);
      const body = await res.json() as {
        code: string;
        details: { reason: string };
      };
      asserts.assertEquals(body.code, 'RAPID_COMPOSE_PARTS');
      return body.details.reason;
    };
    asserts.assertEquals(await reason('parts=nope'), 'unknown');
    asserts.assertEquals(await reason('parts=people,people'), 'repeated');
    asserts.assertEquals(await reason('parts='), 'empty');
    asserts.assertEquals(
      await reason('parts=people&parts=stats'),
      'repeated-query',
    );
    // Markup is what the fetch delivers — an untemplated part has none.
    asserts.assertEquals(await reason('parts=raw'), 'untemplated');
  });

  it('on the api surface the fetch is JSON data, untemplated parts included', async () => {
    const app = await Application.initialize({
      name: 'compose-api',
      ...QUIET,
      server: { api: { prefix: '/api' } },
      ui: { prefer: 'html' },
    });
    app.auth(binding);
    register(app);
    const body =
      await (await get(app, '/api/orgs/acme?parts=raw,stats', 'admin'))
        .json() as { parts: Record<string, RapidComposeSlot> };
    asserts.assertEquals(body.parts.raw, { status: 200, content: { tier: 1 } });
    asserts.assertEquals(body.parts.stats!.content, { code: 'acme', total: 3 });
  });
});

describe('rapid.compose: a uiOnly part', () => {
  let ran = 0;
  const start = async () => {
    const app = await Application.initialize({
      name: 'compose-ui-only',
      ...QUIET,
      server: { api: { prefix: '/api' } },
      ui: { prefer: 'html' },
    });
    const Secret = template<{ v: string }>((d) => html`<b>${d.v}</b>`);
    const tile = () => {
      ran++;
      return { content: { v: 'UI-ONLY-DATA' } };
    };
    app.get('/tile', { uiOnly: true, template: Secret }, tile);
    app.get('/page', {
      template: DASH,
      compose: { stats: '/tile', billing: { route: '/tile', defer: true } },
    }, () => ({ content: { title: 'page' } }));
    return app;
  };

  it('is a 404 slot on the api surface, as asked directly, and does not run', async () => {
    const app = await start();
    const direct = await get(app, '/api/tile');
    asserts.assertEquals(direct.status, 404);
    const { code, message } = await direct.json();
    ran = 0;
    // First paint, then the follow-up fetch.
    for (const path of ['/api/page', '/api/page?parts=stats,billing']) {
      const res = await get(app, path);
      asserts.assertEquals(res.status, 200);
      const { parts } = await res.json() as {
        parts: Record<string, RapidComposeSlot>;
      };
      const slot = {
        status: 404,
        content: { code, message, requestId: res.headers.get('x-request-id') },
      };
      asserts.assertEquals(parts, { stats: slot, billing: slot });
    }
    asserts.assertEquals(ran, 0);
  });

  it('is served as before on the ui surface, deferred too', async () => {
    const app = await start();
    const page = await (await get(app, '/page')).text();
    asserts.assertStringIncludes(page, '<b>UI-ONLY-DATA</b>');
    asserts.assertStringIncludes(page, 'data-action="/page?parts=billing"');
    asserts.assertStringIncludes(
      await (await get(app, '/page?parts=billing')).text(),
      '<b>UI-ONLY-DATA</b>',
    );
  });
});

describe('rapid.compose: caps', () => {
  it('a part past ui.compose.timeout is a 504 wrapper carrying ONE retry loader; the retry itself carries none', async () => {
    const app = await boot(
      { prefer: 'html', compose: { timeout: 0.05 } },
      (a) => {
        a.get(
          '/late/:code:',
          { template: DASH, compose: { slow: '/orgs/:code:/slow' } },
          () => ({ content: { title: 'late' } }),
        );
      },
    );
    const first = await (await get(app, '/late/acme', 'admin')).text();
    asserts.assertStringIncludes(
      first,
      '<div data-part="slow" data-status="504" data-action="/late/acme?parts=slow&amp;retry=1" data-load data-compose aria-busy="true">',
    );
    const retry =
      await (await get(app, '/late/acme?parts=slow&retry=1', 'admin'))
        .text();
    asserts.assertStringIncludes(
      retry,
      '<div data-part="slow" data-status="504">',
    );
    asserts.assertEquals(retry.includes('data-load'), false);
  });

  it('ui.compose.concurrency bounds how many parts run at once', async () => {
    peak = 0;
    const serial = await boot({ prefer: 'html', compose: { concurrency: 1 } });
    await get(serial, '/orgs/acme', 'admin');
    asserts.assertEquals(peak, 1);
    peak = 0;
    const parallel = await boot();
    await get(parallel, '/orgs/acme', 'admin');
    asserts.assertEquals(peak, 2);
  });

  it('ui.compose is validated: positive integers and a positive timeout', async () => {
    await asserts.assertRejects(
      () =>
        Application.initialize({
          name: 'bad-caps',
          ...QUIET,
          ui: { compose: { maxParts: 0 } },
        }),
      RapidError,
      'ui: compose takes',
    );
    const app = await Application.initialize({
      name: 'caps',
      ...QUIET,
      ui: { compose: { timeout: 1 } },
    });
    asserts.assertEquals(app.composeLimits, {
      maxParts: 5,
      concurrency: 4,
      timeout: 1,
    });
  });
});

describe('rapid.compose: the boot refuses what cannot run', () => {
  it('a path no route has', async () => {
    const app = await boot(undefined, (a) => {
      a.get('/p/:code:', { compose: { x: '/orgs/:code:/nope' } }, () => ({
        content: {},
      }));
    });
    await bootError(
      app,
      '/p/acme',
      'RAPID_COMPOSE_UNKNOWN_ROUTE',
      'no GET route has that path',
    );
  });

  it('a mutating target, an unsatisfiable param, a params key the part does not have, a page as a part, a part with a body, a deferred part without a template, too many parts', async () => {
    const page = () => ({ content: {} });
    const cases: [string, Record<string, unknown>, string][] = [
      ['/m/:code:', { x: '/orgs/:code:/rename' }, 'served by POST'],
      ['/u', { x: '/orgs/:code:/stats' }, "needs param 'code'"],
      ['/k/:code:', {
        x: { route: '/orgs/:code:/stats', params: { nope: 'code' } },
      }, "maps param 'nope'"],
      [
        '/d/:code:',
        { x: { route: '/orgs/:code:/plan', defer: true } },
        'has no template',
      ],
      ['/n/:code:', { x: '/orgs/:code:' }, 'itself a composed page'],
      ['/b', { x: '/body' }, 'binds the request payload'],
    ];
    for (const [path, compose, fragment] of cases) {
      const app = await boot(undefined, (a) => {
        a.get('/body', { bind: [payload()] }, page);
        a.get(path, { compose: compose as never }, page);
      });
      await bootError(
        app,
        path.replace(':code:', 'acme'),
        'RAPID_CONFIG',
        fragment,
      );
    }
    const capped = await boot({ compose: { maxParts: 1 } }, (a) => {
      a.get('/c/:code:', {
        compose: { a: '/orgs/:code:/stats', b: '/orgs/:code:/stats' },
      }, page);
    });
    await bootError(
      capped,
      '/c/acme',
      'RAPID_CONFIG',
      'declares 2 parts; ui.compose.maxParts is 1',
    );
  });

  it('compose on a non-GET route, or a malformed declaration, is refused at registration', async () => {
    const app = await Application.initialize({ name: 'shape', ...QUIET });
    asserts.assertThrows(
      () => app.post('/x', { compose: { a: '/a' } }, () => ({ content: {} })),
      RapidError,
      'compose is for GET routes',
    );
    asserts.assertThrows(
      () =>
        app.get('/x', { compose: { a: 42 } as never }, () => ({ content: {} })),
      RapidError,
      'compose maps slot names',
    );
  });
});

describe('rapid.compose: what the contract publishes', () => {
  it('OpenAPI carries x-compose per slot, and the client runtime knows the loader', async () => {
    const app = await boot();
    const doc = buildOpenApi(app.routes, {}) as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    asserts.assertEquals(doc.paths['/orgs/{code}']!['get']!['x-compose'], {
      stats: { route: '/orgs/:code:/stats' },
      billing: { route: '/accounts/:org:/subscription' },
      people: { route: '/orgs/:code:/people', defer: true },
      raw: { route: '/orgs/:code:/plan' },
    });
    asserts.assertStringIncludes(UI_RUNTIME, 'dataset.compose');
    asserts.assertStringIncludes(UI_RUNTIME, '[data-part="');
  });
});

describe('rapid.compose — part state', () => {
  /** A per-request loader the page's middleware builds once. */
  type Loader = { reads: string[] };
  const loaderOf = (value: unknown): Loader => value as Loader;
  const TILE = template<{ seen: number }>((d) => html`<p>${d.seen}</p>`);
  const BOARD = template<{ parts: Record<string, RapidComposeSlot> }>((d) =>
    html`${d.parts.a?.html}${d.parts.b?.html}`
  );

  it('every part sees the SAME objects the page put in ctx.state — one loader per request, shared by its tiles', async () => {
    const loaders: Loader[] = [];
    const app = await Application.initialize({
      name: 'compose-state',
      ...QUIET,
      ui: { prefer: 'html' },
    });
    app.use((ctx, next) => {
      const loader: Loader = { reads: [] };
      loaders.push(loader);
      ctx.state.loader = loader;
      return next();
    });
    for (const name of ['a', 'b']) {
      app.get(
        `/tiles/${name}`,
        { bind: [state('loader', loaderOf)], template: TILE },
        (loader) => {
          loader.reads.push(name);
          return { content: { seen: loader.reads.length } };
        },
      );
    }
    app.get('/board', {
      template: BOARD,
      compose: { a: '/tiles/a', b: '/tiles/b' },
    }, () => ({ content: {} }));
    const res = await get(app, '/board');
    asserts.assertEquals(res.status, 200);
    await res.body?.cancel();
    asserts.assertEquals(loaders.length, 1);
    asserts.assertEquals([...loaders[0]!.reads].sort(), ['a', 'b']);
  });

  /** A page over one route twice, its middleware storing the org it is for. */
  const twice = async (
    options: Partial<RapidApplicationOptions> = {},
    defaults: Record<string, unknown> = {},
  ) => {
    const app = await Application.initialize({
      name: 'compose-own-state',
      ...QUIET,
      mode: 'PRODUCTION',
      server: { requireResponse: false },
      ...options,
    }, defaults);
    app.cache(memoryStore());
    const load: RapidHTTPMiddleware = async (ctx, next) => {
      ctx.state.org = ctx.params['code'];
      await sleep(5); // the sibling writes its own meanwhile
      if (ctx.state.org === 'shut') {
        ctx.response = { status: 403, content: { message: 'no' } };
        return;
      }
      await next();
    };
    const show = (ctx: { state: Record<string, unknown> }) => ({
      content: { org: ctx.state.org, app: ctx.state.app },
    });
    app.get('/plain/:code:', load, show);
    app.get(
      '/cached/:code:',
      { cache: { seconds: 60, key: [state('org')] } },
      load,
      show,
    );
    for (const kind of ['plain', 'cached']) {
      const route = `/${kind}/:code:`;
      app.get(`/page/${kind}/:l:/:r:`, {
        compose: {
          l: { route, params: { code: 'l' } },
          r: { route, params: { code: 'r' } },
        },
      }, () => ({ content: {} }));
    }
    return app;
  };
  const partsOf = async (app: Application, path: string) =>
    (await (await get(app, path)).json()).parts as Record<
      string,
      { status: number; content: unknown }
    >;

  for (const stateMode of ['CLONE', 'PROTOTYPE', 'SHARE'] as const) {
    it(`${stateMode}: each part keeps the keys it sets, over the app's and the page's`, async () => {
      const app = await twice({ stateMode }, { app: 'default' });
      let after: unknown;
      app.use(async (ctx, next) => {
        ctx.state.org = 'page';
        await next();
        after = ctx.state.org;
      });
      asserts.assertEquals(await partsOf(app, '/page/plain/a/b'), {
        l: { status: 200, content: { org: 'a', app: 'default' } },
        r: { status: 200, content: { org: 'b', app: 'default' } },
      });
      asserts.assertEquals(after, 'page');
    });
  }

  it('a middleware that judges on state refuses its own part, whatever a sibling stored', async () => {
    const parts = await partsOf(await twice(), '/page/plain/shut/open');
    asserts.assertEquals(parts['l'], {
      status: 403,
      content: { message: 'no' },
    });
    asserts.assertEquals(parts['r']!.status, 200);
  });

  it('a cached part is keyed on its own state, so a direct visit gets its own data', async () => {
    const app = await twice();
    const parts = await partsOf(app, '/page/cached/a/b');
    asserts.assertEquals(parts['l']!.content, { org: 'a' });
    for (const org of ['a', 'b']) {
      asserts.assertEquals(
        await (await get(app, `/cached/${org}`)).json(),
        { org },
      );
    }
  });

  it('a cached part that reads a key the page or the part set, without keying it, is refused', async () => {
    const app = await Application.initialize({
      name: 'compose-unkeyed',
      ...QUIET,
      mode: 'DEVELOPMENT',
      server: { requireResponse: false },
    });
    app.cache(memoryStore());
    app.use((ctx, next) => {
      ctx.state.page = 'p';
      return next();
    });
    const set: RapidHTTPMiddleware = (ctx, next) => {
      ctx.state.part = 'q';
      return next();
    };
    for (const key of ['page', 'part']) {
      app.get(`/${key}`, { cache: { seconds: 60 } }, set, (ctx) => ({
        content: { value: ctx.state[key] },
      }));
    }
    app.get('/both', { compose: { page: '/page', part: '/part' } }, () => ({
      content: {},
    }));
    const parts = await partsOf(app, '/both');
    for (const key of ['page', 'part']) {
      asserts.assertEquals(parts[key]!.status, 500);
      asserts.assertStringIncludes(
        (parts[key]!.content as { message: string }).message,
        `state('${key}')`,
      );
    }
  });

  it("a part reuses the page's memo; what it memoises itself no sibling sees", async () => {
    const app = await twice();
    let loads = 0;
    app.use(async (ctx, next) => {
      await ctx.memo('page', () => ++loads);
      await next();
    });
    app.get('/memo/:code:', async (ctx) => ({
      content: {
        page: await ctx.memo('page', () => ++loads),
        own: await ctx.memo('own', () => ctx.params['code']!),
        again: await ctx.memo('own', () => 'reloaded'),
      },
    }));
    const route = '/memo/:code:';
    app.get('/page/memo/:l:/:r:', {
      compose: {
        l: { route, params: { code: 'l' } },
        r: { route, params: { code: 'r' } },
      },
    }, () => ({ content: {} }));
    asserts.assertEquals(await partsOf(app, '/page/memo/a/b'), {
      l: { status: 200, content: { page: 1, own: 'a', again: 'a' } },
      r: { status: 200, content: { page: 1, own: 'b', again: 'b' } },
    });
    asserts.assertEquals(loads, 1);
  });
});

describe('rapid.compose — the handler chooses its parts', () => {
  /** A page whose handler names the parts it draws from `x-pick`. */
  const PICK = {
    stats: '/orgs/:code:/stats',
    billing: { route: '/accounts/:org:/subscription', params: { org: 'code' } },
    people: { route: '/orgs/:code:/people', defer: true },
    slow: { route: '/orgs/:code:/slow', defer: true },
  };
  const picking = (app: Application) =>
    app.get('/pick/:code:', {
      access: 'Org:VIEW',
      template: DASH,
      compose: PICK,
    }, (ctx) => {
      const pick = ctx.headers.get('x-pick');
      return {
        content: { title: 'pick' },
        ...(pick === null
          ? {}
          : { compose: pick === '' ? [] : pick.split(',') }),
      };
    });
  const fetchAs = (app: Application, path: string, pick?: string) =>
    app.fetch(
      new Request(`http://app${path}`, {
        headers: {
          'x-user': 'admin',
          ...(pick === undefined ? {} : { 'x-pick': pick }),
        },
      }),
    );

  it('a part left out runs nothing and gets no slot; only the chosen deferred parts reach the follow-up URL', async () => {
    const app = await boot({ prefer: 'html' }, picking);
    const only = await (await fetchAs(app, '/pick/acme', 'stats')).text();
    asserts.assertStringIncludes(only, '<b>acme:3</b>');
    for (const absent of ['billing', 'people', 'slow']) {
      asserts.assertEquals(only.includes(`data-part="${absent}"`), false);
    }
    asserts.assertEquals(only.includes('data-compose'), false);

    const some = await (await fetchAs(app, '/pick/acme', 'stats,people'))
      .text();
    asserts.assertStringIncludes(some, 'parts=people"');
    asserts.assertEquals(some.includes('slow'), false);

    // Without a choice, every declared part is drawn, as before.
    const all = await (await fetchAs(app, '/pick/acme')).text();
    asserts.assertStringIncludes(all, 'data-part="billing"');
    asserts.assertStringIncludes(all, 'parts=people%2Cslow');
  });

  it('choosing none composes nothing: the reply is the plain resource, with no parts key', async () => {
    const app = await boot({ prefer: 'json' }, picking);
    asserts.assertEquals(await (await fetchAs(app, '/pick/acme', '')).json(), {
      title: 'pick',
    });
    // Choosing some still attaches them.
    asserts.assertEquals(
      Object.keys(
        (await (await fetchAs(app, '/pick/acme', 'stats')).json()).parts,
      ),
      ['stats'],
    );
  });

  it('a choice only narrows: an undeclared name is RAPID_RESPONSE_INVALID, and ?parts= stays judged part by part', async () => {
    const app = await boot({ prefer: 'html' }, picking);
    const bad = await fetchAs(app, '/pick/acme', 'stats,admin');
    asserts.assertEquals(bad.status, 500);
    asserts.assertStringIncludes(await bad.text(), 'RAPID_RESPONSE_INVALID');
    // The follow-up fetch runs no handler: a part the page did not choose
    // still answers, under its own access.
    const fetched = await app.fetch(
      new Request('http://app/pick/acme?parts=billing', {
        headers: { 'x-user': 'member' },
      }),
    );
    asserts.assertStringIncludes(
      await fetched.text(),
      '<div data-part="billing" data-status="403">',
    );
  });

  it("a cached page keeps its handler's choice on a hit", async () => {
    let calls = 0;
    const app = await boot({ prefer: 'html' }, (a) => {
      a.cache(memoryStore());
      a.get('/kept/:code:', {
        template: DASH,
        compose: PICK,
        cache: { seconds: 60 },
      }, () => {
        calls++;
        return { content: { title: 'kept' }, compose: ['stats'] };
      });
    });
    for (let i = 0; i < 2; i++) {
      const body = await (await fetchAs(app, '/kept/acme')).text();
      asserts.assertEquals(
        body.includes('data-part="billing"'),
        false,
        `request ${i}`,
      );
    }
    asserts.assertEquals(calls, 1);
  });

  it('a refused part is a warn naming the part — never an error line with a stack', async () => {
    const app = await boot();
    const lines: {
      level: string;
      msg: string;
      meta: Record<string, unknown>;
    }[] = [];
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      (app.log as unknown as Record<string, unknown>)[level] = (
        msg: string,
        meta: Record<string, unknown> = {},
      ) => lines.push({ level, msg, meta });
    }
    await (await get(app, '/orgs/acme', 'member')).body?.cancel();
    asserts.assertEquals(lines.filter((l) => l.level === 'error'), []);
    const refusal = lines.find((l) =>
      l.level === 'warn' && l.msg.includes("compose part 'billing'")
    );
    asserts.assertEquals(refusal?.meta['code'], 'RAPID_ACCESS_DENIED');
    asserts.assertEquals('stack' in (refusal?.meta ?? {}), false);
  });
});

describe('rapid.compose — a part is its route', () => {
  const json = async (app: Application, path: string, user?: string) =>
    await (await get(app, path, user)).json() as {
      parts: Record<string, { status: number; content: unknown }>;
    };
  const start = () =>
    Application.initialize({
      name: 'compose-route',
      ...QUIET,
      mode: 'PRODUCTION',
      server: { requireResponse: false },
    });
  const page = () => ({ content: {} });

  it('runs its own middleware, in its own context, and leaves the page reply alone', async () => {
    const app = await start();
    const seen: unknown[] = [];
    app.get('/tile/:id:', async (ctx, next) => {
      seen.push([ctx.action, ctx.path, ctx.params, ctx.url]);
      ctx.setHeader('x-tile', 'yes');
      if (ctx.params['id'] === 'shut') {
        ctx.response = { status: 429, content: { message: 'slow down' } };
        return;
      }
      await next();
    }, (ctx) => {
      ctx.setCookie('tile', '1');
      ctx.response = { status: 203, content: { id: ctx.params['id']! } };
    });
    app.get('/page/:id:', { compose: { tile: '/tile/:id:' } }, page);
    const res = await get(app, '/page/a%20b');
    asserts.assertEquals(res.status, 200);
    asserts.assertEquals(res.headers.get('x-tile'), null);
    asserts.assertEquals(res.headers.get('set-cookie'), null);
    asserts.assertEquals((await res.json()).parts.tile, {
      status: 203,
      content: { id: 'a b' },
    });
    asserts.assertEquals(seen, [[
      'GET /tile/:id:',
      '/tile/a%20b',
      { id: 'a b' },
      'http://app/page/a%20b',
    ]]);
    asserts.assertEquals((await json(app, '/page/shut')).parts['tile'], {
      status: 429,
      content: { message: 'slow down' },
    });
  });

  it('shares one cache entry with a direct visit, and an uncovered read is still caught', async () => {
    const app = await start();
    app.cache(memoryStore());
    app.auth(binding);
    app.use(session({ secure: false }));
    let calls = 0;
    app.option('secret');
    app.get('/tile/:id:', { cache: { seconds: 60 } }, (ctx) => ({
      content: { id: ctx.params['id']!, calls: ++calls },
    }));
    app.get('/mine', { cache: { seconds: 60 } }, (ctx) => ({
      content: { user: (ctx.auth as { subject: string }).subject },
    }));
    app.get('/page/:org:', {
      compose: {
        tile: { route: '/tile/:id:', params: { id: 'org' } },
        mine: '/mine',
      },
    }, page);
    const first = await json(app, '/page/a', 'admin');
    asserts.assertEquals(first.parts['tile']!.content, { id: 'a', calls: 1 });
    asserts.assertEquals(
      await (await get(app, '/tile/a', 'admin')).json(),
      { id: 'a', calls: 1 },
    );
    asserts.assertEquals(first.parts['mine']!.content, { user: 'admin' });
    const second = await json(app, '/page/a', 'member');
    asserts.assertEquals(second.parts['mine']!.content, { user: 'member' });
  });

  it('is found in the version of its page, then unversioned', async () => {
    const app = await start();
    const say = (word: string) => () => ({ content: { word } });
    app.get('/tile', { version: 'v1' }, say('one'))
      .get('/tile', { version: 'v2' }, say('two'))
      .get('/plain', say('plain'));
    for (const version of ['v1', 'v2']) {
      app.get('/page', {
        version,
        compose: { tile: '/tile', plain: '/plain' },
      }, page);
    }
    const res = await app.fetch(
      new Request('http://app/page', { headers: { 'x-api-version': 'v2' } }),
    );
    asserts.assertEquals((await res.json()).parts, {
      tile: { status: 200, content: { word: 'two' } },
      plain: { status: 200, content: { word: 'plain' } },
    });
  });

  it('a part that answers bytes is refused', async () => {
    const app = await start();
    app.get('/file', () => ({ content: new Uint8Array(3) }));
    app.get('/page', { compose: { file: '/file' } }, page);
    asserts.assertEquals((await json(app, '/page')).parts['file']!.status, 500);
  });
});

describe('rapid.compose — a part that throws, in PRODUCTION', () => {
  const start = async () => {
    const app = await Application.initialize({
      name: 'compose-throws',
      ...QUIET,
      mode: 'PRODUCTION',
      server: { requireResponse: false },
      ui: {
        prefer: 'html',
        // Shows everything the part's error carries.
        errorTemplates: {
          default: template<Record<string, unknown>>((e) =>
            html`<pre>${
              Object.keys(e).sort().join()
            }|${e.message}|${e.requestId}</pre>`
          ),
        },
      },
    });
    app.get('/tile', { template: STATS }, () => {
      throw new Error('relation "tenants" does not exist');
    });
    app.get('/page', { template: DASH, compose: { stats: '/tile' } }, () => ({
      content: { title: 'page' },
    }));
    app.get('/data', { compose: { stats: '/tile' } }, () => ({ content: {} }));
    return app;
  };

  it('shows the generic message and the request id, and nothing internal', async () => {
    const app = await start();
    const data = await get(app, '/data');
    asserts.assertEquals((await data.json()).parts.stats, {
      status: 500,
      content: {
        code: 'RAPID_UNHANDLED',
        message: 'Internal server error',
        requestId: data.headers.get('x-request-id'),
      },
    });
    const page = await get(app, '/page');
    asserts.assertEquals(
      await page.text().then((t) => t.match(/<pre>(.*?)<\/pre>/)?.[1]),
      `code,message,mode,part,requestId,status|Internal server error|${
        page.headers.get('x-request-id')
      }`,
    );
  });

  it('logs it as an error, with the message and the stack', async () => {
    const app = await start();
    const lines: [string, string, Record<string, unknown>][] = [];
    for (const level of ['warn', 'error'] as const) {
      (app.log as unknown as Record<string, unknown>)[level] = (
        msg: string,
        meta: Record<string, unknown> = {},
      ) => lines.push([level, msg, meta]);
    }
    await get(app, '/data');
    const about = lines.filter(([, msg]) => msg.includes("part 'stats'"));
    asserts.assertEquals(about.map(([level]) => level), ['error']);
    const [, , meta] = about[0]!;
    asserts.assertEquals(meta['message'], 'relation "tenants" does not exist');
    asserts.assertEquals(typeof meta['stack'], 'string');
  });
});

describe('rapid.compose — what a part and its loader come out as', () => {
  const start = (options: Partial<RapidApplicationOptions> = {}) =>
    Application.initialize({
      name: 'compose-parts',
      ...QUIET,
      mode: 'PRODUCTION',
      ...options,
      server: { requireResponse: false, ...options.server },
    });
  const page = () => ({ content: {} });
  const parts = async (app: Application, path: string) =>
    (await (await get(app, path)).json() as {
      parts: Record<string, RapidComposeSlot>;
    }).parts;

  it('a part its own middleware refused is an error notice, not its template around the refusal', async () => {
    const app = await start({ ui: { prefer: 'html' } });
    app.get('/tile', { template: STATS }, (ctx) => {
      ctx.response = { status: 429, content: { message: 'slow down' } };
      return Promise.resolve();
    }, () => ({ content: { code: 'a', total: 1 } }));
    app.get('/page', { template: DASH, compose: { stats: '/tile' } }, page);
    const body = await (await get(app, '/page')).text();
    asserts.assertStringIncludes(body, 'data-part="stats" data-status="429"');
    asserts.assertStringIncludes(body, 'class="rapid-error"');
    asserts.assertStringIncludes(body, 'slow down');
    asserts.assertEquals(body.includes('<b>'), false);
  });

  it("the loader URL keeps the page's query, without a retry marker", async () => {
    const app = await boot();
    for (const query of ['?tab=a&page=2', '?tab=a&retry=1&page=2']) {
      asserts.assertStringIncludes(
        await (await get(app, `/orgs/acme${query}`, 'admin')).text(),
        'data-action="/orgs/acme?tab=a&amp;page=2&amp;parts=people"',
      );
    }
  });

  it('?parts= takes a list with spaces', async () => {
    const app = await boot();
    const res = await get(app, '/orgs/acme?parts=people,%20stats', 'admin');
    asserts.assertEquals(res.status, 200);
    const body = await res.text();
    asserts.assertStringIncludes(body, 'data-part="people"');
    asserts.assertStringIncludes(body, 'data-part="stats"');
  });

  it("a part missing in the page's version is found in versioning.default, before an unversioned one", async () => {
    const app = await start({ server: { versioning: { default: 'v1' } } });
    app.get('/tile', () => ({ content: { from: 'unversioned' } }))
      .get('/tile', { version: 'v1' }, () => ({ content: { from: 'v1' } }))
      .get('/page', { version: 'v2', compose: { tile: '/tile' } }, page);
    const res = await app.fetch(
      new Request('http://app/page', { headers: { 'x-api-version': 'v2' } }),
    );
    asserts.assertEquals((await res.json()).parts.tile.content, { from: 'v1' });
  });

  it('a page may have exactly maxParts parts', async () => {
    const app = await start({ ui: { compose: { maxParts: 2 } } });
    app.get('/tile', () => ({ content: { ok: true } }));
    app.get('/page', { compose: { a: '/tile', b: '/tile' } }, page);
    asserts.assertEquals(Object.keys(await parts(app, '/page')), ['a', 'b']);
  });

  it('the caps default to 5 parts, 4 at once, 2 seconds each', async () => {
    asserts.assertEquals((await start()).composeLimits, {
      maxParts: 5,
      concurrency: 4,
      timeout: 2,
    });
  });

  it("a part's paging reaches its template", async () => {
    const app = await start({ ui: { prefer: 'html' } });
    const Pager = template((_, view) => html`<i>of ${view.paging?.total}</i>`);
    app.get('/tile', { template: Pager }, () => ({
      content: [],
      paging: { total: 137 },
    }));
    app.get('/page', { template: DASH, compose: { stats: '/tile' } }, page);
    asserts.assertStringIncludes(
      await (await get(app, '/page')).text(),
      '<i>of 137</i>',
    );
  });

  it("inject() in a part resolves from the app's container", async () => {
    const app = await start();
    const WORD = label<{ word: string }>('ComposePartWord');
    app.container.stock(WORD, { word: 'ours' });
    app.get('/tile', async () => {
      await Promise.resolve();
      return { content: { word: inject(WORD).word } };
    });
    app.get('/page', { compose: { tile: '/tile' } }, page);
    asserts.assertEquals((await parts(app, '/page'))['tile'], {
      status: 200,
      content: { word: 'ours' },
    });
  });

  it('a part that answers a stream is refused', async () => {
    const app = await start();
    app.get('/tile', () => ({ content: new Blob(['rows']).stream() }));
    app.get('/page', { compose: { tile: '/tile' } }, page);
    const { status, content } = (await parts(app, '/page'))['tile']!;
    asserts.assertEquals(
      [status, (content as { code: string }).code],
      [500, 'RAPID_RESPONSE_INVALID'],
    );
  });

  it("a part whose template throws is that part's 500 tile, logged, in a 200 page", async () => {
    const app = await start({ ui: { prefer: 'html' } });
    const Rows = template<{ rows: string[] }>((d) => html`${d.rows.join()}`);
    app.get('/tile', { template: Rows }, () => ({ content: { rows: ['a'] } }));
    app.get('/bad', { template: Rows }, () => ({ content: {} }));
    app.get('/none', { template: Rows }, () => {});
    app.get('/page', {
      template: DASH,
      compose: { stats: '/bad', billing: '/none', people: '/tile' },
    }, () => ({ content: { title: 'page' } }));
    const logged: unknown[] = [];
    (app.log as unknown as Record<string, unknown>)['error'] = (msg: string) =>
      logged.push(msg);
    for (const path of ['/page', '/page?parts=stats,billing,people']) {
      const res = await get(app, path);
      const body = await res.text();
      asserts.assertEquals(res.status, 200);
      asserts.assertStringIncludes(body, 'data-part="stats" data-status="500"');
      asserts.assertStringIncludes(
        body,
        'data-part="billing" data-status="500"',
      );
      asserts.assertStringIncludes(
        body,
        '<div data-part="people" data-status="200">a</div>',
      );
      asserts.assertEquals(logged.splice(0).length, 2);
    }
  });

  it("the page's own template throwing is still the page's 500", async () => {
    const app = await start({ ui: { prefer: 'html' } });
    app.get('/tile', () => ({ content: {} }));
    const Broken = template<{ rows: string[] }>((d) => html`${d.rows.join()}`);
    app.get('/page', { template: Broken, compose: { tile: '/tile' } }, page);
    asserts.assertEquals((await get(app, '/page')).status, 500);
  });

  it('a part that answers a stream has it cancelled', async () => {
    const app = await start();
    let cancelled = false;
    app.get('/tile', () => ({
      content: new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    }));
    app.get('/page', { compose: { tile: '/tile' } }, page);
    asserts.assertEquals((await parts(app, '/page'))['tile']!.status, 500);
    asserts.assertEquals(cancelled, true);
  });

  it('a response set on the context wins over the returned reply, in a part as on a direct visit', async () => {
    const app = await start();
    app.get('/tile', (ctx) => {
      ctx.response = { content: { from: 'context' } };
      return { content: { from: 'return' } };
    });
    app.get('/page', { compose: { tile: '/tile' } }, page);
    asserts.assertEquals(await (await get(app, '/tile')).json(), {
      from: 'context',
    });
    asserts.assertEquals((await parts(app, '/page'))['tile']!.content, {
      from: 'context',
    });
  });
});
