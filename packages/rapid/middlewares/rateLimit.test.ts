/**
 * @fileoverview rateLimit — budgets, headers, keying (custom + the
 * socket budgets), window expiry, and factory validation.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Application } from '../Application.ts';
import { withSocket } from '../fixtures/withSocket.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidContext } from '../types/mod.ts';
import {
  memoryRateLimitHooks,
  rateLimit,
  type RateLimitHooks,
  type RateLimitOptions,
} from './rateLimit.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('rapid.middlewares.rateLimit', () => {
  it('the memory hooks hold at most maxKeys windows — the oldest goes first; the bound is validated', async () => {
    const hooks = memoryRateLimitHooks({ maxKeys: 2 });
    hooks.increment('a', 60);
    hooks.increment('b', 60);
    hooks.increment('c', 60); // evicts 'a'
    asserts.assertEquals((await hooks.increment('a', 60)).count, 1); // evicts 'b'
    asserts.assertEquals((await hooks.increment('c', 60)).count, 2);
    asserts.assertThrows(
      () => memoryRateLimitHooks({ maxKeys: 0 }),
      RapidError,
    );
    asserts.assertThrows(() => rateLimit({ maxKeys: 1.5 }), RapidError);
  });

  it('renames the rate headers on request — the IETF draft names — and hands the hook the window in seconds', async () => {
    const windows: number[] = [];
    const backing = memoryRateLimitHooks();
    const hooks: RateLimitHooks = {
      increment(key, window) {
        windows.push(window);
        return backing.increment(key, window);
      },
    };
    const app = await Application.initialize({
      name: 'rl-names',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    app.use(rateLimit({
      max: 1,
      window: 30,
      hooks,
      key: () => 'k',
      headers: {
        limit: 'RateLimit-Limit',
        remaining: 'RateLimit-Remaining',
        reset: 'RateLimit-Reset',
        retryAfter: 'Retry-After-Seconds',
      },
    }));
    app.get('/', () => ({ content: {} }));
    const ok = await app.fetch(new Request('http://app/'));
    await ok.text();
    asserts.assertEquals(ok.headers.get('ratelimit-limit'), '1');
    asserts.assertEquals(ok.headers.get('ratelimit-remaining'), '0');
    asserts.assert(ok.headers.get('ratelimit-reset'));
    asserts.assertEquals(ok.headers.get('x-ratelimit-limit'), null);
    const over = await app.fetch(new Request('http://app/'));
    await over.text();
    asserts.assertEquals(over.status, 429);
    asserts.assertEquals(over.headers.get('retry-after-seconds'), '30');
    asserts.assertEquals(over.headers.get('retry-after'), null);
    asserts.assertEquals(windows, [30, 30]);
  });

  it('factory rejects non-positive budgets loudly', () => {
    const refused = asserts.assertThrows(
      () => rateLimit({ max: 0 }),
      RapidError,
    );
    asserts.assertEquals(refused.context.details, { max: 0 });
    asserts.assertThrows(() => rateLimit({ window: -1 }), RapidError);
    asserts.assertThrows(() => rateLimit({ window: 1.5 }), RapidError);
    asserts.assertThrows(
      () => rateLimit({ headers: { limit: 'bad name' } }),
      RapidError,
      'headers.limit',
    );
  });

  it('over-budget HTTP requests get 429 + the full header set', async () => {
    const app = await Application.initialize({
      name: 'rlim',
      server: { port: 0 },
    });
    app.use(rateLimit({ max: 2, window: 60 }));
    app.get('/r', () => ({ content: 'ok' }));
    await app.start();
    const base = `http://localhost:${app.port}`;
    try {
      const first = await fetch(`${base}/r`);
      asserts.assertEquals(first.status, 200);
      asserts.assertEquals(first.headers.get('x-ratelimit-limit'), '2');
      asserts.assertEquals(first.headers.get('x-ratelimit-remaining'), '1');
      await first.text();
      await (await fetch(`${base}/r`)).text();
      const third = await fetch(`${base}/r`);
      asserts.assertEquals(third.status, 429);
      asserts.assertEquals((await third.json()).code, 'RAPID_RATE_LIMITED');
      asserts.assertEquals(third.headers.get('x-ratelimit-remaining'), '0');
      asserts.assert(Number(third.headers.get('retry-after')) >= 1);
    } finally {
      await app.stop();
    }
  });

  it('a custom key partitions budgets; null exempts', async () => {
    const app = await Application.initialize({
      name: 'rlk',
      server: { port: 0 },
    });
    app.use(rateLimit({
      max: 1,
      key: (ctx) => ctx.type === 'HTTP' ? ctx.headers.get('x-tenant') : null,
    }));
    app.get('/r', () => ({ content: 'ok' }));
    await app.start();
    const base = `http://localhost:${app.port}`;
    const get = (tenant: string) =>
      fetch(`${base}/r`, { headers: { 'x-tenant': tenant } });
    try {
      asserts.assertEquals((await get('a')).status, 200);
      asserts.assertEquals((await get('b')).status, 200); // separate budget
      asserts.assertEquals((await get('a')).status, 429); // a is spent
    } finally {
      await app.stop();
    }
  });

  describe('a max of its own per caller', () => {
    /** One guarded route; `x-user` signs in, and every step is recorded. */
    const boot = async (
      max: Exclude<RateLimitOptions['max'], number | undefined>,
    ) => {
      const steps: string[] = [];
      const errors: string[] = [];
      const backing = memoryRateLimitHooks();
      const app = await Application.initialize({
        name: 'rl-max',
        server: { port: 0 },
        logger: { handlers: [] },
      });
      app.log.error = ((message: string) => {
        errors.push(message);
      }) as typeof app.log.error;
      app.auth({
        authenticate: (ctx) =>
          ctx.type === 'HTTP'
            ? { id: ctx.headers.get('x-user') ?? 'nobody' }
            : undefined,
        authorize: () => true,
      });
      app.use(rateLimit({
        window: 30,
        key: (ctx) => {
          steps.push('key');
          return ctx.auth!['id'] === 'staff' ? null : String(ctx.auth!['id']);
        },
        max: (ctx) => {
          steps.push('max');
          return max(ctx);
        },
        hooks: {
          increment: (key, window) => {
            steps.push('increment');
            return backing.increment(key, window);
          },
        },
      }));
      app.get('/', () => {
        steps.push('handler');
        return { content: {} };
      });
      const call = async (user: string) => {
        const res = await app.fetch(
          new Request('http://app/', { headers: { 'x-user': user } }),
        );
        return {
          status: res.status,
          limit: res.headers.get('x-ratelimit-limit'),
          remaining: res.headers.get('x-ratelimit-remaining'),
          body: await res.json(),
        };
      };
      return { call, steps, errors };
    };

    it('the limit, the headers and the refusal all use what the function returned, awaited or not', async () => {
      const limitOf = (ctx: RapidContext) => ctx.auth!['id'] === 'pro' ? 2 : 1;
      for (
        const max of [
          limitOf,
          async (ctx: RapidContext) => {
            await Promise.resolve();
            return limitOf(ctx);
          },
        ]
      ) {
        const { call, steps } = await boot(max);
        const seen: unknown[] = [];
        for (const user of ['free', 'free', 'pro', 'pro', 'pro']) {
          const { status, limit, remaining, body } = await call(user);
          seen.push([user, status, limit, remaining, body.details]);
        }
        asserts.assertEquals(seen, [
          ['free', 200, '1', '0', undefined],
          ['free', 429, '1', '0', { max: 1, window: 30 }],
          ['pro', 200, '2', '1', undefined],
          ['pro', 200, '2', '0', undefined],
          ['pro', 429, '2', '0', { max: 2, window: 30 }],
        ]);
        asserts.assertEquals(steps.slice(0, 7), [
          'key',
          'max',
          'increment',
          'handler',
          'key',
          'max',
          'increment',
        ]);
      }
    });

    it('is not asked about a call the key exempts', async () => {
      const { call, steps } = await boot(() => 1);
      asserts.assertEquals((await call('staff')).status, 200);
      asserts.assertEquals(steps, ['key', 'handler']);
    });

    it('a throw or a rejection is the answer, and nothing is counted or run', async () => {
      const down = new RapidError('RAPID_AUTH_UNAVAILABLE');
      for (
        const max of [
          () => {
            throw down;
          },
          () => Promise.reject(down),
        ]
      ) {
        const { call, steps } = await boot(max);
        const { status, limit, body } = await call('free');
        asserts.assertEquals([status, body.code, limit], [
          503,
          'RAPID_AUTH_UNAVAILABLE',
          null,
        ]);
        asserts.assertEquals(steps, ['key', 'max']);
      }
    });

    it('a result that is not a positive integer is a 500 whose log line names it, never no limit', async () => {
      const results: unknown[] = [
        0,
        -1,
        1.5,
        NaN,
        Infinity,
        '5',
        null,
        undefined,
      ];
      for (const result of results) {
        const { call, steps, errors } = await boot(() => result as number);
        const { status, body } = await call('free');
        asserts.assertEquals([status, body.code], [500, 'RAPID_CONFIG']);
        asserts.assertEquals(steps, ['key', 'max']);
        asserts.assertEquals(errors.slice(0, 1), [
          `rateLimit max must be a positive integer, got ${result}`,
        ]);
      }
    });
  });

  it('a socket connection has one budget across its commands', async () => {
    const app = await Application.initialize({
      name: 'rls',
      server: { port: 0 },
      logger: { handlers: [] },
    });
    app.use(rateLimit({ max: 2 }));
    app.socket('a', () => ({ content: 'ran' }));
    app.socket('b', () => ({ content: 'ran' }));
    await withSocket(app, async (call) => {
      asserts.assertEquals((await call('a')).ok, true);
      asserts.assertEquals((await call('b')).ok, true);
      asserts.assertEquals((await call('a')).code, 'RAPID_RATE_LIMITED');
    });
  });

  it('memoryRateLimitHooks: increment counts within the window and starts over once it passes (seconds)', async () => {
    const hooks = memoryRateLimitHooks();
    asserts.assertEquals((await hooks.increment('k', 0.05)).count, 1);
    asserts.assertEquals((await hooks.increment('k', 0.05)).count, 2);
    asserts.assertEquals((await hooks.increment('other', 0.05)).count, 1);
    await sleep(60);
    asserts.assertEquals((await hooks.increment('k', 0.05)).count, 1);
  });

  it('accepts injected async hooks (redis-shaped increment)', async () => {
    const counts = new Map<string, { count: number; resetAt: number }>();
    const hooks: RateLimitHooks = {
      increment: (k, window) => {
        const now = Date.now();
        const current = counts.get(k);
        const next = current === undefined || current.resetAt <= now
          ? { count: 1, resetAt: now + window * 1000 }
          : { count: current.count + 1, resetAt: current.resetAt };
        counts.set(k, next);
        return Promise.resolve(next);
      },
    };
    const app = await Application.initialize({
      name: 'rl-store',
      server: { port: 0 },
    });
    app.use(rateLimit({ max: 1, window: 10, hooks, key: () => 'k' }));
    app.get('/', () => ({ content: {} }));
    await app.start();
    try {
      asserts.assertEquals(
        (await fetch(`http://localhost:${app.port}/`)).status,
        200,
      );
      const r2 = await fetch(`http://localhost:${app.port}/`);
      asserts.assertEquals(r2.status, 429); // budget of 1 exhausted
      await r2.text();
      asserts.assertEquals(counts.get('k')?.count, 2); // the injected hooks saw both
    } finally {
      await app.stop();
    }
  });
});

describe('rapid.middlewares.rateLimit — the default key', () => {
  const limited = async (server: { trustProxy?: number } = {}) => {
    const app = await Application.initialize({
      name: 'rl-key',
      server,
      logger: { handlers: [] },
    });
    app.use(rateLimit({ max: 2 }));
    app.get('/', () => ({ content: {} }));
    return app;
  };
  const statuses = async (
    app: Application,
    addresses: string[],
    headers: Record<string, string> = {},
  ) => {
    const seen: number[] = [];
    for (const remoteAddress of addresses) {
      const res = await app.fetch(new Request('http://app/', { headers }), {
        remoteAddress,
      });
      await res.body?.cancel();
      seen.push(res.status);
    }
    return seen;
  };

  it('gives one IPv6 /64 a single budget', async () => {
    const app = await limited();
    asserts.assertEquals(
      await statuses(app, [
        '2606:4700:1:1::1',
        '2606:4700:1:1:ffff::2',
        '2606:4700:0001:0001::3',
        '2606:4700:1:2::1',
      ]),
      [200, 200, 429, 200],
    );
  });

  it('keys a private or loopback client by its peer address', async () => {
    const app = await limited();
    asserts.assertEquals(
      await statuses(app, [
        '10.0.0.1',
        '10.0.0.2',
        '127.0.0.1',
        '10.0.0.1',
        '::ffff:10.0.0.1',
      ]),
      [200, 200, 200, 200, 429],
    );
  });

  it('never keys by a forwarded hop when trustProxy resolves no client', async () => {
    const app = await limited({ trustProxy: 1 });
    const seen: number[] = [];
    for (const hop of ['10.0.0.1', '10.0.0.2', '10.0.0.3']) {
      seen.push(
        ...await statuses(app, [''], { 'x-forwarded-for': hop }),
      );
    }
    asserts.assertEquals(seen, [200, 200, 429]);
  });

  it('keys an IPv4-mapped address as its IPv4 address', async () => {
    const app = await limited();
    asserts.assertEquals(
      await statuses(app, [
        '8.8.8.8',
        '::ffff:8.8.8.8',
        '::ffff:808:808',
        '::ffff:8.8.4.4',
        '8.8.4.4',
        '8.8.4.4',
      ]),
      [200, 200, 429, 200, 200, 429],
    );
  });
});
