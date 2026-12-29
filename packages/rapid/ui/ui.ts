/**
 * @fileoverview The client runtime — shipped as a STRING constant and
 * served at the configured `ui.runtimePath` (no file read → works on
 * Workers and with `app.fetch()`). One delegated `click` + one `submit`
 * listener over `data-action` elements; no inline handlers anywhere
 * (`script-src 'self'` suffices). Requests carry `rapid-swap: 1` — the
 * only header the representer reads — plus `Accept: text/html` as a
 * courtesy to intermediaries (not consulted server-side).
 *
 * The programmatic surface is TWO functions — `window.rapid.swap(url,
 * target, opts?)` and `window.rapid.refresh(target)` — the sanctioned
 * way for app code to trigger (and repeat) swaps, e.g. multi-region
 * updates from a `rapid:swapped` listener, without synthesizing clicks.
 * Everything else (polling, transitions) stays app-JS-over-events by
 * design — the attribute surface is frozen; `data-load` (2026-09, the
 * declarative lazy region) is its one recorded addition, see
 * DESIGN.md, "The UI layer" (layout tiers).
 *
 * Invariants pinned by `ui.test.ts` over this source string: the exact
 * header names, the same-origin `rapid-redirect` guard, the csrf echo,
 * the frozen `window.rapid`, and the absence of inline handlers.
 *
 * @module
 */

import { djb2 } from '../utils/hash.ts';

/**
 * Where submitting a `data-action` form goes, spliced into the runtime and
 * the history module: the address the module arms must be the one the
 * runtime requests. The pressed button's `formaction` / `formmethod` win,
 * read as ATTRIBUTES — the `formAction` property is the page's address when
 * the attribute is absent.
 */
export const SUBMIT_TO: string = `const submitTo = (form, button) => {
    const action = button ? button.getAttribute('formaction') : null;
    const method = button ? button.getAttribute('formmethod') : null;
    return {
      // As in the browser: an empty formaction is the page's own address,
      // and a formmethod that is not post or dialog is a GET.
      url: action === null ? form.dataset.action : action || location.href,
      method: method === null
        ? (form.dataset.method || 'post').toLowerCase()
        : (/^(post|dialog)$/i.test(method) ? method.toLowerCase() : 'get'),
    };
  };`;

/**
 * The swap runtime. Attributes: `data-action` (URL), `data-method`
 * (default `get`; forms default `post`; a GET form sends its fields as
 * the query string, replacing any on the action, like a native form; the
 * pressed button's `formaction` / `formmethod` win over both, and a
 * `formmethod="dialog"` button is left to the browser),
 * `data-target` (selector;
 * default: the element itself), `data-swap` = `replace` (default) |
 * `outer` | `append` | `prepend`, `data-swap-status` (statuses besides
 * 2xx whose HTML reply swaps too, e.g. `"400 422"` for a form that answers
 * its own refusal with the form again; never rapid's own error page,
 * which the server marks `rapid-error`), `data-load` (present → the element
 * fetches its own action on DOM ready, or right after the swap that
 * inserted it — a lazy region; GET only), `data-compose` (on a
 * `data-load` placeholder a composed page emitted: ONE fetch per distinct
 * action URL however many placeholders share it, and the response's
 * top-level `[data-part]` elements each replace the placeholder of the
 * same name instead of swapping into the loader). The `csrf` cookie is echoed as
 * `x-csrf-token` (names overridable via `data-csrf-cookie` /
 * `data-csrf-header` on `<body>`; a renamed `ui.swapHeader` /
 * `ui.redirectHeader` / `ui.noticeHeader` is followed via
 * `data-swap-header` / `data-redirect-header` / `data-notice-header`
 * likewise). The target carries `aria-busy="true"`
 * while its request is in flight. Emits `rapid:request` (`{ url,
 * method }`) as a request leaves, `rapid:swapped` after a
 * successful swap (a listed status included; check `status`) — detail
 * `{ status, url, method, swap, swapStatus?, title? }`, the
 * full swap identity (`swapStatus` as the swap was given it, `title`
 * decoded from the server's `rapid-title` header when present) so
 * listeners and the history module never re-derive it — `rapid:notice`
 * (`{ text, kind }`, on the same node, after `rapid:swapped`) when the
 * swap's reply carried a notice header, `rapid:error`
 * (with `{ status, body }`) when the
 * response is not swappable HTML, and `rapid:progress` (`{ url, loaded,
 * total }`) while a file upload streams out; honours `rapid-redirect` to
 * relative / same-origin URLs only.
 *
 * Programmatic: `window.rapid.swap(url, target, { method?, swap?,
 * swapStatus?, body? })` — `target` a selector or Element, `swapStatus`
 * the list `data-swap-status` gives; resolves `true` when the
 * swap happened, `false` otherwise (error event fired, redirect
 * followed, or no such target) — and `window.rapid.refresh(target)`,
 * which re-fetches the last GET fragment swapped into `target` with the
 * same `swap` and `swapStatus`.
 */
export const UI_RUNTIME: string = `(() => {
  if (window.rapid && window.rapid.swap) return; // idempotent double load
  const doc = document;
  const cfg = doc.body ? doc.body.dataset : {};
  const CSRF_COOKIE = cfg.csrfCookie || 'csrf';
  const CSRF_HEADER = cfg.csrfHeader || 'x-csrf-token';
  const SWAP_HEADER = cfg.swapHeader || 'rapid-swap';
  const REDIRECT_HEADER = cfg.redirectHeader || 'rapid-redirect';
  const NOTICE_HEADER = cfg.noticeHeader || 'rapid-notice';

  const cookie = (name) => {
    const escaped = name.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
    const match = doc.cookie.match(new RegExp('(?:^|; )' + escaped + '=([^;]*)'));
    if (!match) return undefined;
    try { return decodeURIComponent(match[1]); } catch { return match[1]; }
  };

  // Replace and hand back { node, extras }: node is what rapid:swapped
  // fires on — for 'outer' the REPLACEMENT (the original is detached, so
  // an event on it could never bubble) — and extras the sibling roots
  // an 'outer' swap produced beyond the first, so a fragment with several
  // top-level elements has ALL its lazy regions loaded. Returned, not
  // kept in shared state: two swaps in flight at once (View Transitions
  // suspend between apply and use) must never read each other's list.
  const apply = (target, mode, markup) => {
    if (mode === 'outer') {
      const parent = target.parentNode;
      const prev = target.previousSibling;
      const after = target.nextSibling;
      target.outerHTML = markup;
      // *Element* walk, bounded by the swap's own end marker: markup may
      // open with whitespace, and an EMPTY fragment (the delete-row
      // idiom) must not hand back the unrelated element that followed.
      const roots = [];
      for (
        let n = prev ? prev.nextSibling : parent && parent.firstChild;
        n && n !== after;
        n = n.nextSibling
      ) {
        if (n instanceof Element) roots.push(n);
      }
      return { node: roots[0] || parent || target, extras: roots.slice(1) };
    }
    if (mode === 'append') target.insertAdjacentHTML('beforeend', markup);
    else if (mode === 'prepend') target.insertAdjacentHTML('afterbegin', markup);
    else target.innerHTML = markup;
    return { node: target, extras: [] };
  };

  const emit = (target, name, detail) =>
    target.dispatchEvent(new CustomEvent(name, { bubbles: true, detail }));

  // The statuses besides 2xx a caller lets swap: { swapStatus: [400, 422] }
  // or data-swap-status="400 422" (spaces or commas). A token that is not
  // a number would silently do nothing, so it warns.
  const swapStatuses = (list) => {
    if (Array.isArray(list)) return list;
    const out = [];
    for (const token of String(list || '').replace(/,/g, ' ').split(' ')) {
      if (token === '') continue;
      const status = Number(token);
      if (Number.isInteger(status)) out.push(status);
      else console.warn('[rapid] data-swap-status: not a status code', token);
    }
    return out;
  };

  // A FormData body (a file upload) goes over XMLHttpRequest — the one
  // browser API that reports UPLOAD progress — surfaced as rapid:progress
  // on the target. Everything else uses fetch(). Both resolve the shape
  // the swap path reads: ok / status / url / headers.get() / text().
  const send = (url, init, target) => {
    if (!(init.body instanceof FormData)) return fetch(url, init);
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(init.method, url);
      for (const name in init.headers) {
        xhr.setRequestHeader(name, init.headers[name]);
      }
      xhr.upload.onprogress = (e) =>
        emit(target, 'rapid:progress', {
          url,
          loaded: e.loaded,
          total: e.lengthComputable ? e.total : 0,
        });
      init.signal.addEventListener('abort', () => xhr.abort());
      xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
      xhr.onerror = () => reject(new TypeError('network error'));
      xhr.onload = () =>
        resolve({
          ok: xhr.status >= 200 && xhr.status < 300,
          status: xhr.status,
          url: xhr.responseURL,
          headers: { get: (name) => xhr.getResponseHeader(name) },
          text: () => Promise.resolve(xhr.responseText),
        });
      xhr.send(init.body);
    });
  };

  // One request per TARGET: a newer GET aborts an in-flight GET at ANY
  // stage — fetch, body streaming, or pre-swap — so two rapid clicks
  // never land out of order; while a non-GET is in flight the newer
  // request is dropped (see request()). Value: { controller, method }.
  const inflight = new WeakMap();
  // Each swapped node's GET source — what rapid.refresh() re-fetches.
  const sources = new WeakMap();

  const request = async (url, target, opts) => {
    if (!url || !target) return false;
    // Same-origin ONLY, like the redirect guard below: a request-derived
    // data-action must not ship the csrf header to a foreign host nor
    // swap a foreign response into the page. Relative URLs resolve
    // against the page and always pass; malformed ones are refused.
    try {
      if (new URL(url, location.href).origin !== location.origin) {
        return false;
      }
    } catch {
      return false;
    }
    const method = (opts.method || 'get').toUpperCase();
    const previous = inflight.get(target);
    if (previous) {
      // A GET in flight is superseded — the newer fragment wins. A non-GET
      // in flight is a side effect already on the wire: aborting would not
      // unsend it, and its reply (a validation error) must land — so the
      // NEWER request is dropped instead. No double-submit from two fast
      // clicks.
      if (previous.method !== 'GET') return false;
      previous.controller.abort();
    }
    const controller = new AbortController();
    const entry = { controller, method };
    inflight.set(target, entry);
    target.setAttribute('aria-busy', 'true');
    // Settled by whichever outcome comes first — swap, error, or the
    // finally — and BEFORE that outcome's event: a listener re-swapping
    // this target must never find it "still in flight" and be dropped.
    const settle = () => {
      if (inflight.get(target) !== entry) return;
      inflight.delete(target);
      target.removeAttribute('aria-busy');
    };
    const fail = (node, detail) => {
      settle();
      emit(node, 'rapid:error', detail);
    };
    emit(target, 'rapid:request', { url, method });
    const headers = { 'accept': 'text/html' };
    headers[SWAP_HEADER] = '1';
    const token = cookie(CSRF_COOKIE);
    if (token) headers[CSRF_HEADER] = token;
    const init = {
      method,
      headers,
      signal: controller.signal,
    };
    if (opts.body !== undefined) {
      // A FormData body (file inputs) keeps the browser's multipart
      // boundary; only string bodies are urlencoded.
      if (typeof opts.body === 'string') {
        headers['content-type'] = 'application/x-www-form-urlencoded';
      }
      init.body = opts.body;
    }
    try {
      let res;
      try {
        res = await send(url, init, target);
      } catch (error) {
        if (error && error.name === 'AbortError') return false;
        fail(target, { status: 0, body: String(error) });
        return false;
      }
      // fetch() and XHR follow redirects: a same-origin request can land
      // on a foreign host. Never swap what THAT host answered.
      if (res.url && new URL(res.url).origin !== location.origin) {
        fail(target, { status: res.status, body: '' });
        return false;
      }
      const redirect = res.headers.get(REDIRECT_HEADER);
      if (redirect) {
        // Server-set, but the rule costs nothing: relative or same-origin
        // ONLY — closes the open-redirect class by construction. A
        // malformed value is treated like a cross-origin one: ignored.
        try {
          const dest = new URL(redirect, location.href);
          if (dest.origin === location.origin) location.assign(dest.href);
        } catch { /* unparseable — ignore */ }
        return false;
      }
      let body;
      try {
        body = await res.text();
      } catch (error) {
        // An abort AFTER headers rejects here — the newer request wins.
        if (error && error.name === 'AbortError') return false;
        fail(target, {
          status: res.status,
          body: String(error),
        });
        return false;
      }
      const type = res.headers.get('content-type') || '';
      // A listed status (a form's own refusal, re-rendered as a 400) swaps
      // like a 2xx, but never rapid's own error page: the server marks it
      // rapid-error, and a CSRF 403 or a framework 400 must not replace a
      // half-filled form.
      const listed = !res.ok && !res.headers.get('rapid-error') &&
        swapStatuses(opts.swapStatus).includes(res.status);
      if (!(res.ok || listed) || type.indexOf('text/html') !== 0) {
        // Never swap a non-HTML body (a JSON error envelope) into the page.
        fail(target, { status: res.status, body });
        return false;
      }
      if (controller.signal.aborted) return false;
      // Focus survives a swap: remember an id-carrying focused element
      // INSIDE the target and re-focus its replacement.
      const active = doc.activeElement;
      const focusId = active && active.id && target.contains(active)
        ? active.id
        : null;
      let swapped;
      let extras = [];
      // A composed page's deferred fetch: the body is a list of
      // [data-part] wrappers, each replacing the placeholder of the same
      // name wherever the page put it (the loader itself is one of them).
      // Parts the page did not render are dropped.
      const distribute = () => {
        const tpl = doc.createElement('template');
        tpl.innerHTML = body;
        const nodes = [];
        for (const part of tpl.content.children) {
          const name = part.dataset && part.dataset.part;
          if (name === undefined) continue;
          const slot = doc.querySelector(
            '[data-part="' + CSS.escape(name) + '"]',
          );
          if (slot) nodes.push(apply(slot, 'outer', part.outerHTML).node);
        }
        swapped = nodes[0] || target;
        extras = nodes.slice(1);
      };
      const mutate = () => {
        if (target.dataset.compose !== undefined) return distribute();
        const applied = apply(target, opts.swap, body);
        swapped = applied.node;
        extras = applied.extras;
      };
      try {
        // View Transitions when the browser has them — every swap gets
        // the native cross-fade for free; opt out in CSS via
        // ::view-transition-old(root), ::view-transition-new(root)
        // { animation: none }. The animation promises reject on hidden
        // documents / interrupted transitions AFTER the DOM already
        // mutated — observed here so they never surface as unhandled.
        if (doc.startViewTransition) {
          const transition = doc.startViewTransition(mutate);
          transition.ready.catch(() => {});
          transition.finished.catch(() => {});
          await transition.updateCallbackDone;
        } else {
          mutate();
        }
      } catch (error) {
        // apply() itself threw (a Trusted Types CSP, a detached outer
        // target) — the DOM is unchanged; report like any failed swap.
        fail(target, {
          status: res.status,
          body: String(error),
        });
        return false;
      }
      if (focusId) {
        const el = doc.getElementById(focusId);
        if (el) el.focus();
      }
      // Remember the fragment's source so rapid.refresh(target) can
      // re-fetch it without the caller knowing the URL — GET swaps only
      // (re-issuing a POST would repeat its side effects), and never
      // append/prepend (a "refresh" would re-append the fragment).
      if (method === 'GET') {
        if (
          opts.swap !== 'append' && opts.swap !== 'prepend' &&
          target.dataset.compose === undefined
        ) {
          sources.set(swapped, {
            url,
            swap: opts.swap,
            swapStatus: opts.swapStatus,
          });
        }
      } else if (swapped !== target) {
        // A non-GET outer swap discarded the keyed element — carry its
        // GET source onto the replacement, matching replace mode (where
        // the element, and so its source, persists).
        const source = sources.get(target);
        if (source) sources.set(swapped, source);
      }
      // The full swap identity rides the event so listeners (multi-region
      // chains, the history module) never re-derive it: url, method, the
      // effective swap mode, the swapStatus it was given, and — when the
      // server stamped rapid-title — the page title this fragment carries.
      const detail = {
        status: res.status,
        url,
        method,
        swap: opts.swap || 'replace',
      };
      if (opts.swapStatus !== undefined) detail.swapStatus = opts.swapStatus;
      const title = res.headers.get('rapid-title');
      if (title) {
        try { detail.title = decodeURIComponent(title); }
        catch { detail.title = title; }
      }
      settle();
      emit(swapped, 'rapid:swapped', detail);
      // Lazy regions the fragment brought with it — every root, and every
      // one guarded by the producing URL, or a sibling root that points
      // back at this action would refetch at round-trip rate forever.
      // Each distributed part is its own swap for listeners.
      if (target.dataset.compose !== undefined) {
        for (const root of extras) emit(root, 'rapid:swapped', detail);
      }
      loadLazy(swapped, url);
      for (const root of extras) loadLazy(root, url);
      // The reply's notice, AFTER rapid:swapped so a toast listener sees
      // the swapped markup. A header that is not a notice is ignored.
      let notice;
      try {
        notice = JSON.parse(res.headers.get(NOTICE_HEADER) || 'null');
      } catch { /* malformed — ignored */ }
      if (
        notice && typeof notice.text === 'string' &&
        ['success', 'info', 'warning', 'error'].includes(notice.kind)
      ) {
        emit(swapped, 'rapid:notice', { text: notice.text, kind: notice.kind });
      }
      return true;
    } finally {
      // Never earlier than the outcome: an entry deleted at the headers
      // phase would let a newer request find nothing to abort while this
      // one still streams — and land its stale body LAST.
      settle();
    }
  };

  ${SUBMIT_TO}

  const perform = (el, form, submitter) => {
    let target = el;
    if (el.dataset.target) {
      // An invalid selector (a bare numeric id) must not throw AFTER the
      // default action was prevented — that leaves a dead control.
      try {
        target = doc.querySelector(el.dataset.target);
      } catch (error) {
        emit(el, 'rapid:error', { status: 0, body: String(error) });
        return Promise.resolve(false);
      }
      // A valid selector that matches nothing is the same dead control.
      if (!target) {
        emit(el, 'rapid:error', {
          status: 0,
          body: 'no element matches ' + el.dataset.target,
        });
        return Promise.resolve(false);
      }
    }
    let { url, method } = form ? submitTo(form, submitter) : {
      url: el.dataset.action,
      method: (el.dataset.method || 'get').toLowerCase(),
    };
    let body;
    if (form) {
      const data = new FormData(form, submitter);
      if (method === 'get' || method === 'head') {
        // A GET cannot carry a body (fetch rejects one): the fields become
        // the query string, replacing the action's, as a native form
        // does. A file field contributes its name, also as natively.
        const query = new URLSearchParams();
        data.forEach((value, name) => {
          query.append(name, typeof value === 'string' ? value : value.name);
        });
        const qs = query.toString();
        url = url.split('#')[0].split('?')[0] + (qs ? '?' + qs : '');
      } else {
        let hasFile = false;
        data.forEach((value) => {
          if (typeof value !== 'string') hasFile = true;
        });
        body = hasFile ? data : new URLSearchParams(data).toString();
      }
    }
    return request(url, target, {
      method,
      swap: el.dataset.swap,
      swapStatus: el.dataset.swapStatus,
      body,
    });
  };

  // Lazy regions — the skeleton-first pattern: a [data-action][data-load]
  // element fetches its own action once the DOM is ready, and any such
  // element a swap INSERTS loads right after that swap. Each element
  // loads ONCE; a response that carries data-load for ANOTHER action
  // chains. A fragment carrying data-load for the action that just
  // produced it would re-fetch at round-trip rate forever (the natural
  // mistake: a region route rendering its own skeleton) — that one is
  // skipped with a warning; poll with rapid.refresh() on a timer
  // instead. GET only, like history pushes: a load that POSTs is a
  // footgun, so it warns.
  const sameAction = (a, b) => {
    try {
      return new URL(a, location.href).href === new URL(b, location.href).href;
    } catch {
      return false;
    }
  };
  const loaded = new WeakSet();
  // Composed placeholders sharing one action URL share ONE request: the
  // response carries every part, so the first loader fills them all.
  const composing = new Set();
  const loadLazy = (root, from) => {
    const scope = root instanceof Element ? root : doc;
    const found = [];
    if (scope !== doc && scope.matches('[data-action][data-load]')) {
      found.push(scope);
    }
    found.push(...scope.querySelectorAll('[data-action][data-load]'));
    for (const el of found) {
      if (loaded.has(el)) continue;
      loaded.add(el);
      if ((el.dataset.method || 'get').toLowerCase() !== 'get') {
        console.warn('[rapid] data-load is GET-only', el);
        continue;
      }
      if (from !== undefined && sameAction(el.dataset.action, from)) {
        console.warn('[rapid] data-load points at the action that produced it — skipped', el);
        continue;
      }
      if (el.dataset.compose !== undefined) {
        let key;
        try { key = new URL(el.dataset.action, location.href).href; } catch { continue; }
        if (composing.has(key)) continue;
        composing.add(key);
        perform(el, null).finally(() => composing.delete(key));
        continue;
      }
      perform(el, null);
    }
  };

  // The public API — swap + refresh: app code triggers swaps
  // (multi-region updates from a rapid:swapped listener) without
  // synthesizing clicks. Merged over any existing window.rapid so the
  // optional live bridge survives either load order.
  window.rapid = Object.freeze(Object.assign({}, window.rapid, {
    swap: (url, target, opts) =>
      request(
        url,
        typeof target === 'string' ? doc.querySelector(target) : target,
        opts || {},
      ),
    // Re-fetch the last GET fragment swapped into target — multi-region
    // refreshes without the listener knowing the URL. False when the
    // target never received a GET replace/outer swap (append/prepend
    // sources are never recorded).
    refresh: (target) => {
      const el = typeof target === 'string'
        ? doc.querySelector(target)
        : target;
      const source = el && sources.get(el);
      return source
        ? request(source.url, el, {
          swap: source.swap,
          swapStatus: source.swapStatus,
        })
        : Promise.resolve(false);
    },
  }));

  doc.addEventListener('click', (e) => {
    // A page script that preventDefault()s (a confirm() veto) wins.
    if (e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const el = e.target instanceof Element
      ? e.target.closest('[data-action]')
      : null;
    if (!el || el.tagName === 'FORM') return;
    // A real link INSIDE an action container keeps its native behavior.
    const link = e.target.closest('a[href]');
    if (link && link !== el) return;
    e.preventDefault();
    perform(el, null);
  });
  doc.addEventListener('submit', (e) => {
    if (e.defaultPrevented) return;
    const form = e.target;
    if (!(form instanceof HTMLFormElement) || !form.dataset.action) return;
    // Closes the <dialog> and sends nothing — the browser's to do.
    if (submitTo(form, e.submitter).method === 'dialog') return;
    e.preventDefault();
    perform(form, form, e.submitter);
  });
  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', () => loadLazy(doc));
  } else {
    loadLazy(doc);
  }
})();
`;

/** Strong content-keyed ETag for a served script (`live.ts` reuses it). */
export const scriptEtag = (name: string, source: string): string =>
  `"${name}-${djb2(source)}"`;

/**
 * Strong ETag for the served runtime — content-keyed, so a package
 * upgrade that changes the script busts caches and an unchanged one
 * revalidates for free.
 */
export const UI_RUNTIME_ETAG: string = scriptEtag('rapid-ui', UI_RUNTIME);
