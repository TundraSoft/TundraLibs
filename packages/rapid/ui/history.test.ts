/**
 * @fileoverview The history module — the served route (gated, cached),
 * and the script source's pinned invariants (no DOM runner in CI — the
 * string is asserted directly, same honest limit as the runtime's).
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { UI_HISTORY, UI_HISTORY_ETAG } from './history.ts';
import { UI_RUNTIME } from './ui.ts';

describe('rapid.ui.history', () => {
  it('ui.history: true serves the module with the runtime caching contract; absent, the route does not exist', async () => {
    const on = await Application.initialize({
      name: 'history-on',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: { history: true },
    });
    const res = await on.fetch(new Request('http://app/__rapid/history.js'));
    asserts.assertEquals(res.headers.get('etag'), UI_HISTORY_ETAG);
    asserts.assertEquals(res.headers.get('cache-control'), 'no-cache');
    asserts.assertEquals(await res.text(), UI_HISTORY);
    const revalidated = await on.fetch(
      new Request('http://app/__rapid/history.js', {
        headers: { 'if-none-match': UI_HISTORY_ETAG },
      }),
    );
    asserts.assertEquals(revalidated.status, 304);
    await on.stop();

    const off = await Application.initialize({
      name: 'history-off',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      ui: {},
    });
    const missing = await off.fetch(
      new Request('http://app/__rapid/history.js'),
    );
    asserts.assertEquals(missing.status, 404);
    await missing.body?.cancel();
    await off.stop();
  });

  it('the module source keeps its pinned invariants', () => {
    // Must PARSE — substring pins alone would pass a syntax regression.
    new Function(UI_HISTORY);
    // No inline handlers — CSP `script-src 'self'` must suffice.
    asserts.assertEquals(/\son\w+\s*=\s*["']/.test(UI_HISTORY), false);
    // Push is per-interaction opt-in: the data-push attribute (capture
    // phase, before the runtime's own listeners) and history.push().
    asserts.assertStringIncludes(UI_HISTORY, 'dataset.push !== undefined');
    asserts.assertStringIncludes(UI_HISTORY, '}, true);');
    asserts.assertStringIncludes(UI_HISTORY, 'push(url, target, opts)');
    // Entries are OURS only — marker-keyed state; foreign popstate is
    // left to the browser.
    asserts.assertStringIncludes(UI_HISTORY, '__rapidHistory');
    asserts.assertStringIncludes(UI_HISTORY, 'if (!entry) return;');
    // NO DOM cache: restore is a re-fetch via rapid.swap, with a full
    // navigation fallback when the region is gone or the swap fails.
    asserts.assertEquals(UI_HISTORY.includes('innerHTML'), false);
    asserts.assertStringIncludes(UI_HISTORY, 'window.rapid.swap(entry.url');
    asserts.assertStringIncludes(UI_HISTORY, 'location.assign(entry.url)');
    // A push needs a restore address — an id-less region refuses it.
    asserts.assertStringIncludes(UI_HISTORY, 'region.id');
    // Only GET swaps push — restoring a POST action URL would 405.
    asserts.assertStringIncludes(UI_HISTORY, "detail.method !== 'GET'");
    // The initial entry is stamped once, as a PAGE entry: back-to-start
    // is a full navigation, never the page fetched as a fragment into
    // the region (nested UI).
    asserts.assertStringIncludes(UI_HISTORY, 'history.replaceState');
    asserts.assertStringIncludes(UI_HISTORY, 'page: true');
    asserts.assertStringIncludes(UI_HISTORY, 'if (entry.page) {');
    // The page entry's url is a NAVIGATION target: hash preserved, and
    // restored via replace() (assign would push and truncate forward).
    asserts.assertStringIncludes(
      UI_HISTORY,
      'location.pathname + location.search + location.hash',
    );
    asserts.assertStringIncludes(UI_HISTORY, 'location.replace(entry.url)');
    // pushState can throw (cross-origin/invalid URL) — guarded, so a
    // refused address can't kill back navigation.
    asserts.assertStringIncludes(UI_HISTORY, 'pushState refused');
    // Title sync from the enriched rapid:swapped detail — pushed and
    // restored swaps only (a widget swap never retitles the tab).
    asserts.assertStringIncludes(UI_HISTORY, 'doc.title = detail.title');
    // Idempotent under a double load, like the live bridge.
    asserts.assertStringIncludes(
      UI_HISTORY,
      'if (window.rapid && window.rapid.history) return;',
    );
  });
});

describe('rapid.ui.history — restore selector', () => {
  it('escapes the region id (a legal HTML id like 2024-q3 is not a legal bare selector) and guards the restore lookup', () => {
    asserts.assertStringIncludes(UI_HISTORY, "'#' + CSS.escape(region.id)");
    asserts.assertStringIncludes(
      UI_HISTORY,
      'try { region = doc.querySelector(entry.target); }',
    );
  });
});

describe('rapid.ui.history — form push', () => {
  /** Runs the real module against the few browser globals a push touches:
   * submits the form, then reports the runtime's request and its swap. */
  const push = (
    dataset: Record<string, string>,
    button: Record<string, string>,
    detail: { url: string; method: string },
  ) => {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const pushed: string[] = [];
    class FakeElement {
      constructor(public dataset: Record<string, string>, public id = '') {}
    }
    const globals = {
      window: {},
      document: {
        addEventListener: (type: string, fn: (e: unknown) => void) =>
          (listeners[type] ??= []).push(fn),
      },
      addEventListener: () => {},
      location: { pathname: '/', search: '', hash: '' },
      history: {
        state: null,
        replaceState: () => {},
        pushState: (_s: unknown, _t: string, url: string) => pushed.push(url),
      },
      CSS: { escape: (id: string) => id },
      Element: FakeElement,
      HTMLFormElement: FakeElement,
    };
    new Function(...Object.keys(globals), UI_HISTORY)(
      ...Object.values(globals),
    );
    const fire = (type: string, event: unknown) => {
      for (const fn of listeners[type] ?? []) fn(event);
    };
    fire('submit', {
      defaultPrevented: false,
      target: new FakeElement(dataset),
      submitter: { getAttribute: (name: string) => button[name] ?? null },
    });
    fire('rapid:request', { detail });
    fire('rapid:swapped', { detail, target: new FakeElement({}, 'results') });
    return pushed;
  };

  it('pushes a GET form swap whose URL gained a query string', () => {
    asserts.assertEquals(
      push({ action: '/search', method: 'get', push: '' }, {}, {
        url: '/search?q=hi',
        method: 'GET',
      }),
      ['/search?q=hi'],
    );
  });

  it("pushes the address of the pressed button's formaction and formmethod", () => {
    asserts.assertEquals(
      push(
        { action: '/search', push: '' },
        { formaction: '/search/all', formmethod: 'get' },
        { url: '/search/all?q=hi', method: 'GET' },
      ),
      ['/search/all?q=hi'],
    );
  });

  it('a formmethod="dialog" button sends nothing, so a later swap of the same address is not pushed', () => {
    asserts.assertEquals(
      push({ action: '/search', push: '' }, { formmethod: 'dialog' }, {
        url: '/search',
        method: 'GET',
      }),
      [],
    );
  });
});

describe('rapid.ui.history — restoring a swap a listed status allowed', () => {
  it('Back re-fetches with the swapStatus the pushed swap had, so the listed status swaps again instead of reloading', async () => {
    // The real runtime and history module together, against the browser
    // globals a push and a restore touch. Events reach the document
    // listeners with the element as target, as a bubbling event would.
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    let popstate: (e: unknown) => void = () => {};
    const pushed: unknown[] = [];
    const navigated: string[] = [];
    class FakeElement {
      dataset: Record<string, string> = {};
      innerHTML = '';
      events: string[] = [];
      constructor(public id = '') {}
      setAttribute(): void {}
      removeAttribute(): void {}
      contains(): boolean {
        return false;
      }
      matches(): boolean {
        return false;
      }
      querySelectorAll(): unknown[] {
        return [];
      }
      dispatchEvent(event: CustomEvent): boolean {
        this.events.push(event.type);
        for (const fn of listeners[event.type] ?? []) {
          fn({ detail: event.detail, target: this });
        }
        return true;
      }
    }
    const region = new FakeElement('results');
    const window: {
      rapid?: {
        history: {
          push(url: string, target: unknown, opts: unknown): Promise<boolean>;
        };
      };
    } = {};
    const globals = {
      window,
      document: {
        body: { dataset: {} },
        cookie: '',
        readyState: 'complete',
        activeElement: null,
        title: '',
        addEventListener: (type: string, fn: (e: unknown) => void) =>
          (listeners[type] ??= []).push(fn),
        querySelector: (selector: string) =>
          selector === '#results' ? region : null,
        querySelectorAll: () => [],
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        if (type === 'popstate') popstate = fn;
      },
      location: {
        href: 'https://app.test/search',
        origin: 'https://app.test',
        pathname: '/search',
        search: '',
        hash: '',
        assign: (url: string) => navigated.push(url),
        replace: (url: string) => navigated.push(url),
      },
      history: {
        state: null,
        replaceState: () => {},
        pushState: (state: unknown) => pushed.push(state),
      },
      CSS: { escape: (id: string) => id },
      Element: FakeElement,
      HTMLFormElement: class {},
      // A settled stand-in for a Response: the swap lands within one tick.
      fetch: () =>
        Promise.resolve({
          ok: false,
          status: 422,
          url: '',
          headers: new Headers({ 'content-type': 'text/html' }),
          text: () => Promise.resolve('<p>No match.</p>'),
        }),
    };
    for (const script of [UI_RUNTIME, UI_HISTORY]) {
      new Function(...Object.keys(globals), script)(...Object.values(globals));
    }

    const swapped = await window.rapid!.history.push('/search?q=zz', region, {
      swapStatus: [422],
    });
    asserts.assertEquals(swapped, true);
    asserts.assertEquals(pushed.length, 1);

    region.innerHTML = '';
    region.events = [];
    popstate({ state: pushed[0] });
    await new Promise((r) => setTimeout(r, 0));
    asserts.assertEquals(navigated, []);
    asserts.assertEquals(region.events, ['rapid:request', 'rapid:swapped']);
    asserts.assertEquals(region.innerHTML, '<p>No match.</p>');
  });
});
