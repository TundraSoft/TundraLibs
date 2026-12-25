/**
 * @fileoverview HTTPTransport — the DEV-only response contract: a
 * parse-capable declared `response` schema is enforced against the
 * return-channel reply in DEVELOPMENT and never touched in PRODUCTION.
 * @module
 */
import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { Application } from '../Application.ts';
import { compress } from '../middlewares/mod.ts';
import { makeTempDir, removeDir, writeFile } from '@tundralibs/compat/file';
import { buildOpenApi } from '../utils/buildOpenApi.ts';
import { fastPathname } from './HTTPTransport.ts';
import { HTTPContext } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidContextResponse } from '../types/mod.ts';

const make = (mode: 'DEVELOPMENT' | 'PRODUCTION') =>
  Application.initialize({
    name: 'response-contract',
    mode,
    server: { port: 0, hostname: '127.0.0.1' },
    logger: { handlers: [] },
  });

/**
 * A guardian-shaped schema double: counts `parse` calls, optionally
 * fails with a `leafErrors()`-carrying error (what the recognizer reads).
 */
const schemaDouble = (outcome: 'pass' | 'fail' | 'transform') => {
  const calls = { parse: 0 };
  return {
    calls,
    schema: {
      parse(value: unknown): unknown {
        calls.parse++;
        if (outcome === 'fail') {
          const err = new Error('shape mismatch') as Error & {
            leafErrors: () => unknown[];
          };
          err.leafErrors = () => [
            { path: ['total'], error: { message: 'must be a number' } },
          ];
          throw err;
        }
        return outcome === 'transform' ? { swapped: true } : value;
      },
      toOpenAPI: () => ({ type: 'object' }),
    },
  };
};

describe('rapid.HTTPTransport response contract', () => {
  it('DEVELOPMENT: a failing reply becomes RAPID_RESPONSE_INVALID (500) with the field detail', async () => {
    const app = await make('DEVELOPMENT');
    const { schema } = schemaDouble('fail');
    app.get('/x', { openapi: { response: schema } }, () => ({
      content: { total: 'NaN' },
    }));
    const res = await app.fetch(new Request('http://app/x'));
    asserts.assertEquals(res.status, 500);
    const body = await res.json();
    asserts.assertEquals(body.code, 'RAPID_RESPONSE_INVALID');
    asserts.assertEquals(body.details.fields, { total: 'must be a number' });
    await app.stop();
  });

  it('DEVELOPMENT: a passing reply goes out unchanged — enforce-only, a transforming parse never rewrites it', async () => {
    const app = await make('DEVELOPMENT');
    const { schema, calls } = schemaDouble('transform');
    app.get('/x', { openapi: { response: schema } }, () => ({
      content: { total: 3 },
    }));
    const res = await app.fetch(new Request('http://app/x'));
    asserts.assertEquals(res.status, 200);
    asserts.assertEquals(await res.json(), { total: 3 }); // NOT { swapped }
    asserts.assertEquals(calls.parse, 1);
    await app.stop();
  });

  it('PRODUCTION: the parse never runs', async () => {
    const app = await make('PRODUCTION');
    const { schema, calls } = schemaDouble('fail');
    app.get('/x', { openapi: { response: schema } }, () => ({
      content: { total: 'NaN' },
    }));
    const res = await app.fetch(new Request('http://app/x'));
    asserts.assertEquals(res.status, 200);
    await res.body?.cancel();
    asserts.assertEquals(calls.parse, 0);
    await app.stop();
  });

  it('skips non-success shapes: error status, redirect, and a no-body reply', async () => {
    const app = await make('DEVELOPMENT');
    const { schema, calls } = schemaDouble('fail');
    const openapi = { response: schema };
    app.get('/error', { openapi }, () => ({
      status: 404,
      content: { missing: true },
    }));
    app.get('/redirect', { openapi }, () => ({
      content: '',
      redirect: '/elsewhere',
    }));
    app.get('/none', { openapi }, () => {}); // void → 204, nothing to check
    for (const path of ['/error', '/redirect', '/none']) {
      await (await app.fetch(new Request(`http://app${path}`))).body?.cancel();
    }
    asserts.assertEquals(calls.parse, 0);
    await app.stop();
  });

  it('an emitter-only response schema (no parse) stays documentation-only', async () => {
    const app = await make('DEVELOPMENT');
    app.get(
      '/x',
      { openapi: { response: { toOpenAPI: () => ({ type: 'object' }) } } },
      () => ({ content: { anything: 'goes' } }),
    );
    const res = await app.fetch(new Request('http://app/x'));
    asserts.assertEquals(res.status, 200);
    await res.body?.cancel();
    await app.stop();
  });

  it('an async parse is awaited — its rejection is the same 500', async () => {
    const app = await make('DEVELOPMENT');
    app.get('/x', {
      openapi: {
        response: {
          parse: (value: unknown) =>
            (value as { ok: boolean }).ok
              ? Promise.resolve(value)
              : Promise.reject(new Error('async says no')),
        },
      },
    }, () => ({ content: { ok: false } }));
    const res = await app.fetch(new Request('http://app/x'));
    asserts.assertEquals(res.status, 500);
    const body = await res.json();
    asserts.assertEquals(body.code, 'RAPID_RESPONSE_INVALID');
    asserts.assertEquals(body.details.reason, 'async says no');
    await app.stop();
  });

  it('per surface: a reply is checked against the schema of the surface it answers on, and the document shows the api one', async () => {
    const app = await Application.initialize({
      name: 'response-per-surface',
      mode: 'DEVELOPMENT',
      server: { port: 0, hostname: '127.0.0.1', api: { prefix: '/api' } },
      logger: { handlers: [] },
    });
    const api = schemaDouble('fail');
    const ui = schemaDouble('pass');
    app.get('/both', {
      openapi: {
        response: {
          api: { ...api.schema, toOpenAPI: () => ({ type: 'array' }) },
          ui: ui.schema,
        },
      },
    }, () => ({ content: { total: 'NaN' } }));
    const pageOnly = schemaDouble('fail');
    app.get('/page', {
      openapi: {
        response: {
          ui: { ...pageOnly.schema, toOpenAPI: () => ({ type: 'string' }) },
        },
      },
    }, () => ({ content: { total: 'NaN' } }));
    const status = async (path: string) => {
      const res = await app.fetch(new Request(`http://app${path}`));
      await res.body?.cancel();
      return res.status;
    };
    asserts.assertEquals(await status('/both'), 200);
    asserts.assertEquals([api.calls.parse, ui.calls.parse], [0, 1]);
    asserts.assertEquals(await status('/api/both'), 500);
    asserts.assertEquals(api.calls.parse, 1);
    asserts.assertEquals(await status('/api/page'), 200); // no api schema: unchecked
    asserts.assertEquals(pageOnly.calls.parse, 0);
    asserts.assertEquals(await status('/page'), 500);

    const paths = buildOpenApi(app.routes).paths as Record<
      string,
      { get: { responses: Record<string, { content: unknown }> } }
    >;
    const documented = (path: string) =>
      (paths[path]!.get.responses['200']!.content as Record<
        string,
        { schema: unknown }
      >)['application/json']!.schema;
    asserts.assertEquals(documented('/both'), { type: 'array' }); // the api schema
    asserts.assertEquals(documented('/page'), { type: 'object' }); // undeclared default, not the ui one
    await app.stop();
  });

  it('a response that is neither a schema nor { api?, ui? } of schemas is a RAPID_CONFIG at registration', async () => {
    const app = await make('DEVELOPMENT');
    for (
      const response of [
        { apis: schemaDouble('pass').schema },
        { api: { not: 'a schema' } },
        {},
      ]
    ) {
      asserts.assertThrows(
        () =>
          app.get('/x', { openapi: { response: response as never } }, () => ({
            content: {},
          })),
        RapidError,
        'response must be a schema',
      );
    }
    await app.stop();
  });
});

// =============================================================================
// The request SURFACE — server.api hosts/prefix, ui.enabled, and what each
// changes: representation, the api route table, redirects, idempotency.
// =============================================================================

import {
  makeTempDirSync,
  removeSync,
  writeTextFile,
} from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import { openapi } from '../endpoints/mod.ts';
import { idempotency } from '../middlewares/mod.ts';
import { client } from '../testing/mod.ts';
import type {
  RapidApplicationServerOptions,
  RapidUiConfigOptions,
  RapidUiTemplateOptions,
} from '../types/mod.ts';
import { html, template } from '../ui/html.ts';

const List = template<{ items: string[] }>(
  (d) => html`<ul>${d.items.map((i) => html`<li>${i}</li>`)}</ul>`,
  'List',
);

const surfaceApp = (
  server: RapidApplicationServerOptions = {},
  ui?: RapidUiConfigOptions & RapidUiTemplateOptions,
) =>
  Application.initialize({
    name: 'surface',
    server: {
      port: 0,
      hostname: '127.0.0.1',
      api: { hosts: ['api.example.test'], prefix: '/api' },
      ...server,
    },
    logger: { handlers: [] },
    ...(ui !== undefined ? { ui } : {}),
  });

/** Register the three route natures every surface test reasons about. */
const threeRoutes = (app: Application) => {
  app.get('/users', (ctx) => ({
    content: { surface: ctx.surface, basePath: ctx.basePath, path: ctx.path },
  }));
  app.get('/list', { template: { render: List, prefer: 'json' } }, () => ({
    content: { items: ['x'] },
  }));
  app.get('/page', { template: { render: List, prefer: 'html' } }, () => ({
    content: { items: ['y'] },
  }));
};

const envelope = async (res: Response) => {
  const body = await res.json() as Record<string, unknown>;
  delete body.requestId;
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    vary: res.headers.get('vary'),
    body,
  };
};

describe('rapid.http.surface', () => {
  it('prefix mode: the prefix is stripped, the surface and basePath are on the context', async () => {
    const app = await surfaceApp();
    threeRoutes(app);
    const api = await app.fetch(new Request('http://example.test/api/users'));
    asserts.assertEquals(await api.json(), {
      surface: 'api',
      basePath: '/api',
      path: '/users',
    });
    const ui = await app.fetch(new Request('http://example.test/users'));
    asserts.assertEquals(await ui.json(), {
      surface: 'ui',
      basePath: '',
      path: '/users',
    });
    // `/apix` is not under `/api`; `/api/` alone routes `/` (a miss here).
    const near = await app.fetch(new Request('http://example.test/apix/users'));
    asserts.assertEquals(near.status, 404);
    await near.body?.cancel();
    await app.stop();
  });

  it('host mode: the api host is the api surface — case, trailing dot and punycode normalised', async () => {
    const app = await surfaceApp({
      api: { hosts: ['API.example.test.', 'bücher.test'] },
    });
    threeRoutes(app);
    for (
      const origin of [
        'http://api.example.test',
        'http://API.EXAMPLE.TEST',
        'http://api.example.test.',
        'http://xn--bcher-kva.test',
        'http://api.example.test:8443',
      ]
    ) {
      const res = await app.fetch(new Request(`${origin}/users`));
      asserts.assertEquals((await res.json()).surface, 'api', origin);
    }
    const ui = await app.fetch(new Request('http://example.test/users'));
    asserts.assertEquals((await ui.json()).surface, 'ui');
    await app.stop();
  });

  it('x-forwarded-host is honoured only with trustForwardedHost AND trustProxy', async () => {
    const headers = { 'x-forwarded-host': 'api.example.test' };
    // trustProxy alone: a client-set header must NOT pick the surface.
    const untrusted = await surfaceApp({ trustProxy: true });
    threeRoutes(untrusted);
    const spoofed = await untrusted.fetch(
      new Request('http://example.test/users', { headers }),
    );
    asserts.assertEquals((await spoofed.json()).surface, 'ui');
    await untrusted.stop();

    const trusted = await surfaceApp({
      trustProxy: true,
      api: {
        hosts: ['api.example.test'],
        prefix: '/api',
        trustForwardedHost: true,
      },
    });
    threeRoutes(trusted);
    const forwarded = await trusted.fetch(
      new Request('http://example.test/users', { headers }),
    );
    asserts.assertEquals((await forwarded.json()).surface, 'api');
    await trusted.stop();
  });

  it('the api surface is JSON, always: a page serves its content as JSON with no Vary, swaps are ignored, a reply redirect is dropped', async () => {
    const app = await surfaceApp();
    threeRoutes(app);
    // One sign-in route: the no-JS form's PRG redirect on the ui surface,
    // the content for an API client — no 302 to follow, no `location`.
    app.post('/login', { template: { render: List, prefer: 'html' } }, () => ({
      content: { items: ['session'] },
      redirect: '/console',
    }));
    app.post('/go', { template: List }, (ctx) => ctx.redirect('/console'));
    app.post('/made', { template: List }, () => ({
      status: 201,
      content: { items: [] },
      redirect: '/console',
    }));
    const page = await app.fetch(new Request('http://example.test/api/page'));
    asserts.assertEquals(page.status, 200);
    asserts.assertEquals(page.headers.get('content-type'), 'application/json');
    asserts.assertEquals(page.headers.get('vary'), null);
    asserts.assertEquals(await page.json(), { items: ['y'] });

    const post = (path: string, headers?: Record<string, string>) =>
      app.fetch(
        new Request(`http://example.test${path}`, { method: 'POST', headers }),
      );
    const login = await post('/api/login');
    asserts.assertEquals(login.status, 200);
    asserts.assertEquals(login.headers.get('location'), null);
    asserts.assertEquals(await login.json(), { items: ['session'] });
    const go = await post('/api/go'); // ctx.redirect() embeds 302 + location
    asserts.assertEquals(go.status, 200);
    asserts.assertEquals(go.headers.get('location'), null);
    await go.body?.cancel();
    const made = await post('/api/made'); // a non-3xx status survives
    asserts.assertEquals(made.status, 201);
    await made.body?.cancel();
    const uiLogin = await post('/login');
    asserts.assertEquals(uiLogin.status, 302);
    asserts.assertEquals(uiLogin.headers.get('location'), '/console');
    await uiLogin.body?.cancel();
    const swapLogin = await post('/login', { 'rapid-swap': '1' });
    asserts.assertEquals(swapLogin.status, 200);
    asserts.assertEquals(swapLogin.headers.get('rapid-redirect'), '/console');
    await swapLogin.body?.cancel();

    const list = await app.fetch(
      new Request('http://example.test/api/list', {
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(list.headers.get('content-type'), 'application/json');
    asserts.assertEquals(list.headers.get('vary'), null);
    asserts.assertEquals(await list.json(), { items: ['x'] });

    // The same routes on the ui surface keep their full behaviour.
    const uiPage = await app.fetch(new Request('http://example.test/page'));
    asserts.assertEquals(uiPage.status, 200);
    asserts.assertStringIncludes(await uiPage.text(), '<li>y</li>');
    const uiSwap = await app.fetch(
      new Request('http://example.test/list', {
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(await uiSwap.text(), '<ul><li>x</li></ul>');
    await app.stop();
  });

  it('the api surface drops a reply notice unchecked: no header, the JSON body unchanged', async () => {
    const app = await surfaceApp();
    app.post('/save', { template: { render: List, prefer: 'html' } }, () => ({
      content: { items: ['saved'] },
      notice: { text: 'Saved' },
    }));
    // A malformed notice beside a redirect — refused on the ui surface.
    app.post('/odd', { template: List }, () => ({
      content: { items: [] },
      redirect: '/console',
      notice: { text: '', kind: 'loud' as 'info' },
    }));
    for (const headers of [{}, { 'rapid-swap': '1' }] as HeadersInit[]) {
      const save = await app.fetch(
        new Request('http://example.test/api/save', {
          method: 'POST',
          headers,
        }),
      );
      asserts.assertEquals(save.status, 200);
      asserts.assertEquals(save.headers.get('rapid-notice'), null);
      asserts.assertEquals(await save.json(), { items: ['saved'] });
    }
    const odd = await app.fetch(
      new Request('http://example.test/api/odd', { method: 'POST' }),
    );
    asserts.assertEquals(odd.status, 200);
    asserts.assertEquals(await odd.json(), { items: [] });
    const ui = await app.fetch(
      new Request('http://example.test/save', {
        method: 'POST',
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(
      JSON.parse(ui.headers.get('rapid-notice')!),
      { text: 'Saved', kind: 'info' },
    );
    await ui.body?.cancel();
    await app.stop();
  });

  it('a notice beside a redirect sets the flash cookie on the ui surface only, templated route or not', async () => {
    const app = await Application.initialize({
      name: 'surface',
      mode: 'DEVELOPMENT',
      secret: 'surface-secret-0123456789-abcdefghij',
      server: {
        port: 0,
        hostname: '127.0.0.1',
        requireResponse: false,
        api: { hosts: ['api.example.test'], prefix: '/api' },
      },
      logger: { handlers: [] },
    });
    const reply = () => ({
      content: { items: [] },
      redirect: '/console',
      notice: { text: 'Saved' },
    });
    app.post('/page', { template: List }, reply);
    app.post('/plain', reply);
    const flashes = async (url: string) => {
      const res = await app.fetch(
        new Request(url, { method: 'POST', redirect: 'manual' }),
      );
      await res.body?.cancel();
      return res.headers.getSetCookie().some((c) =>
        c.startsWith('rapid-notice=')
      );
    };
    for (const path of ['/page', '/plain']) {
      asserts.assert(await flashes(`http://example.test${path}`), path);
      asserts.assertFalse(await flashes(`http://example.test/api${path}`));
      asserts.assertFalse(await flashes(`http://api.example.test${path}`));
    }
    await app.stop();
  });

  it('a uiOnly route is a TRUE no-match on the api surface: its route middleware never runs and 405/OPTIONS do not list it', async () => {
    const app = await surfaceApp({ methodNotAllowed: true });
    const ran: string[] = [];
    app.get(
      '/page',
      { uiOnly: true, template: { render: List, prefer: 'html' } },
      async (ctx, next) => {
        ran.push(ctx.surface);
        await next();
      },
      () => ({ content: { items: [] } }),
    );
    const api = await app.fetch(new Request('http://example.test/api/page'));
    asserts.assertEquals(api.status, 404);
    await api.body?.cancel();
    asserts.assertEquals(ran, []);

    const post = await app.fetch(
      new Request('http://example.test/api/page', { method: 'POST' }),
    );
    asserts.assertEquals(post.status, 404);
    asserts.assertEquals(post.headers.get('allow'), null);
    await post.body?.cancel();
    const options = await app.fetch(
      new Request('http://example.test/api/page', { method: 'OPTIONS' }),
    );
    asserts.assertEquals(options.status, 404);
    await options.body?.cancel();

    // On the ui surface the path exists: 405 + Allow, and the middleware ran.
    const uiPost = await app.fetch(
      new Request('http://example.test/page', { method: 'POST' }),
    );
    asserts.assertEquals(uiPost.status, 405);
    asserts.assertEquals(uiPost.headers.get('allow'), 'GET, HEAD, OPTIONS');
    await uiPost.body?.cancel();
    await (await app.fetch(new Request('http://example.test/page'))).text();
    asserts.assertEquals(ran, ['ui']);
    await app.stop();
  });

  it('static files and the UI runtime route do not exist on the api surface', async () => {
    const dir = makeTempDirSync({ prefix: 'rapid-surface-' });
    await writeTextFile(join(dir, 'a.txt'), 'asset');
    try {
      const app = await surfaceApp({ static: { '/pub': { root: dir } } }, {});
      const served = await app.fetch(
        new Request('http://example.test/pub/a.txt'),
      );
      asserts.assertEquals(await served.text(), 'asset');
      const hidden = await app.fetch(
        new Request('http://example.test/api/pub/a.txt'),
      );
      asserts.assertEquals(hidden.status, 404);
      await hidden.body?.cancel();
      const byHost = await app.fetch(
        new Request('http://api.example.test/pub/a.txt'),
      );
      asserts.assertEquals(byHost.status, 404);
      await byHost.body?.cancel();

      const runtime = await app.fetch(
        new Request('http://example.test/__rapid/ui.js'),
      );
      asserts.assertEquals(runtime.status, 200);
      asserts.assertStringIncludes(await runtime.text(), 'rapid-swap');
      const apiRuntime = await app.fetch(
        new Request('http://api.example.test/__rapid/ui.js'),
      );
      asserts.assertEquals(apiRuntime.status, 404);
      await apiRuntime.body?.cancel();
      await app.stop();
    } finally {
      removeSync(dir);
    }
  });

  it('the api prefix comes off BEFORE a path-mode version segment', async () => {
    const app = await surfaceApp({ versioning: { mode: 'path' } });
    app.get('/users', { version: 'v1' }, (ctx) => ({
      content: { path: ctx.path, basePath: ctx.basePath },
    }));
    const res = await app.fetch(
      new Request('http://example.test/api/v1/users'),
    );
    asserts.assertEquals(await res.json(), {
      path: '/users',
      basePath: '/api',
    });
    const byHost = await app.fetch(
      new Request('http://api.example.test/v1/users'),
    );
    asserts.assertEquals(await byHost.json(), { path: '/users', basePath: '' });
    await app.stop();
  });

  it('a template-less route in a pages-first app keeps JSON errors; a page still gets the HTML error', async () => {
    const app = await Application.initialize({
      name: 'surface-b1',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html' },
    });
    const boom = () => {
      throw new RapidError('RAPID_NOT_FOUND', { message: 'gone' });
    };
    app.get('/bare', boom);
    app.get('/page', { template: List }, boom);
    const bare = await app.fetch(new Request('http://example.test/bare'));
    asserts.assertEquals(bare.status, 404);
    asserts.assertEquals(bare.headers.get('content-type'), 'application/json');
    await bare.body?.cancel();
    const page = await app.fetch(new Request('http://example.test/page'));
    asserts.assertEquals(page.status, 404);
    asserts.assertEquals(
      page.headers.get('content-type'),
      'text/html; charset=UTF-8',
    );
    await page.body?.cancel();
    await app.stop();
  });

  it('redirects are never rewritten; ctx.href() is the explicit opt-in; scheme-relative targets are refused', async () => {
    const app = await surfaceApp();
    app.get('/plain', () => ({ content: '', redirect: '/posts' }));
    app.get('/rel', (ctx) => ctx.redirect(ctx.href('/posts')));
    app.get('/abs', (ctx) => ({
      content: { href: ctx.href('https://example.test/x') },
    }));
    app.get('/evil', () => ({ content: '', redirect: '//evil.example' }));
    app.get('/evil2', (ctx) => ctx.redirect('/\\evil.example'));
    app.get('/evil3', () => ({ content: '', redirect: '/\t/evil.example' }));
    app.get('/evil4', (ctx) => ctx.redirect(' //evil.example'));

    const plain = await app.fetch(
      new Request('http://example.test/api/plain', { redirect: 'manual' }),
    );
    asserts.assertEquals(plain.headers.get('location'), '/posts');
    await plain.body?.cancel();
    const rel = await app.fetch(
      new Request('http://example.test/api/rel', { redirect: 'manual' }),
    );
    asserts.assertEquals(rel.headers.get('location'), '/api/posts');
    await rel.body?.cancel();
    const uiRel = await app.fetch(
      new Request('http://example.test/rel', { redirect: 'manual' }),
    );
    asserts.assertEquals(uiRel.headers.get('location'), '/posts');
    await uiRel.body?.cancel();
    const abs = await app.fetch(new Request('http://example.test/api/abs'));
    asserts.assertEquals(await abs.json(), { href: 'https://example.test/x' });

    // `/\t/host` and `' //host'`: the WHATWG parser strips the tab / the
    // leading space BEFORE parsing, so a leading-character regex would pass
    // both and the browser would land cross-origin.
    for (const path of ['/evil', '/evil2', '/evil3', '/evil4']) {
      const res = await app.fetch(
        new Request(`http://example.test${path}`, { redirect: 'manual' }),
      );
      asserts.assertEquals(res.status, 500, path);
      asserts.assertEquals(res.headers.get('location'), null, path);
      await res.body?.cancel();
    }
    await app.stop();

    // The SWAP path (a UI app, `rapid-swap` request) never reaches the
    // response setter — it must refuse the same targets before stamping
    // the redirect header, or a BYO client following `HX-Redirect`
    // verbatim is an open redirect.
    const Core = template<{ body: unknown }>(
      (d) => html`<main>${d.body as string}</main>`,
      'Core',
    );
    const uiApp = await surfaceApp({}, { core: Core });
    // Only a TEMPLATED route is represented (and so swap-redirected).
    uiApp.get('/plain', { template: List }, () => ({
      content: { items: [] },
      redirect: '/posts',
    }));
    uiApp.get('/evil', { template: List }, () => ({
      content: { items: [] },
      redirect: '//evil.example',
    }));
    const swapOk = await uiApp.fetch(
      new Request('http://example.test/plain', {
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(swapOk.status, 200);
    asserts.assertEquals(swapOk.headers.get('rapid-redirect'), '/posts');
    await swapOk.body?.cancel();
    const swapEvil = await uiApp.fetch(
      new Request('http://example.test/evil', {
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(swapEvil.status, 500);
    asserts.assertEquals(swapEvil.headers.get('rapid-redirect'), null);
    await swapEvil.body?.cancel();
    await uiApp.stop();
  });

  it('idempotency keys are per surface — a ui replay never answers the api', async () => {
    const app = await surfaceApp();
    app.use(idempotency({ scope: false }));
    app.post('/echo', (ctx) => ({ content: { surface: ctx.surface } }));
    const post = (url: string) =>
      app.fetch(
        new Request(url, {
          method: 'POST',
          headers: { 'idempotency-key': 'k1' },
        }),
      );
    const ui = await post('http://example.test/echo');
    asserts.assertEquals(await ui.json(), { surface: 'ui' });
    const api = await post('http://example.test/api/echo');
    asserts.assertEquals(api.headers.get('idempotency-replayed'), null);
    asserts.assertEquals(await api.json(), { surface: 'api' });
    const replay = await post('http://example.test/api/echo');
    asserts.assertEquals(replay.headers.get('idempotency-replayed'), 'true');
    asserts.assertEquals(await replay.json(), { surface: 'api' });
    await app.stop();
  });

  it('OpenAPI documents a page as application/json when an api surface exists, as text/html only otherwise, and never a uiOnly route', async () => {
    const withApi = await surfaceApp();
    threeRoutes(withApi);
    withApi.get('/signin', { uiOnly: true }, () => ({ content: {} }));
    withApi.get('/openapi.json', openapi({ expose: 'ALL' }));
    const doc = await (await withApi.fetch(
      new Request('http://example.test/openapi.json'),
    )).json();
    asserts.assertEquals(Object.keys(doc.paths).sort(), [
      '/list',
      '/openapi.json',
      '/page',
      '/users',
    ]);
    asserts.assertEquals(
      Object.keys(doc.paths['/page'].get.responses['200'].content),
      ['application/json'],
    );
    asserts.assertEquals(
      Object.keys(doc.paths['/list'].get.responses['200'].content),
      ['application/json', 'text/html'],
    );
    await withApi.stop();

    const plain = await Application.initialize({
      name: 'surface-openapi',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: {},
    });
    threeRoutes(plain);
    plain.get('/openapi.json', openapi({ expose: 'ALL' }));
    const doc2 = await (await plain.fetch(
      new Request('http://example.test/openapi.json'),
    )).json();
    asserts.assert('/page' in doc2.paths);
    asserts.assert(!('/__rapid/ui.js' in doc2.paths));
    asserts.assertEquals(
      Object.keys(doc2.paths['/page'].get.responses['200'].content),
      ['text/html'],
    );
    await plain.stop();
  });

  it('the test client addresses a host', async () => {
    const app = await surfaceApp();
    threeRoutes(app);
    const c = client(app);
    asserts.assertEquals((await c.get('/page')).status, 200);
    asserts.assertEquals(
      (await c.get('/page', { host: 'api.example.test' })).body,
      { items: ['y'] },
    );
    asserts.assertEquals(
      (await c.get('/users', { host: 'api.example.test' })).body,
      { surface: 'api', basePath: '', path: '/users' },
    );
    await app.stop();
  });

  it('a malformed server.api fails the boot', async () => {
    await asserts.assertRejects(
      () => surfaceApp({ api: { prefix: 'api' } }),
      RapidError,
      'server.api.prefix',
    );
    await asserts.assertRejects(
      () => surfaceApp({ api: { hosts: ['http://x'] } }),
      RapidError,
      'server.api.hosts',
    );
  });
});

describe('rapid HTTPTransport — headers.* stamps', () => {
  const spin = (headers?: Record<string, unknown>) =>
    Application.initialize({
      name: 'stamps',
      server: { port: 0 },
      logger: { handlers: [] },
      ...(headers === undefined ? {} : { headers }),
    });

  it('echoes the request id under headers.requestId and every requestIdEcho name, and times every response', async () => {
    const app = await spin({
      requestId: 'x-trace',
      requestIdEcho: ['x-correlation-id'],
    });
    app.get('/ok', () => ({ content: 'ok' }));
    app.get('/boom', () => {
      throw new Error('kaboom');
    });
    const ok = await app.fetch(
      new Request('http://app/ok', { headers: { 'x-trace': 'edge-7' } }),
    );
    await ok.text();
    asserts.assertEquals(ok.headers.get('x-trace'), 'edge-7');
    asserts.assertEquals(ok.headers.get('x-correlation-id'), 'edge-7');
    asserts.assertEquals(ok.headers.get('x-request-id'), null);
    asserts.assertMatch(ok.headers.get('x-response-time')!, /^\d+ms$/);
    for (const path of ['/boom', '/missing']) {
      const r = await app.fetch(new Request(`http://app${path}`));
      await r.text();
      asserts.assert(r.headers.get('x-trace'));
      asserts.assertEquals(
        r.headers.get('x-correlation-id'),
        r.headers.get('x-trace'),
      );
      asserts.assertMatch(r.headers.get('x-response-time')!, /^\d+ms$/);
    }
  });

  it('headers.responseTime: false omits the timing; a custom name renames it', async () => {
    const off = await spin({ responseTime: false });
    off.get('/ok', () => ({ content: 'ok' }));
    const r = await off.fetch(new Request('http://app/ok'));
    await r.text();
    asserts.assertEquals(r.headers.get('x-response-time'), null);
    const renamed = await spin({ responseTime: 'server-timing-ms' });
    renamed.get('/ok', () => ({ content: 'ok' }));
    const r2 = await renamed.fetch(new Request('http://app/ok'));
    await r2.text();
    asserts.assertMatch(r2.headers.get('server-timing-ms')!, /^\d+ms$/);
    asserts.assertEquals(r2.headers.get('x-response-time'), null);
  });

  it('rejects an illegal echo or timing header name at boot', async () => {
    for (
      const headers of [{ requestIdEcho: ['bad name'] }, {
        responseTime: 'x:y',
      }]
    ) {
      const err = await asserts.assertRejects(() => spin(headers), RapidError);
      asserts.assertEquals(err.code, 'RAPID_CONFIG');
    }
  });
});

describe("rapid.http — a disclosure envelope replaces the committed body's framing", () => {
  it("a throw after ctx.serve() ships JSON with JSON headers, never the file's type/length", async () => {
    const dir = await makeTempDir();
    const file = `${dir}/big.bin`;
    await writeFile(file, new Uint8Array(4096).fill(120));
    const app = await make('PRODUCTION');
    app.get('/file', async (_ctx, next) => {
      await next();
      throw new Error('boom');
    }, (ctx) => ctx.serve(file));
    try {
      const res = await app.fetch(new Request('http://app/file'));
      const body = await res.text();
      asserts.assertEquals(res.status, 500);
      asserts.assertEquals(res.headers.get('content-type'), 'application/json');
      asserts.assertEquals(res.headers.get('content-length'), null);
      asserts.assertEquals(res.headers.get('etag'), null);
      asserts.assertEquals(JSON.parse(body).code, 'RAPID_UNHANDLED');
    } finally {
      await app.stop();
      await removeDir(dir, { recursive: true });
    }
  });

  it('a throw after compress() ran drops the stale content-encoding', async () => {
    const app = await make('PRODUCTION');
    app.use(async (_ctx, next) => {
      await next();
      throw new Error('boom');
    });
    app.use(compress({ threshold: 1 }));
    app.get('/big', () => ({ content: { text: 'x'.repeat(2048) } }));
    try {
      const res = await app.fetch(
        new Request('http://app/big', {
          headers: { 'accept-encoding': 'gzip' },
        }),
      );
      asserts.assertEquals(res.status, 500);
      asserts.assertEquals(res.headers.get('content-encoding'), null);
      asserts.assertEquals((await res.json()).code, 'RAPID_UNHANDLED');
    } finally {
      await app.stop();
    }
  });

  it('a transform that re-sets a DIFFERENT body drops a handler-stated content-length; the same body keeps it', async () => {
    const app = await make('PRODUCTION');
    app.get(
      '/swap',
      async (ctx, next) => {
        await next();
        ctx.response = { content: 'short' };
      },
      () => ({
        content: 'a much longer body',
        headers: { 'content-length': '18' },
      }),
    );
    app.get(
      '/same',
      async (ctx, next) => {
        await next();
        ctx.response = { ...ctx.response!, status: 202 };
      },
      () => ({
        content: 'a much longer body',
        headers: { 'content-length': '18' },
      }),
    );
    try {
      const swapped = await app.fetch(new Request('http://app/swap'));
      asserts.assertEquals(swapped.headers.get('content-length'), null);
      asserts.assertEquals(await swapped.text(), 'short');
      const same = await app.fetch(new Request('http://app/same'));
      asserts.assertEquals(same.status, 202);
      asserts.assertEquals(same.headers.get('content-length'), '18');
      await same.body?.cancel();
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.HTTPTransport fastPathname', () => {
  it('matches new URL(url).pathname across clean, query, dot-segment, encoded, and non-ASCII URLs', () => {
    const cases = [
      'http://localhost/',
      'http://localhost',
      'http://localhost?a=1',
      'http://localhost#frag',
      'http://localhost:4001/users/42',
      'http://localhost:4001/users/42?status=active&page=2#top',
      'https://api.example.com/v1/items/file.json',
      'http://localhost/a/../b',
      'http://localhost/a/./b',
      'http://localhost/a/..',
      'http://localhost/a/.',
      'http://localhost/../a',
      'http://localhost/a/%2e%2e/b',
      'http://localhost/a/%2E/b',
      'http://localhost/users/a%20b',
      'http://localhost/a\\b',
      'http://localhost\\foo',
      'http://localhost/café',
      'http://localhost/a b',
    ];
    for (const url of cases) {
      asserts.assertStrictEquals(
        fastPathname(url),
        new URL(url).pathname,
        `mismatch for ${url}`,
      );
    }
  });
});

describe('rapid.HTTPContext lazy outbound headers', () => {
  it('handles case-insensitive set/delete, promotion on appendHeader, prototype-key safety, and responseHeaders isolation', async () => {
    const app = await make('PRODUCTION');
    const ctx = new HTTPContext(app, {
      request: new Request('http://app/items'),
      remoteAddress: '127.0.0.1',
      path: '/items',
      matched: true,
    });
    // Prototype keys never leak through _outboundHeader and __proto__ never pollutes Object.prototype.
    asserts.assertStrictEquals(ctx._outboundHeader('toString'), null);
    asserts.assertStrictEquals(ctx._outboundHeader('constructor'), null);

    // Case-insensitive overwrite + delete on the fast raw-object path.
    ctx.setHeader('X-Custom', 'one');
    ctx.setHeader('x-custom', 'two');
    asserts.assertStrictEquals(ctx._outboundHeader('X-CUSTOM'), 'two');
    ctx.setHeader('X-Temp', 'gone');
    ctx.deleteHeader('x-temp');
    asserts.assertStrictEquals(ctx._outboundHeader('x-temp'), null);

    // Mutating responseHeaders copy must not affect the live context.
    const snapshot = ctx.responseHeaders;
    snapshot.set('x-custom', 'mutated');
    asserts.assertStrictEquals(ctx._outboundHeader('x-custom'), 'two');

    // Promoting via appendHeader preserves previously set raw headers.
    ctx.appendHeader('set-cookie', 'a=1');
    ctx.appendHeader('set-cookie', 'b=2');
    asserts.assertStrictEquals(ctx._outboundHeader('x-custom'), 'two');

    ctx.response = { content: { ok: true } };
    const res = ctx.respond();
    asserts.assertEquals(res.headers.get('x-custom'), 'two');
    asserts.assertEquals(res.headers.get('x-temp'), null);
    asserts.assertEquals(res.headers.get('content-type'), 'application/json');
    asserts.assertEquals(res.headers.getSetCookie(), ['a=1', 'b=2']);
    await app.stop();
  });
});

describe('the `paging` reply key', () => {
  const ask = async (
    path: string,
    reply: RapidContextResponse,
    paging = {},
  ) => {
    const app = await Application.initialize({
      name: 'x-paging',
      server: { port: 0, paging },
      logger: { handlers: [] },
    });
    app.get('/posts', () => reply);
    const res = await app.fetch(new Request(`http://x${path}`));
    return {
      body: await res.json(),
      window: ['x-page-number', 'x-page-size', 'x-total-rows'].map((name) =>
        res.headers.get(name)
      ),
      headers: res.headers,
    };
  };

  it('becomes headers beside a bare array: the resolved window, and the total only when counted', async () => {
    const content = [{ id: 'a' }, { id: 'b' }];
    const counted = await ask('/posts?page=2&limit=25', {
      content,
      paging: { total: 137 },
    });
    asserts.assertEquals(counted.body, content); // no envelope around it
    asserts.assertEquals(counted.window, ['2', '25', '137']);
    // Absent is a different fact from zero, so it is not reported as 0.
    const uncounted = await ask('/posts', { content, paging: {} });
    asserts.assertEquals(uncounted.window, ['1', '10', null]);
    const plain = await ask('/posts', { content });
    asserts.assertEquals(plain.window, [null, null, null]);
  });

  it('an explicit page or size wins over the request window', async () => {
    const { window } = await ask('/posts?page=99', {
      content: [],
      paging: { page: 3, size: 5, total: 11 },
    });
    asserts.assertEquals(window, ['3', '5', '11']);
  });

  it('writes the configured header names, and an illegal name fails at boot', async () => {
    const reply = { content: [], paging: { total: 4 } };
    const { headers, window } = await ask('/posts', reply, {
      pageHeader: 'x-pg',
      sizeHeader: 'x-sz',
      totalHeader: 'x-tot',
    });
    asserts.assertEquals(
      ['x-pg', 'x-sz', 'x-tot'].map((name) => headers.get(name)),
      ['1', '10', '4'],
    );
    asserts.assertEquals(window, [null, null, null]);
    await asserts.assertRejects(
      () => ask('/posts', reply, { totalHeader: 'not a header' }),
      RapidError,
      'must be a valid HTTP header name',
    );
  });
});

describe('rapid HTTPTransport — a reply without content', () => {
  it('is a 500 in DEVELOPMENT and on a templated route, never an empty 204', async () => {
    const Row = template<{ id: number }>((d) => html`<b>${d.id}</b>`);
    // An object without `content`, which the types refuse.
    const row = (() => ({ id: 1 })) as never;
    for (const mode of ['DEVELOPMENT', 'PRODUCTION'] as const) {
      const app = await Application.initialize({
        name: 'no-content',
        mode,
        server: { requireResponse: false },
        logger: { handlers: [] },
      });
      app.get('/plain', row).get('/templated', { template: Row }, row);
      for (const path of ['/plain', '/templated']) {
        const res = await app.fetch(new Request(`http://app${path}`));
        asserts.assertEquals(res.status, 500, `${mode} ${path}`);
        asserts.assertEquals(
          (await res.json()).code,
          'RAPID_RESPONSE_INVALID',
          `${mode} ${path}`,
        );
      }
    }
  });
});
