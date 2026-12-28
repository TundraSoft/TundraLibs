/**
 * @fileoverview timeout — the deadline on HTTP and sockets, the untouched
 * fast path, and factory validation.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { HTTPContext } from '../context/mod.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidContext } from '../types/mod.ts';
import { timeout } from './timeout.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('rapid.middlewares.timeout', () => {
  it('factory rejects a non-positive, sub-millisecond, or non-finite budget loudly; fractions of a second are fine', () => {
    for (const bad of [0, -5, 0.0004, NaN, Infinity]) {
      asserts.assertThrows(() => timeout(bad), RapidError, 'seconds');
    }
    timeout(0.5);
    timeout(30);
  });

  it('a slow HTTP handler becomes a 504 RAPID_TIMEOUT', async () => {
    const app = await Application.initialize({
      name: 'to',
      server: { port: 0 },
    });
    app.use(timeout(0.02));
    app.get('/slow', async () => {
      await sleep(120);
      return { content: 'too late' };
    });
    app.get('/fast', () => ({ content: 'quick' }));
    await app.start();
    const base = `http://localhost:${app.port}`;
    try {
      const slow = await fetch(`${base}/slow`);
      asserts.assertEquals(slow.status, 504);
      asserts.assertEquals((await slow.json()).code, 'RAPID_TIMEOUT');
      // The fast path is untouched by the deadline machinery.
      const fast = await fetch(`${base}/fast`);
      asserts.assertEquals(fast.status, 200);
      await fast.text();
    } finally {
      await app.stop();
      await sleep(150); // let the abandoned handler settle (no leaks)
    }
  });

  it('a stream the handler returns after the 504 went out is cancelled, not left open', async () => {
    const app = await Application.initialize({
      name: 'timeout-late-stream',
      logger: { handlers: [] },
    });
    let cancelled = false;
    app.get('/late', timeout(0.02), async () => {
      await sleep(60);
      return {
        content: new ReadableStream<Uint8Array>({
          cancel: () => void (cancelled = true),
        }),
      };
    });
    const reply = await app.fetch(new Request('http://app/late'));
    asserts.assertEquals(reply.status, 504);
    await reply.text();
    await sleep(80);
    asserts.assertEquals(cancelled, true);
    await app.stop();
  });

  it('R2-M1: a late rejection of the abandoned work is absorbed', async () => {
    const app = await Application.initialize({
      name: 'det2',
      server: { enabled: false },
    });
    const ctx = new HTTPContext(app, {
      request: new Request('http://app/j'),
      remoteAddress: '',
    });
    await asserts.assertRejects(
      () =>
        timeout(0.02)(ctx as unknown as RapidContext, async () => {
          await sleep(60);
          throw new Error('late failure nobody is listening for');
        }),
      RapidError,
    );
    // The late rejection must not surface as unhandled.
    await sleep(80);
  });

  it('a wedged socket command surfaces as a timeout refusal instead of silence', async () => {
    const app = await Application.initialize({
      name: 'toj',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    app.use(timeout(0.02));
    let ran = false;
    app.socket('stuck', async () => {
      ran = true;
      await sleep(120);
      return { content: 'late' };
    });
    asserts.assertEquals(await withSocket(app, (call) => call('stuck')), {
      ok: false,
      code: 'RAPID_TIMEOUT',
    });
    asserts.assertEquals(ran, true); // ran, then timed out
    await sleep(150);
  });
});
