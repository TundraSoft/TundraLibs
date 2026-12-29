/**
 * @fileoverview The OPT-IN history module — a third string-served script
 * (`ui.history: true` → `/__rapid/history.js`) that gives swap
 * navigation a working address bar and back button. NO DOM cache, ever:
 * a popstate RE-FETCHES the recorded URL into the recorded region (a
 * full navigation when the region is gone), so what back shows is
 * always what the server would serve — auth, etag, and `Vary` stay in
 * the path, and the snapshot-cache bug class (stale widgets, re-run
 * scripts) cannot exist here.
 *
 * Pushes are PER-INTERACTION opt-in, never automatic: `data-push` on a
 * `data-action` element (value optional — a page URL to push instead of
 * the fetched one), or `rapid.history.push(url, target, opts?)`
 * programmatically. The documented contract: only push URLs that are
 * themselves page routes (`prefer: 'html'`) — rapid's same-route
 * duality then makes reload/deep-link land on the full page, the
 * footgun htmx's `hx-push-url` is famous for. One history-bearing
 * region per page; the swapped node must carry an `id` (the restore
 * address).
 *
 * `document.title` syncs from the `rapid:swapped` detail's `title`
 * (the representer's `rapid-title` header) on pushed and restored
 * swaps only — an ordinary widget swap never retitles the tab.
 *
 * @module
 */

import { scriptEtag, SUBMIT_TO } from './ui.ts';

/**
 * The history module. Load-order-safe with the runtime and the live
 * bridge (each replaces `window.rapid` with a frozen merged copy; this
 * one only ADDS `rapid.history`). API: `rapid.history.push(url, target,
 * opts?)` — a `rapid.swap` that also pushes (opts.swap forwarded;
 * `opts.url` overrides the pushed URL). Declarative: `data-push` beside
 * `data-action`.
 */
export const UI_HISTORY: string = `(() => {
  if (window.rapid && window.rapid.history) return;
  const doc = document;
  // The page entry's restore target — a NAVIGATION url (hash included),
  // unlike fetch urls: losing the anchor on back-to-start would land the
  // user at the top of the page they started on.
  const initial = location.pathname + location.search + location.hash;
  // The interaction that WANTS a push — armed by a data-push click or
  // history.push(), consumed by the matching rapid:swapped. Last-write-
  // wins, mirroring the runtime's per-target request semantics.
  let pending = null;
  let restoring = false;
  // Which popstate restore is current: a superseded restore's settle
  // must not navigate the page to ITS entry once a newer one took over.
  let restoreGen = 0;

  const arm = (url, pushUrl, query) => {
    pending = { url, pushUrl: pushUrl || null, query: query === true };
  };
  // A GET form's request URL carries its fields as the query string, so
  // its arm matches on the path alone.
  const bare = (url) => String(url).split('#')[0].split('?')[0];
  const armedFor = (url) =>
    pending !== null &&
    (pending.url === url || (pending.query && bare(pending.url) === bare(url)));

  ${SUBMIT_TO}

  // Capture phase: runs BEFORE the runtime's own listeners, so the
  // pending marker is set when the swap starts.
  doc.addEventListener('click', (e) => {
    if (e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const el = e.target instanceof Element
      ? e.target.closest('[data-action]')
      : null;
    if (el && el.dataset.push !== undefined && el.tagName !== 'FORM') {
      arm(el.dataset.action, el.dataset.push);
    }
  }, true);
  doc.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    const form = e.target;
    if (
      form instanceof HTMLFormElement && form.dataset.action &&
      form.dataset.push !== undefined
    ) {
      const { url, method } = submitTo(form, e.submitter);
      if (method === 'dialog') return; // sends nothing
      arm(url, form.dataset.push, method === 'get');
    }
  }, true);
  // The arm is set BEFORE the runtime decides whether to send. Every
  // no-request exit (a refused origin, a dropped non-GET, no target)
  // sends nothing and emits nothing — so the arm is bounded by the NEXT
  // request instead: one for a different URL disarms it, and an error
  // outcome disarms it, so a later unrelated swap can never consume a
  // stale arm and rewrite the address bar.
  doc.addEventListener('rapid:request', (e) => {
    const detail = e.detail || {};
    if (pending && !armedFor(detail.url)) pending = null;
  });
  doc.addEventListener('rapid:error', () => {
    pending = null;
  });

  doc.addEventListener('rapid:swapped', (e) => {
    const detail = e.detail || {};
    if (restoring) {
      // A back/forward re-fetch landed — sync the tab title, push nothing.
      restoring = false;
      if (detail.title) doc.title = detail.title;
      return;
    }
    if (!armedFor(detail.url)) return;
    const armed = pending;
    pending = null;
    if (detail.method && detail.method !== 'GET') {
      // A POST's action URL is not an address — restoring the entry
      // would GET the action (a 405, then a full-page error). Only GET
      // swaps are pushable.
      console.warn('[rapid.history] only GET swaps are pushable');
      return;
    }
    if (detail.swap === 'append' || detail.swap === 'prepend') {
      // Restoring an append would re-append: the runtime refuses to key
      // these as refresh sources for the same reason.
      console.warn('[rapid.history] append/prepend swaps are not pushable');
      return;
    }
    const region = e.target;
    if (!(region instanceof Element) || !region.id) {
      // No id, no restore address — refuse the push rather than mint an
      // entry back can never honour.
      console.warn('[rapid.history] swapped region needs an id to push');
      return;
    }
    // CSS.escape: a legal HTML id ('2024-q3', 'a.b') is not a legal bare
    // selector — unescaped, popstate would throw or select the wrong node.
    const target = '#' + CSS.escape(region.id);
    try {
      // First push: stamp the INITIAL entry — page: true, because its
      // URL is a full PAGE, and re-fetching a page as a fragment would
      // nest the whole page inside the region. Back-to-start is an
      // honest full navigation instead.
      if (!history.state || !history.state.__rapidHistory) {
        history.replaceState(
          { __rapidHistory: { url: initial, page: true } },
          '',
        );
      }
      history.pushState(
        {
          __rapidHistory: {
            url: detail.url,
            target,
            swap: detail.swap,
            swapStatus: detail.swapStatus,
          },
        },
        '',
        armed.pushUrl || detail.url,
      );
    } catch (error) {
      // pushState throws on a cross-origin/invalid URL — the swap
      // already landed; a refused address must not also kill back
      // navigation for the rest of the session.
      console.warn('[rapid.history] pushState refused:', error);
      return;
    }
    if (detail.title) doc.title = detail.title;
  });

  addEventListener('popstate', (e) => {
    // Only OUR entries — anything else (a hash change, another
    // library's state) keeps the browser's default behavior.
    const entry = e.state && e.state.__rapidHistory;
    if (!entry) return;
    if (entry.page) {
      // A page entry (the pre-push start) restores by NAVIGATION — its
      // URL serves a whole page, not a region's fragment. replace(),
      // not assign(): the traversal already landed on this entry, and
      // an assign would PUSH (truncating the forward stack and minting
      // a spurious extra entry).
      location.replace(entry.url);
      return;
    }
    let region = null;
    try { region = doc.querySelector(entry.target); }
    catch { /* an unparsable stored selector → full navigation below */ }
    if (!region || !window.rapid || !window.rapid.swap) {
      // The region is gone (an outer swap replaced the shell) — a full
      // navigation is the honest restore.
      location.assign(entry.url);
      return;
    }
    restoring = true;
    const gen = ++restoreGen;
    // The recorded swapStatus too: a swap a listed status let through
    // would otherwise come back as an error and a full reload.
    const opts = { swap: entry.swap, swapStatus: entry.swapStatus };
    window.rapid.swap(entry.url, region, opts).then((ok) => {
      // A newer popstate superseded this one (its request was aborted, so
      // ok is false exactly as it would be for a real failure) — the
      // newer restore owns the outcome now.
      if (gen !== restoreGen) return;
      if (!ok) {
        restoring = false;
        location.assign(entry.url);
      }
    });
  });

  window.rapid = Object.freeze(Object.assign({}, window.rapid, {
    history: Object.freeze({
      // A rapid.swap that also pushes: opts.swap forwards; opts.url
      // overrides the pushed URL (else the fetched one).
      push(url, target, opts) {
        arm(url, opts && opts.url);
        return window.rapid.swap(url, target, opts || {});
      },
    }),
  }));
})();
`;

/** Strong content-keyed ETag for the served history module. */
export const UI_HISTORY_ETAG: string = scriptEtag('rapid-history', UI_HISTORY);
