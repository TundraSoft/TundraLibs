/**
 * @fileoverview Representation tests — the D3 decision table over
 * `app.fetch`: `rapid-swap` → fragment, else `prefer` → JSON (default)
 * or page. Deterministic by design, so the `Accept`-changes-nothing
 * case is asserted explicitly.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidContextResponse,
  RapidCoreData,
  RapidLayoutData,
  RapidTemplate,
} from '../types/mod.ts';
import { html, htmlDocument, template } from './html.ts';

const make = () =>
  Application.initialize({
    name: 'represent-test',
    server: { port: 0, hostname: '127.0.0.1' },
    logger: { handlers: [] },
  });

const UserList = template<{ items: string[] }>(
  (data) => html`<ul>${data.items.map((i) => html`<li>${i}</li>`)}</ul>`,
  'UserList',
);

describe('rapid.ui.represent', () => {
  it('a templated collection route renders from the array and reads its window off view.paging', async () => {
    // The whole point of the reply key over bare headers: a template can
    // read neither response headers nor ctx, so a server-rendered pager
    // needs the window in the view bag.
    const List = template<{ id: string }[]>((rows, view) =>
      html`
        <ul>${rows.map((r) => html`<li>${r.id}</li>`)}</ul>
        <nav>page ${String(view.paging?.page)} of ${String(
          Math.ceil((view.paging?.total ?? 0) / (view.paging?.size ?? 1)),
        )}</nav>
      `
    );
    const app = await Application.initialize({
      name: 'x-view-paging',
      server: { port: 0 },
    });
    app.ui({});
    app.get('/posts/', { template: List }, () => ({
      content: [{ id: 'a' }],
      paging: { total: 42 },
    }));

    const res = await app.fetch(
      new Request('http://x/posts/?limit=10', {
        headers: { 'rapid-swap': '1', accept: 'text/html' },
      }),
    );
    const body = await res.text();
    asserts.assertStringIncludes(body, '<li>a</li>');
    // page from the resolved request window, total from the handler.
    asserts.assertStringIncludes(body, 'page 1 of 5');
    // The HTML face still carries the headers, so both faces agree.
    asserts.assertEquals(res.headers.get('x-total-rows'), '42');
  });

  it('view.paging is absent when the reply sets no paging key', async () => {
    const Bare = template<{ id: string }[]>((rows, view) =>
      html`<p>${String(view.paging === undefined)}:${String(rows.length)}</p>`
    );
    const app = await Application.initialize({
      name: 'x-view-nopaging',
      server: { port: 0 },
    });
    app.ui({});
    app.get('/posts/', { template: Bare }, () => ({ content: [{ id: 'a' }] }));
    const res = await app.fetch(
      new Request('http://x/posts/', {
        headers: { 'rapid-swap': '1', accept: 'text/html' },
      }),
    );
    asserts.assertStringIncludes(await res.text(), '<p>true:1</p>');
  });

  it('no swap + default prefer: JSON unchanged, but Vary: rapid-swap is stamped', async () => {
    const app = await make();
    app.get('/users', { template: UserList }, () => ({
      content: { items: ['a<b'] },
    }));
    const res = await app.fetch(new Request('http://app/users'));
    asserts.assertEquals(res.headers.get('content-type'), 'application/json');
    asserts.assertEquals(await res.json(), { items: ['a<b'] });
    asserts.assertEquals(res.headers.get('vary'), 'rapid-swap');
    await app.stop();
  });

  it('rapid-swap: the fragment, escaped, as text/html', async () => {
    const app = await make();
    app.get('/users', { template: UserList }, () => ({
      content: { items: ['a<b'] },
    }));
    const res = await app.fetch(
      new Request('http://app/users', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(
      res.headers.get('content-type'),
      'text/html; charset=UTF-8',
    );
    asserts.assertEquals(
      await res.text(),
      '<ul><li>a&lt;b</li></ul>',
    );
    await app.stop();
  });

  it("prefer 'html': a plain navigation gets the page (no layout yet → the fragment serves as the page)", async () => {
    const app = await make();
    app.get(
      '/users',
      { template: { render: UserList, prefer: 'html' } },
      () => ({ content: { items: ['x'] } }),
    );
    const res = await app.fetch(new Request('http://app/users'));
    asserts.assertEquals(
      res.headers.get('content-type'),
      'text/html; charset=UTF-8',
    );
    asserts.assertEquals(await res.text(), '<ul><li>x</li></ul>');
    await app.stop();
  });

  it('an Accept header alone changes NOTHING — the decision is deterministic', async () => {
    const app = await make();
    app.get('/users', { template: UserList }, () => ({
      content: { items: ['x'] },
    }));
    const res = await app.fetch(
      new Request('http://app/users', { headers: { accept: 'text/html' } }),
    );
    asserts.assertEquals(res.headers.get('content-type'), 'application/json');
    await app.stop();
  });

  it('a swap keeps status and cookies; only content is replaced', async () => {
    const app = await make();
    app.post('/users', { template: UserList }, () => ({
      content: { items: ['n'] },
      status: 201,
      cookies: [{ name: 'seen', value: '1' }],
    }));
    const res = await app.fetch(
      new Request('http://app/users', {
        method: 'POST',
        headers: { 'rapid-swap': '1' },
      }),
    );
    asserts.assertEquals(res.status, 201);
    asserts.assertStringIncludes(
      res.headers.get('set-cookie') ?? '',
      'seen=1',
    );
    asserts.assertEquals(await res.text(), '<ul><li>n</li></ul>');
    await app.stop();
  });

  it('a non-template `template` option dies at registration with RAPID_CONFIG', async () => {
    const app = await make();
    const err = asserts.assertThrows(() =>
      app.get(
        '/broken',
        { template: { oops: true } as unknown as RapidTemplate },
        () => ({ content: 'x' }),
      )
    );
    asserts.assertEquals((err as { code?: string }).code, 'RAPID_CONFIG');
    await app.stop();
  });

  it('an HTML representation of stream content is RAPID_RESPONSE_INVALID (500)', async () => {
    const app = await make();
    app.get('/stream', { template: UserList }, () => ({
      content: new ReadableStream<Uint8Array>(),
    }));
    const res = await app.fetch(
      new Request('http://app/stream', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(res.status, 500);
    await app.stop();
  });

  it('a templated route returning null is still a 204, never a crash', async () => {
    const app = await make();
    app.get(
      '/none',
      { template: UserList },
      // deno-lint-ignore no-explicit-any -- the JS null-return contract
      () => null as any,
    );
    const res = await app.fetch(
      new Request('http://app/none', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(res.status, 204);
    await app.stop();
  });

  it('registration guards: layout-without-template, unrecognized options, non-function handler', async () => {
    const app = await make();
    const shell = template<{ body: unknown }>((d) => html`${d.body}`, 'S');
    for (
      const register of [
        () => app.get('/a', { layout: shell }, () => ({ content: 'x' })),
        () =>
          app.get(
            '/b',
            UserList as unknown as { version?: string },
            () => ({ content: 'x' }),
          ),
        () =>
          app.get(
            '/c',
            {},
            { handle: true } as unknown as () => {
              content: string;
            },
          ),
      ]
    ) {
      const err = asserts.assertThrows(register);
      asserts.assertEquals((err as { code?: string }).code, 'RAPID_CONFIG');
    }
    await app.stop();
  });

  it('a swap redirect via ctx.redirect() carries NO location header beside rapid-redirect', async () => {
    const app = await make();
    app.get('/go2', { template: UserList }, (ctx) => ctx.redirect('/users'));
    const res = await app.fetch(
      new Request('http://app/go2', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(res.status, 200);
    asserts.assertEquals(res.headers.get('rapid-redirect'), '/users');
    asserts.assertEquals(res.headers.get('location'), null);
    await app.stop();
  });

  it('a redirect: 302 on a navigation, 200 + rapid-redirect on a swap (D8)', async () => {
    const app = await make();
    app.get('/go', { template: UserList }, () => ({
      content: '',
      redirect: '/users',
    }));
    const nav = await app.fetch(
      new Request('http://app/go', { redirect: 'manual' }),
    );
    asserts.assertEquals(nav.status, 302);
    asserts.assertEquals(nav.headers.get('location'), '/users');

    // fetch() follows a 3xx transparently and would hand the runtime the
    // TARGET's body — so a swap gets the header form instead.
    const swap = await app.fetch(
      new Request('http://app/go', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(swap.status, 200);
    asserts.assertEquals(swap.headers.get('rapid-redirect'), '/users');
    asserts.assertEquals(swap.headers.get('location'), null);
    asserts.assertEquals(await swap.text(), '');
    await app.stop();
  });
});

// =============================================================================
// The three tiers — core (document) ▸ page layout (page shape) ▸
// content — plus meta and the rapid-title swap stamp.
// =============================================================================

const Core = template<
  { body: unknown; title?: string; meta?: Record<string, string> }
>(
  (d) =>
    html`<html-doc title="${d.title ?? ''}" meta="${
      JSON.stringify(d.meta ?? {})
    }">${d.body}</html-doc>`,
  'Core',
);
const PageShape = template<{ body: unknown; title?: string }>(
  (d) => html`<shape title="${d.title ?? ''}">${d.body}</shape>`,
  'PageShape',
);

describe('rapid.ui.tiers', () => {
  const makeTiered = async () => {
    const app = await Application.initialize({
      name: 'tiers',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', core: Core, layout: PageShape },
    });
    return app;
  };

  it('a page renders core(layout(fragment)) with the title handed to BOTH tiers', async () => {
    const app = await makeTiered();
    app.get(
      '/p',
      { template: { render: UserList, title: 'Users' } },
      () => ({ content: { items: ['a'] } }),
    );
    const out = await (await app.fetch(new Request('http://app/p'))).text();
    asserts.assertEquals(
      out,
      '<html-doc title="Users" meta="{}"><shape title="Users"><ul><li>a</li></ul></shape></html-doc>',
    );
    await app.stop();
  });

  it('layout: false goes straight into the core, even with an app default configured', async () => {
    const app = await makeTiered();
    app.get(
      '/bare',
      { template: { render: UserList, layout: false } },
      () => ({ content: { items: ['x'] } }),
    );
    const out = await (await app.fetch(new Request('http://app/bare'))).text();
    asserts.assertEquals(
      out,
      '<html-doc title="" meta="{}"><ul><li>x</li></ul></html-doc>',
    );
    await app.stop();
  });

  it('meta (record or fn-of-data) reaches the CORE only', async () => {
    const app = await makeTiered();
    app.get('/m', {
      template: {
        render: UserList,
        title: (d) => `n=${(d as { items: string[] }).items.length}`,
        meta: (d) => ({
          description: `count ${(d as { items: string[] }).items.length}`,
        }),
      },
    }, () => ({ content: { items: ['a', 'b'] } }));
    const out = await (await app.fetch(new Request('http://app/m'))).text();
    asserts.assertStringIncludes(
      out,
      'meta="{&quot;description&quot;:&quot;count 2&quot;}"',
    );
    asserts.assertStringIncludes(out, '<shape title="n=2">');
    await app.stop();
  });

  it('layoutData (record or fn-of-data) reaches the LAYOUT only, as page', async () => {
    const Framed = template<RapidLayoutData>(
      (d) =>
        html`<frame crumbs="${
          JSON.stringify(d.page ?? null)
        }">${d.body}</frame>`,
      'Framed',
    );
    const app = await Application.initialize({
      name: 'tiers-page',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', core: Core, layout: Framed },
    });
    app.get('/d', {
      template: {
        render: UserList,
        layoutData: (d) => ({ up: (d as { items: string[] }).items[0] }),
      },
    }, () => ({ content: { items: ['links'] } }));
    app.get('/r', {
      template: { render: UserList, layoutData: { up: 'home' } },
    }, () => ({ content: { items: [] } }));
    const dynamic = await (await app.fetch(new Request('http://app/d'))).text();
    asserts.assertStringIncludes(
      dynamic,
      '<frame crumbs="{&quot;up&quot;:&quot;links&quot;}">',
    );
    asserts.assertStringIncludes(dynamic, 'meta="{}"');
    const fixed = await (await app.fetch(new Request('http://app/r'))).text();
    asserts.assertStringIncludes(
      fixed,
      'crumbs="{&quot;up&quot;:&quot;home&quot;}"',
    );
    const swap = await app.fetch(
      new Request('http://app/d', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(await swap.text(), '<ul><li>links</li></ul>');
    asserts.assertThrows(
      () =>
        app.get('/bad', {
          template: { render: UserList, layoutData: 'up' as never },
        }, () => ({ content: {} })),
      RapidError,
    );
    await app.stop();
  });

  it('head and bodyEnd (Html, or a function of data and view) reach the core, and htmlDocument places them in <head> and before </body>', async () => {
    const Doc = template<RapidCoreData>((d) => htmlDocument(d), 'Doc');
    const app = await Application.initialize({
      name: 'tiers-slots',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', core: Doc, layout: PageShape },
    });
    app.get('/fn', {
      template: {
        render: UserList,
        head: (d, view) =>
          html`<link rel="alternate" href="${view.path}?n=${
            (d as { items: string[] }).items.length
          }">`,
        bodyEnd: (d) =>
          html`<script src="/${
            (d as { items: string[] }).items[0]
          }.js"></script>`,
      },
    }, () => ({ content: { items: ['ads'] } }));
    app.get('/static', {
      template: {
        render: UserList,
        head: html`<link rel="preload" href="/a.css">`,
        bodyEnd: html`<script src="/b.js"></script>`,
      },
    }, () => ({ content: { items: [] } }));
    const fn = await (await app.fetch(new Request('http://app/fn'))).text();
    asserts.assertStringIncludes(
      fn,
      '<link rel="alternate" href="/fn?n=1"></head>',
    );
    asserts.assertStringIncludes(
      fn,
      '</shape><script src="/ads.js"></script></body>',
    );
    const fixed = await (await app.fetch(new Request('http://app/static')))
      .text();
    asserts.assertStringIncludes(
      fixed,
      '<link rel="preload" href="/a.css"></head>',
    );
    asserts.assertStringIncludes(
      fixed,
      '</shape><script src="/b.js"></script></body>',
    );
    await app.stop();
  });

  it('head and bodyEnd must be Html: a string is RAPID_CONFIG at registration, a function returning one RAPID_RESPONSE_INVALID', async () => {
    const app = await Application.initialize({
      name: 'tiers-slots-html',
      mode: 'DEVELOPMENT',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', core: Core },
    });
    const slots = ['head', 'bodyEnd'];
    for (const slot of slots) {
      const err = asserts.assertThrows(() =>
        app.get(`/static-${slot}`, {
          template: { render: UserList, [slot]: '<script>x</script>' as never },
        }, () => ({ content: { items: [] } }))
      );
      asserts.assertEquals((err as { code?: string }).code, 'RAPID_CONFIG');
      app.get(`/fn-${slot}`, {
        template: {
          render: UserList,
          [slot]: () => '<script>x</script>' as never,
        },
      }, () => ({ content: { items: [] } }));
    }
    for (const slot of slots) {
      const res = await app.fetch(new Request(`http://app/fn-${slot}`));
      asserts.assertEquals(res.status, 500);
      const out = await res.text();
      asserts.assertStringIncludes(out, 'RAPID_RESPONSE_INVALID');
      asserts.assertEquals(out.includes('<script>x'), false);
    }
    await app.stop();
  });

  it('only a page with a core resolves them: a swap, a core-less page and an error page never call or render head and bodyEnd', async () => {
    const calls: string[] = [];
    const slots = {
      head: () => (calls.push('head'), html`<x-head></x-head>`),
      bodyEnd: () => (calls.push('bodyEnd'), html`<x-end></x-end>`),
    };
    const Doc = template<RapidCoreData>((d) => htmlDocument(d), 'Doc');
    const withCore = await Application.initialize({
      name: 'tiers-slots-skip',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', core: Doc },
    });
    const noCore = await Application.initialize({
      name: 'tiers-slots-nocore',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html' },
    });
    for (const app of [withCore, noCore]) {
      app.get('/p', { template: { render: UserList, ...slots } }, () => ({
        content: { items: ['a'] },
      }));
    }
    withCore.get('/gone', {
      template: {
        render: UserList,
        head: html`<x-head></x-head>`,
        bodyEnd: html`<x-end></x-end>`,
      },
    }, () => {
      throw new RapidError('RAPID_NOT_FOUND');
    });
    const swap = await withCore.fetch(
      new Request('http://app/p', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(await swap.text(), '<ul><li>a</li></ul>');
    const bare = await noCore.fetch(new Request('http://app/p'));
    asserts.assertEquals(await bare.text(), '<ul><li>a</li></ul>');
    asserts.assertEquals(calls, []);
    const gone = await withCore.fetch(new Request('http://app/gone'));
    asserts.assertEquals(gone.status, 404);
    const errorPage = await gone.text();
    asserts.assertStringIncludes(errorPage, '<title>404 Not found</title>');
    asserts.assertEquals(errorPage.includes('<x-'), false);
    await withCore.stop();
    await noCore.stop();
  });

  it('a swap skips both tiers and stamps rapid-title for the history module', async () => {
    const app = await makeTiered();
    app.get(
      '/p',
      { template: { render: UserList, title: 'Später & so' } },
      () => ({ content: { items: ['a'] } }),
    );
    const res = await app.fetch(
      new Request('http://app/p', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(await res.text(), '<ul><li>a</li></ul>');
    asserts.assertEquals(
      decodeURIComponent(res.headers.get('rapid-title')!),
      'Später & so',
    );
    await app.stop();
  });

  it('the error page renders inside the CORE with "{status} {message}" as its title — page layout skipped', async () => {
    const app = await makeTiered();
    app.get('/missing', { template: UserList }, () => {
      throw new RapidError('RAPID_NOT_FOUND');
    });
    const res = await app.fetch(new Request('http://app/missing'));
    asserts.assertEquals(res.status, 404);
    const out = await res.text();
    asserts.assertStringIncludes(out, '<html-doc title="404 Not found"');
    asserts.assertEquals(out.includes('<shape'), false);
    await app.stop();
  });

  it('errorTemplates: exact status beats class beats default; status and mode join the data', async () => {
    const Exact = template<Record<string, unknown>>(
      (e) => html`<e404 mode="${String(e.mode)}"></e404>`,
      'Exact',
    );
    const ClassPage = template<Record<string, unknown>>(
      (e) => html`<e5xx status="${String(e.status)}"></e5xx>`,
      'ClassPage',
    );
    const Fallback = template<Record<string, unknown>>(
      () => html`<edefault></edefault>`,
      'Fallback',
    );
    const app = await Application.initialize({
      name: 'tiers-errors',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: {
        prefer: 'html',
        errorTemplates: { 404: Exact, '5xx': ClassPage, default: Fallback },
      },
    });
    app.get('/nf', { template: UserList }, () => {
      throw new RapidError('RAPID_NOT_FOUND');
    });
    app.get('/boom', { template: UserList }, () => {
      throw new Error('kaput');
    });
    app.get('/teapot', { template: UserList }, () => {
      throw new RapidError('RAPID_VALIDATION_FAILED');
    });
    asserts.assertEquals(
      await (await app.fetch(new Request('http://app/nf'))).text(),
      '<e404 mode="PRODUCTION"></e404>',
    );
    asserts.assertEquals(
      await (await app.fetch(new Request('http://app/boom'))).text(),
      '<e5xx status="500"></e5xx>',
    );
    // 400 has no exact and no '4xx' entry → default.
    asserts.assertEquals(
      await (await app.fetch(new Request('http://app/teapot'))).text(),
      '<edefault></edefault>',
    );
    await app.stop();
  });

  it('a page error is wrapped in the core and a swap error is not; a template that throws leaves the envelope with the same Vary', async () => {
    const boot = async (render: () => string) => {
      const app = await Application.initialize({
        name: 'tiers-error-core',
        server: { port: 0, hostname: '127.0.0.1' },
        logger: { handlers: [] },
        ui: {
          prefer: 'html',
          core: Core,
          errorTemplate: template(() => html`<oops>${render()}</oops>`, 'Oops'),
        },
      });
      app.get('/nf', { template: UserList }, () => {
        throw new RapidError('RAPID_NOT_FOUND');
      });
      return async (headers: Record<string, string> = {}) => {
        const res = await app.fetch(
          new Request('http://app/nf', {
            headers: { cookie: 'csrf=tok', ...headers },
          }),
        );
        return { vary: res.headers.get('vary'), body: await res.text() };
      };
    };
    const send = await boot(() => 'sorry');
    const page = await send();
    asserts.assertStringIncludes(page.body, '<html-doc title="404 Not found"');
    asserts.assertStringIncludes(page.body, '<oops>sorry</oops>');
    asserts.assertEquals(
      (await send({ 'rapid-swap': '1' })).body,
      '<oops>sorry</oops>',
    );
    const broken = await (await boot(() => {
      throw new Error('template broke');
    }))();
    asserts.assertEquals(JSON.parse(broken.body).code, 'RAPID_NOT_FOUND');
    asserts.assertEquals([page.vary, broken.vary], [
      'rapid-swap, Cookie',
      'rapid-swap, Cookie',
    ]);
  });

  it('ui.enabled false: every request is the api surface — pages and API-first routes serve JSON, no runtime route', async () => {
    const app = await Application.initialize({
      name: 'tiers-disabled',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { enabled: false, prefer: 'html', core: Core, layout: PageShape },
    });
    // Resolves to a page through the APP-level prefer — JSON here.
    app.get(
      '/p',
      { template: UserList },
      () => ({ content: { items: ['a'] } }),
    );
    app.get(
      '/api-first',
      { template: { render: UserList, prefer: 'json' } },
      () => ({ content: { items: ['b'] } }),
    );
    const page = await app.fetch(new Request('http://app/p'));
    asserts.assertEquals(page.status, 200);
    asserts.assertEquals(page.headers.get('content-type'), 'application/json');
    asserts.assertEquals(await page.json(), { items: ['a'] });
    const json = await app.fetch(new Request('http://app/api-first'));
    asserts.assertEquals(json.headers.get('content-type'), 'application/json');
    asserts.assertEquals(json.headers.get('vary'), null);
    asserts.assertEquals(await json.json(), { items: ['b'] });
    // The swap header is ignored too — JSON unconditionally.
    const swap = await app.fetch(
      new Request('http://app/api-first', { headers: { 'rapid-swap': '1' } }),
    );
    asserts.assertEquals(swap.headers.get('content-type'), 'application/json');
    await swap.body?.cancel();
    const runtime = await app.fetch(new Request('http://app/__rapid/ui.js'));
    asserts.assertEquals(runtime.status, 404);
    await runtime.body?.cancel();
    await app.stop();
  });

  it('configuring twice (initialize ui + app.ui) is a loud config error', async () => {
    const app = await Application.initialize({
      name: 'tiers-double',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html' },
    });
    asserts.assertThrows(
      () => app.ui({}),
      Error,
      'already configured',
    );
    await app.stop();
  });

  it('a registry key outside the closed grammar fails at boot', async () => {
    await asserts.assertRejects(
      () =>
        Application.initialize({
          name: 'tiers-badkey',
          server: { port: 0, hostname: '127.0.0.1' },
          logger: { handlers: [] },
          ui: {
            errorTemplates: {
              '3xx': template(() => html``, 'nope'),
            } as never,
          },
        }),
      Error,
      'closed grammar',
    );
  });
});

describe('rapid.ui error negotiation + personal pages (2026-09 review)', () => {
  const NotFound = template<Record<string, unknown>>(
    (e) => html`<nf status="${String(e.status)}"></nf>`,
    'NotFound',
  );

  it('a browser hitting an unknown URL gets the 404 page; API clients keep the envelope (Accept joins Vary)', async () => {
    const app = await Application.initialize({
      name: 'err-negotiate',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      // The documented per-route-prefer setup: NO app-wide 'html'. The
      // unknown URL has no route to consult — Accept decides.
      ui: { errorTemplates: { 404: NotFound } },
    });
    const browser = await app.fetch(
      new Request('http://app/no-such-page', {
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      }),
    );
    asserts.assertEquals(browser.status, 404);
    asserts.assertStringIncludes(
      browser.headers.get('content-type') ?? '',
      'text/html',
    );
    asserts.assertStringIncludes(await browser.text(), '<nf status="404">');
    asserts.assertStringIncludes(browser.headers.get('vary') ?? '', 'Accept');

    const curl = await app.fetch(
      new Request('http://app/no-such-page', { headers: { accept: '*/*' } }),
    );
    asserts.assertStringIncludes(
      curl.headers.get('content-type') ?? '',
      'application/json',
    );
    asserts.assertEquals((await curl.json()).code, 'RAPID_NOT_FOUND');
    asserts.assertStringIncludes(curl.headers.get('vary') ?? '', 'Accept');
    await app.stop();
  });

  it('without errorTemplates, a template-less 404 stays JSON — Accept is never consulted', async () => {
    const app = await Application.initialize({
      name: 'err-nonegotiate',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: {},
    });
    const browser = await app.fetch(
      new Request('http://app/nope', { headers: { accept: 'text/html' } }),
    );
    asserts.assertStringIncludes(
      browser.headers.get('content-type') ?? '',
      'application/json',
    );
    await browser.body?.cancel();
    await app.stop();
  });

  it('a MATCHED template-less route keeps JSON errors — negotiation is for unmatched requests only', async () => {
    const app = await Application.initialize({
      name: 'err-matched-json',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { errorTemplates: { 404: NotFound, '4xx': NotFound } },
    });
    app.get('/api/users', () => {
      throw new RapidError('RAPID_VALIDATION_FAILED');
    });
    const r = await app.fetch(
      new Request('http://app/api/users', {
        headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
      }),
    );
    asserts.assertEquals(r.status, 400);
    asserts.assertStringIncludes(
      r.headers.get('content-type') ?? '',
      'application/json', // the route's declared shape, whatever Accept says
    );
    asserts.assertEquals((await r.json()).code, 'RAPID_VALIDATION_FAILED');
    // Accept was never consulted → it must not join Vary either.
    asserts.assertEquals(
      /(^|,)\s*accept\s*(,|$)/i.test(r.headers.get('vary') ?? ''),
      false,
    );
    await app.stop();
  });

  it("an explicit stricter cache policy survives the personal error page — 'no-store' is never downgraded", async () => {
    const app = await Application.initialize({
      name: 'err-nostore',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { errorTemplates: { 404: NotFound } },
    });
    app.use(async (ctx, next) => {
      if (ctx.type === 'HTTP') ctx.setHeader('cache-control', 'no-store');
      await next();
    });
    const r = await app.fetch(
      new Request('http://app/nope', {
        headers: { accept: 'text/html', cookie: 'csrf=tok' },
      }),
    );
    asserts.assertEquals(r.status, 404);
    asserts.assertStringIncludes(
      r.headers.get('content-type') ?? '',
      'text/html',
    );
    asserts.assertEquals(r.headers.get('cache-control'), 'no-store');
    await r.body?.cancel();
    await app.stop();
  });

  it('an identity-bearing page (csrf token in view) stamps Vary: Cookie + Cache-Control: private', async () => {
    const Page = template<Record<string, unknown>>(
      () => html`<p>hi</p>`,
      'Page',
    );
    const app = await Application.initialize({
      name: 'personal-page',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html' },
    });
    app.get('/p', { template: Page }, () => ({ content: {} }));
    // No csrf cookie, no view projection → cacheable exactly as before.
    const anon = await app.fetch(new Request('http://app/p'));
    asserts.assertEquals(/cookie/i.test(anon.headers.get('vary') ?? ''), false);
    asserts.assertEquals(anon.headers.get('cache-control'), null);
    await anon.body?.cancel();
    // A csrf cookie exposes view.csrfToken → the page is per-user: a
    // shared cache must never hand one user's token to another.
    const identified = await app.fetch(
      new Request('http://app/p', { headers: { cookie: 'csrf=tok' } }),
    );
    asserts.assertStringIncludes(
      identified.headers.get('vary') ?? '',
      'Cookie',
    );
    asserts.assertEquals(identified.headers.get('cache-control'), 'private');
    await identified.body?.cancel();
    await app.stop();
  });

  it('a view projection makes EVERY templated page personal (Vary: Cookie)', async () => {
    const Page = template<Record<string, unknown>>(
      (_d, view) =>
        html`<who>${String((view as { who?: string }).who ?? 'guest')}</who>`,
      'Who',
    );
    const app = await Application.initialize({
      name: 'personal-view',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: {
        prefer: 'html',
        view: (ctx) => ({
          who: ctx.type === 'HTTP' ? ctx.cookies['who'] : undefined,
        }),
      },
    });
    app.get('/p', { template: Page }, () => ({ content: {} }));
    const res = await app.fetch(
      new Request('http://app/p', { headers: { cookie: 'who=abhinav' } }),
    );
    asserts.assertStringIncludes(await res.text(), '<who>abhinav</who>');
    asserts.assertStringIncludes(res.headers.get('vary') ?? '', 'Cookie');
    asserts.assertEquals(res.headers.get('cache-control'), 'private');
    await app.stop();
  });
});

describe('rapid.ui error negotiation — both directions (2026-09 review)', () => {
  it('in a pages-first app with errorTemplates, a JSON client hitting an unknown URL keeps the envelope; a browser gets the page', async () => {
    const Oops = template<Record<string, unknown>>(
      (d) => html`<b>${String(d.status)}</b>`,
      'Oops',
    );
    const app = await Application.initialize({
      name: 'neg-both',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { prefer: 'html', errorTemplates: { default: Oops } },
    });
    const json = await app.fetch(
      new Request('http://app/nope', {
        headers: { accept: 'application/json' },
      }),
    );
    asserts.assertEquals(json.status, 404);
    asserts.assertEquals(json.headers.get('content-type'), 'application/json');
    asserts.assertStringIncludes(json.headers.get('vary') ?? '', 'Accept');
    await json.body?.cancel();
    const page = await app.fetch(
      new Request('http://app/nope', {
        headers: { accept: 'text/html,*/*;q=0.8' },
      }),
    );
    asserts.assertEquals(
      page.headers.get('content-type'),
      'text/html; charset=UTF-8',
    );
    asserts.assertEquals(await page.text(), '<b>404</b>');
    // curl's `*/*` → the server's first offer, JSON.
    const any = await app.fetch(
      new Request('http://app/nope', { headers: { accept: '*/*' } }),
    );
    asserts.assertEquals(any.headers.get('content-type'), 'application/json');
    await any.body?.cancel();
    await app.stop();
  });
});

describe('rapid.ui.represent — notice', () => {
  /** Renders the list, plus `view.notice` when the bag carries one. */
  const Noted = template<{ items: string[] }>(
    (d, view) =>
      html`<ul>${d.items.map((i) => html`<li>${i}</li>`)}</ul>${
        view.notice === undefined
          ? ''
          : html`<output class="${view.notice.kind}">${view.notice.text}</output>`
      }`,
    'Noted',
  );
  const swap = { 'rapid-swap': '1' };

  it('a swap sends the notice as an ASCII-only JSON header that parses back, kind defaulted; the fragment gets no view.notice', async () => {
    const app = await make();
    app.post('/save', { template: Noted }, () => ({
      content: { items: ['a'] },
      notice: { text: 'enregistré ✓\r\nx' },
    }));
    app.post('/refuse', { template: Noted }, () => ({
      status: 422,
      content: { items: [] },
      notice: { text: 'Fix the name', kind: 'error' },
    }));
    const res = await app.fetch(
      new Request('http://app/save', { method: 'POST', headers: swap }),
    );
    const raw = res.headers.get('rapid-notice')!;
    asserts.assertMatch(raw, /^[\x20-\x7e]+$/);
    asserts.assertEquals(JSON.parse(raw), {
      text: 'enregistré ✓\r\nx',
      kind: 'info',
    });
    asserts.assertEquals(await res.text(), '<ul><li>a</li></ul>');
    // A form's own refusal, swapped in under data-swap-status, keeps it.
    const refused = await app.fetch(
      new Request('http://app/refuse', { method: 'POST', headers: swap }),
    );
    asserts.assertEquals(refused.status, 422);
    asserts.assertEquals(
      JSON.parse(refused.headers.get('rapid-notice')!),
      { text: 'Fix the name', kind: 'error' },
    );
    await refused.body?.cancel();
    await app.stop();
  });

  it('a page gets view.notice, escaped, and goes out private with Vary: Cookie', async () => {
    const app = await make();
    app.get('/p', { template: { render: Noted, prefer: 'html' } }, () => ({
      content: { items: [] },
      notice: { text: '<b>done</b>', kind: 'success' },
    }));
    const res = await app.fetch(new Request('http://app/p'));
    asserts.assertEquals(
      await res.text(),
      '<ul></ul><output class="success">&lt;b&gt;done&lt;/b&gt;</output>',
    );
    asserts.assertEquals(res.headers.get('rapid-notice'), null);
    asserts.assertEquals(res.headers.get('cache-control'), 'private');
    asserts.assertStringIncludes(res.headers.get('vary') ?? '', 'Cookie');
    await app.stop();
  });

  it('a malformed notice is RAPID_RESPONSE_INVALID, a well-formed one beside a redirect without a secret is RAPID_CONFIG — a JSON reply drops it unchecked', async () => {
    const app = await Application.initialize({
      name: 'notice-invalid',
      mode: 'DEVELOPMENT',
      server: { port: 0, hostname: '127.0.0.1', requireResponse: false },
      logger: { handlers: [] },
    });
    const replies: Record<string, RapidContextResponse> = {
      '/kind': {
        content: { items: [] },
        notice: { text: 'x', kind: 'loud' as 'info' },
      },
      '/empty': { content: { items: [] }, notice: { text: '' } },
      '/long': { content: { items: [] }, notice: { text: 'x'.repeat(257) } },
      '/max': { content: { items: [] }, notice: { text: 'x'.repeat(256) } },
      '/both': { content: '', redirect: '/x', notice: { text: 'Saved' } },
      '/bad-flash': {
        content: '',
        redirect: '/x',
        notice: { text: 'x', kind: 'loud' as 'info' },
      },
    };
    for (const [path, reply] of Object.entries(replies)) {
      app.get(path, { template: Noted }, () => reply);
    }
    const failure = async (path: string, headers: Record<string, string>) => {
      const res = await app.fetch(
        new Request(`http://app${path}`, { headers, redirect: 'manual' }),
      );
      const body = await res.json() as { code?: string; message: string };
      return [res.status, body.code, body.message] as const;
    };
    for (
      const [path, part] of [
        ['/kind', 'kind'],
        ['/empty', 'text'],
        ['/long', 'text'],
        ['/bad-flash', 'kind'],
      ] as const
    ) {
      const [status, code, message] = await failure(path, swap);
      asserts.assertEquals([status, code], [500, 'RAPID_RESPONSE_INVALID']);
      asserts.assertStringIncludes(message, `notice's ${part}`);
    }
    const max = await app.fetch(
      new Request('http://app/max', { headers: swap }),
    );
    asserts.assertEquals(max.status, 200);
    await max.body?.cancel();
    // Both faces need the secret that signs the flash, and say so.
    for (const headers of [swap, {}]) {
      const [status, code, message] = await failure('/both', headers);
      asserts.assertEquals([status, code], [500, 'RAPID_CONFIG']);
      asserts.assertStringIncludes(message, 'notice beside a redirect');
      asserts.assertStringIncludes(message, '`secret`');
    }
    // prefer 'json' without a swap: JSON out, the notice never looked at.
    const json = await app.fetch(new Request('http://app/kind'));
    asserts.assertEquals(json.status, 200);
    asserts.assertEquals(await json.json(), { items: [] });
    await app.stop();
  });

  /** An app that signs the flash: `/save` redirects with a notice, `/done` is a page. */
  const flashApp = async () => {
    const app = await Application.initialize({
      name: 'notice-flash',
      secret: 'notice-secret-0123456789-abcdefghijk',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
    });
    app.post('/save', { template: Noted }, () => ({
      content: '',
      redirect: '/done',
      notice: { text: '<b>Saved</b>', kind: 'success' },
    }));
    app.get('/done', { template: { render: Noted, prefer: 'html' } }, () => ({
      content: { items: [] },
    }));
    return app;
  };
  /** The response's Set-Cookie line for the flash cookie. */
  const setCookie = (res: Response) =>
    res.headers.getSetCookie().find((c) => c.startsWith('rapid-notice='));
  /** Save, then return the flash cookie as a request would carry it. */
  const flashed = async (app: Application) => {
    const res = await app.fetch(
      new Request('http://app/save', { method: 'POST', redirect: 'manual' }),
    );
    await res.body?.cancel();
    return setCookie(res)!.split(';')[0]!;
  };
  const SHOWN = '<output class="success">&lt;b&gt;Saved&lt;/b&gt;</output>';

  it('a notice beside a redirect rides a signed one-shot cookie: 302 on a navigation, 200 + the redirect header on a swap', async () => {
    const app = await flashApp();
    for (
      const [headers, status] of [[{}, 302], [swap, 200]] as const
    ) {
      const res = await app.fetch(
        new Request('http://app/save', {
          method: 'POST',
          headers,
          redirect: 'manual',
        }),
      );
      asserts.assertEquals(res.status, status);
      asserts.assertEquals(
        res.headers.get(status === 302 ? 'location' : 'rapid-redirect'),
        '/done',
      );
      const cookie = setCookie(res)!;
      asserts.assertMatch(cookie, /^rapid-notice=[^;]+\.[0-9a-f]{64};/);
      for (
        const attr of [
          'Max-Age=60',
          'Path=/',
          'Secure',
          'HttpOnly',
          'SameSite=Lax',
        ]
      ) {
        asserts.assertStringIncludes(cookie, `; ${attr}`);
      }
      asserts.assertEquals(res.headers.get('cache-control'), 'private');
      // The swap redirect hands no notice header to the runtime.
      asserts.assertEquals(res.headers.get('rapid-notice'), null);
      await res.body?.cancel();
    }
    await app.stop();
  });

  it('the next page shows the flash, escaped, and clears it; a fragment, a JSON reply or a redirect leaves it', async () => {
    const app = await flashApp();
    app.get('/data', { template: Noted }, () => ({ content: { items: [] } }));
    app.get('/away', { template: Noted }, () => ({
      content: '',
      redirect: '/done',
    }));
    const cookie = await flashed(app);
    for (
      const [path, headers] of [
        ['/done', swap],
        ['/data', {}],
        ['/away', {}],
      ] as const
    ) {
      const res = await app.fetch(
        new Request(`http://app${path}`, {
          headers: { ...headers, cookie },
          redirect: 'manual',
        }),
      );
      asserts.assertEquals(setCookie(res), undefined, path);
      asserts.assertFalse((await res.text()).includes('Saved'), path);
    }
    const page = await app.fetch(
      new Request('http://app/done', { headers: { cookie } }),
    );
    asserts.assertEquals(await page.text(), `<ul></ul>${SHOWN}`);
    asserts.assertMatch(
      setCookie(page)!,
      /^rapid-notice=;.*Max-Age=0.*Path=\//,
    );
    asserts.assertEquals(page.headers.get('cache-control'), 'private');
    asserts.assertStringIncludes(page.headers.get('vary') ?? '', 'Cookie');
    await app.stop();
  });

  it("a tampered or garbled flash is never shown, and the page clears it; a reply's own notice wins over the flash, which is cleared too", async () => {
    const app = await flashApp();
    app.get('/own', { template: { render: Noted, prefer: 'html' } }, () => ({
      content: { items: [] },
      notice: { text: 'Own' },
    }));
    const cookie = await flashed(app);
    for (
      const forged of [
        cookie.replace('Saved', 'Paid!'),
        'rapid-notice=garbage',
      ]
    ) {
      const res = await app.fetch(
        new Request('http://app/done', { headers: { cookie: forged } }),
      );
      asserts.assertEquals(await res.text(), '<ul></ul>', forged);
      asserts.assertMatch(setCookie(res)!, /^rapid-notice=;.*Max-Age=0/);
      // A Set-Cookie must not come out of a shared cache.
      asserts.assertEquals(res.headers.get('cache-control'), 'private');
    }
    const own = await app.fetch(
      new Request('http://app/own', { headers: { cookie } }),
    );
    asserts.assertEquals(
      await own.text(),
      '<ul></ul><output class="info">Own</output>',
    );
    asserts.assertMatch(setCookie(own)!, /^rapid-notice=;.*Max-Age=0/);
    await app.stop();
  });
});
