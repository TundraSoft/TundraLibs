/**
 * @fileoverview Behaviour of the live bridge's `pauseHidden` option, run
 * against fake browser globals: a hidden tab drops its socket after the
 * delay and reopens it, resubscribed, when shown again.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { UI_LIVE } from './live.ts';

type Detail = Record<string, unknown>;

/** The live bridge, loaded into a fresh fake page. */
const page = (visibility: 'visible' | 'hidden' = 'visible') => {
  const listeners: Record<string, (() => void)[]> = {};
  const events: Detail[] = [];
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, { fn: () => void; ms: number; at: number }>();
  let nextTimer = 0;
  let now = 0;

  class FakeSocket {
    readyState = 0;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: string) {
      sockets.push(this);
    }
    send(frame: string) {
      this.sent.push(frame);
    }
    addEventListener() {}
    close() {
      this.readyState = 3;
    }
    /** The server accepted the upgrade. */
    accept() {
      this.readyState = 1;
      this.onopen?.();
    }
  }

  const document = {
    visibilityState: visibility,
    body: { dataset: {} },
    addEventListener: (type: string, fn: () => void) =>
      (listeners[type] ??= []).push(fn),
    dispatchEvent: (e: { type: string; detail: Detail }) => {
      if (e.type === 'rapid:live') events.push(e.detail);
      return true;
    },
  };
  const globals = {
    window: {} as {
      rapid?: {
        live: {
          connect(list: string | string[], options?: unknown): void;
          disconnect(): void;
        };
      };
    },
    document,
    location: { protocol: 'http:', host: 'app' },
    WebSocket: FakeSocket,
    CustomEvent: class {
      constructor(public type: string, init: { detail: Detail }) {
        Object.assign(this, init);
      }
    },
    setTimeout: (fn: () => void, ms: number) => {
      timers.set(++nextTimer, { fn, ms, at: now + ms });
      return nextTimer;
    },
    clearTimeout: (id: number | null) => {
      if (id !== null) timers.delete(id);
    },
  };
  new Function(...Object.keys(globals), UI_LIVE)(...Object.values(globals));

  return {
    live: globals.window.rapid!.live,
    sockets,
    events,
    timers,
    /** Hide or show the tab. */
    show(state: 'visible' | 'hidden') {
      document.visibilityState = state;
      for (const fn of listeners['visibilitychange'] ?? []) fn();
    },
    /** Run every pending timer once. */
    tick() {
      const due = [...timers];
      timers.clear();
      for (const [, timer] of due) timer.fn();
    },
    /** Move the clock on `ms`, firing each timer that falls due, in order. */
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (next === undefined || next[1].at > until) break;
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = until;
    },
    watching: () => (listeners['visibilitychange'] ?? []).length > 0,
  };
};

const subs = (socket: { sent: string[] }) =>
  socket.sent.map((f) => JSON.parse(f).channel);

describe('rapid.live pauseHidden', () => {
  it('drops the socket once the tab has been hidden that long, and reopens it resubscribed when shown', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 60 });
    p.sockets[0]!.accept();
    asserts.assertEquals(subs(p.sockets[0]!), ['news']);

    p.show('hidden');
    asserts.assertEquals([...p.timers.values()].map((t) => t.ms), [60_000]);
    p.tick();
    asserts.assertEquals(p.sockets[0]!.readyState, 3);
    asserts.assertEquals(p.events.at(-1), { connected: false, paused: true });
    asserts.assertEquals(p.timers.size, 0); // no reconnect queued
    asserts.assertEquals(p.sockets.length, 1);

    p.show('visible');
    asserts.assertEquals(p.sockets.length, 2);
    p.sockets[1]!.accept();
    asserts.assertEquals(subs(p.sockets[1]!), ['news']);
    asserts.assertEquals(p.events.at(-1), { connected: true });
  });

  it('keeps the socket when the tab is shown again before the delay', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 60 });
    p.sockets[0]!.accept();
    p.show('hidden');
    p.show('visible');
    p.tick();
    asserts.assertEquals(p.sockets[0]!.readyState, 1);
    asserts.assertEquals(p.sockets.length, 1);
  });

  it('counts from the latest hide, not an earlier one', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 60 });
    p.sockets[0]!.accept();
    p.show('hidden');
    p.advance(30_000);
    p.show('visible');
    p.advance(10_000);
    p.show('hidden'); // hidden again at 40 s
    p.advance(21_000); // 61 s since the first hide, 21 s since this one
    asserts.assertEquals(p.sockets[0]!.readyState, 1);
    p.advance(40_000);
    asserts.assertEquals(p.sockets[0]!.readyState, 3);
  });

  it('a pause cancels the reconnect a server close had queued', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 0 });
    p.sockets[0]!.accept();
    p.sockets[0]!.onclose!(); // the server dropped it: a backoff reconnect is queued
    p.show('hidden');
    p.advance(60_000);
    asserts.assertEquals(p.sockets.length, 1);
    asserts.assertEquals(p.events.at(-1), { connected: false, paused: true });
  });

  it('starts the countdown at connect() in a tab opened in the background', () => {
    const p = page('hidden');
    p.live.connect('news', { pauseHidden: 30 });
    asserts.assertEquals([...p.timers.values()].map((t) => t.ms), [30_000]);
    p.tick();
    asserts.assertEquals(p.sockets[0]!.readyState, 3);
  });

  it('never reopens after disconnect(), even when the tab is shown', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 0 });
    p.show('hidden');
    p.tick();
    p.live.disconnect();
    p.show('visible');
    asserts.assertEquals(p.sockets.length, 1);
  });

  it('a connect() after a paused disconnect() starts fresh', () => {
    const p = page();
    p.live.connect('news', { pauseHidden: 0 });
    p.show('hidden');
    p.tick();
    p.live.disconnect();
    p.show('visible');
    p.live.connect('alerts');
    asserts.assertEquals(p.sockets.length, 2);
    p.sockets[1]!.accept();
    asserts.assertEquals(subs(p.sockets[1]!), ['alerts']);
    p.show('hidden');
    p.tick();
    asserts.assertEquals(p.sockets[1]!.readyState, 3);
  });

  it('is opt-in: without it, a hidden tab keeps its socket', () => {
    const p = page();
    p.live.connect('news');
    p.sockets[0]!.accept();
    asserts.assertEquals(p.watching(), false);
    p.show('hidden');
    p.tick();
    asserts.assertEquals(p.sockets[0]!.readyState, 1);
  });

  it('refuses a pauseHidden that is not seconds >= 0', () => {
    for (const bad of [-1, '60', Infinity, NaN]) {
      asserts.assertThrows(
        () => page().live.connect('news', { pauseHidden: bad }),
        TypeError,
        'pauseHidden is seconds',
      );
    }
  });
});
