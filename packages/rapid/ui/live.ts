/**
 * @fileoverview The OPT-IN live bridge — a second string-served script
 * (`app.ui({ live: true })` → `/__rapid/live.js`) that subscribes to
 * server channels over the app's `/ws` rpc socket and turns broadcasts
 * into DOM events. It renders nothing and swaps nothing: app code maps
 * `rapid:push` to `rapid.swap()` (or anything else) in a listener —
 * events over attributes, and fragments stay HTTP-fetched so auth,
 * etag, compression, and `Vary` remain in the path.
 *
 * @module
 */

import { scriptEtag } from './ui.ts';

/**
 * The live bridge. Public API (merged onto `window.rapid`):
 * `rapid.live.connect(channel | channels[], { pauseHidden? })` — opens the socket
 * (`data-live-path` on `<body>` overrides the default `/ws`),
 * subscribes, resubscribes on reconnect with capped backoff;
 * `rapid.live.disconnect()` closes it. `pauseHidden: seconds` (opt-in)
 * closes the socket once the tab has been hidden that long and reopens
 * it, resubscribed, when the tab is shown again — an open socket keeps
 * a server instance busy, and on a host billed per open request (Cloud
 * Run) a forgotten tab otherwise bills it for as long as it stays open.
 * Broadcasts sent while paused are not replayed. DOM events on
 * `document`: `rapid:push` `{ channel, data }` per broadcast on a
 * subscribed channel, `rapid:live` `{ connected }` on every state
 * change — `{ connected: false, paused: true }` on a pause, so a page
 * refetches on the next `connected: true`. Channels
 * must be declared server-side (`app.channel(name)`); publish with
 * `app.publish()` / `ctx.publish()`.
 *
 * @example the blog's whole live wiring
 * ```js ignore
 * rapid.live.connect('comments', { pauseHidden: 60 });
 * document.addEventListener('rapid:push', (e) => {
 *   if (e.detail.channel !== 'comments') return;
 *   rapid.swap('/posts/' + e.detail.data.postId + '/comments', '#comments');
 * });
 * ```
 */
export const UI_LIVE: string = `(() => {
  // Loaded twice (a layout mishap), the second copy would orphan an
  // immortal reconnect loop — the first copy wins.
  if (window.rapid && window.rapid.live) return;
  const doc = document;
  const channels = new Set();
  let ws = null;
  let wanted = false;
  let timer = null;
  let seq = 0;
  let delay = 2000;
  // pauseHidden: seconds a hidden tab keeps its socket (null = forever).
  let pauseAfter = null;
  let pauseTimer = null;
  let paused = false;
  let watching = false;

  const emit = (name, detail) =>
    doc.dispatchEvent(new CustomEvent(name, { detail }));

  const sub = (channel) => {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ id: 'live-' + (++seq), type: 'sub', channel }));
    }
  };

  const open = () => {
    // Idempotent: never stack a second socket over a connecting/open
    // one, and never resurrect after disconnect() (a queued backoff
    // timer firing late).
    if (!wanted || (ws && ws.readyState <= 1)) return;
    const cfg = doc.body ? doc.body.dataset : {};
    ws = new WebSocket(
      (location.protocol === 'https:' ? 'wss://' : 'ws://') +
        location.host + (cfg.livePath || '/ws'),
    );
    ws.onopen = () => {
      // Backoff resets only once the socket has STAYED open: a server
      // that accepts and closes at once must not loop at the floor.
      const opened = Date.now();
      ws.addEventListener('close', () => {
        if (Date.now() - opened >= 5000) delay = 2000;
      });
      channels.forEach(sub);
      emit('rapid:live', { connected: true });
    };
    ws.onmessage = (ev) => {
      let frame;
      try { frame = JSON.parse(ev.data); } catch { return; }
      if (frame.type === 'msg' && channels.has(frame.channel)) {
        emit('rapid:push', { channel: frame.channel, data: frame.data });
      } else if (frame.type === 'result' && frame.ok === false) {
        // A refused subscribe (undeclared channel, authorize() veto)
        // would otherwise fail SILENTLY — pushes just never arriving.
        console.warn('[rapid.live] subscribe refused', frame);
      }
    };
    ws.onclose = () => {
      emit('rapid:live', { connected: false });
      if (wanted) {
        // ±25% jitter: every tab a deploy restart disconnected must not
        // reconnect in lockstep.
        timer = setTimeout(open, delay * (0.75 + Math.random() * 0.5));
        delay = Math.min(delay * 1.5, 15000);
      }
    };
  };

  // Close the socket without the reconnect its onclose would schedule.
  const drop = () => {
    clearTimeout(timer);
    if (!ws) return false;
    const old = ws;
    ws = null;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.close();
    return true;
  };

  const pause = () => {
    pauseTimer = null;
    if (!wanted || paused || doc.visibilityState !== 'hidden') return;
    paused = true;
    drop();
    emit('rapid:live', { connected: false, paused: true });
  };

  const onVisibility = () => {
    clearTimeout(pauseTimer);
    pauseTimer = null;
    if (!wanted || pauseAfter === null) return;
    if (doc.visibilityState === 'hidden') {
      pauseTimer = setTimeout(pause, pauseAfter * 1000);
    } else if (paused) {
      paused = false;
      delay = 2000;
      open();
    }
  };

  // Merged over the swap runtime's window.rapid (either load order).
  window.rapid = Object.freeze(Object.assign({}, window.rapid, {
    live: Object.freeze({
      connect(list, options) {
        const after = options && options.pauseHidden;
        if (after !== undefined) {
          if (typeof after !== 'number' || !(after >= 0) || after === Infinity) {
            throw new TypeError(
              'rapid.live.connect: pauseHidden is seconds, a number >= 0',
            );
          }
          pauseAfter = after;
          if (!watching) {
            watching = true;
            doc.addEventListener('visibilitychange', onVisibility);
          }
        }
        for (const channel of Array.isArray(list) ? list : [list]) {
          if (channel && !channels.has(channel)) {
            channels.add(channel);
            sub(channel);
          }
        }
        if (!wanted) {
          wanted = true;
          open();
        }
        // A tab opened in the background starts its countdown now.
        if (pauseAfter !== null && !paused && pauseTimer === null) {
          onVisibility();
        }
      },
      disconnect() {
        wanted = false;
        paused = false;
        channels.clear();
        clearTimeout(pauseTimer);
        pauseTimer = null;
        // Handlers are stripped first: the closing socket must not emit
        // a stale connected:false over a follow-up connect()'s socket.
        if (drop()) emit('rapid:live', { connected: false });
      },
    }),
  }));
})();
`;

/** Strong content-keyed ETag for the served live bridge. */
export const UI_LIVE_ETAG: string = scriptEtag('rapid-live', UI_LIVE);
