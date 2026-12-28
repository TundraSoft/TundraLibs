/**
 * @fileoverview `rateLimit` — fixed-window rate limiting with
 * transport-aware keying: client address on HTTP, connection id on
 * sockets. Counting is ONE hook, {@link RateLimitHooks.increment},
 * atomic by contract — a redis `INCR` + `EXPIRE NX`, a cacher increment
 * — so a shared window across replicas has no read-modify-write race.
 * The bundled {@link memoryRateLimitHooks} is the per-process default.
 *
 * @module
 */

import { expandIPv6 } from '@tundralibs/utils';
import { RapidError } from '../errors/mod.ts';
import type { RapidContext, RapidMiddleware } from '../types/mod.ts';
import { expiringMap } from '../utils/expiringMap.ts';
import { meterAction } from '../utils/Meter.ts';

/** One fixed-window counter for a key. */
export type RateLimitWindow = {
  /** Hits counted in the current window, this one included. */
  count: number;
  /** Epoch milliseconds at which the window resets. */
  resetAt: number;
};

/**
 * The counting hook `rateLimit()` calls once per counted invocation.
 * Increment `key`'s counter for the current window and return it; when
 * no live window exists, start one that resets `window` seconds from
 * now with `count: 1`. Must be atomic per key across replicas for the
 * limit to hold — the in-memory default is atomic by being synchronous.
 */
export type RateLimitHooks = {
  increment(
    key: string,
    window: number,
  ): RateLimitWindow | Promise<RateLimitWindow>;
};

/** Options for {@link rateLimit}. */
export type RateLimitOptions = {
  /**
   * Hits allowed per window per key. A function decides for each invocation
   * that `key` does not exempt, before the hit is counted; when it throws, or
   * returns anything but a positive integer (`RAPID_CONFIG`), the invocation
   * fails. Pair it with a `key` for the same caller: the default is an address.
   * @default 60
   */
  max?: number | ((ctx: RapidContext) => number | Promise<number>);
  /**
   * Window length in SECONDS (fixed window). A positive integer.
   * @default 60
   */
  window?: number;
  /**
   * Key extractor — return `null` to EXEMPT the invocation.
   *
   * ⚠ `ctx.remoteAddress` is the socket peer unless `server.trustProxy`
   * names the proxy hop count, and it is `''` for private/loopback
   * addresses. The default then uses the socket peer while `trustProxy` is
   * off, so behind a reverse proxy every client shares the proxy's bucket;
   * with `trustProxy` on they share `'unknown'`. Set `trustProxy`, or key on
   * an identity of your own.
   * @default the client address on HTTP (an IPv6 address by its /64, an
   *   IPv4-mapped one as its IPv4; 'unknown' when there is none), the
   *   connection id on SOCKET (a per-connection budget)
   */
  key?: (ctx: RapidContext) => string | null;
  /**
   * The counting backend. Inject a redis/cacher-backed `increment` to
   * share the window across replicas.
   * @default {@link memoryRateLimitHooks} bounded by {@link maxKeys}
   */
  hooks?: RateLimitHooks;
  /**
   * Bound on distinct keys the default memory hooks keep; ignored when
   * `hooks` are injected.
   * @default 100000
   */
  maxKeys?: number;
  /**
   * Stamp the rate headers on HTTP responses — on every counted
   * response, before `next()`, so they survive an error override.
   * `true` for the common `x-ratelimit-limit` / `-remaining` / `-reset`
   * names plus `retry-after` on rejection; an object to rename any of
   * them (the IETF draft's `RateLimit-Limit` / `RateLimit-Remaining` /
   * `RateLimit-Reset`, say); `false` to send none. Values: `limit` = the
   * `max` that applied; `remaining` = hits left (never below 0); `reset` = the
   * window's end as an absolute epoch time in SECONDS; `retryAfter` =
   * seconds until then, at least 1.
   * @default true
   */
  headers?: boolean | {
    /** @default 'x-ratelimit-limit' */
    limit?: string;
    /** @default 'x-ratelimit-remaining' */
    remaining?: string;
    /** @default 'x-ratelimit-reset' */
    reset?: string;
    /** Sent on rejection, seconds until the window resets. @default 'retry-after' */
    retryAfter?: string;
  };
};

/** RFC 9110 header-name token. */
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Default bound on distinct keys the memory hooks keep. */
const DEFAULT_MAX_KEYS = 100_000;

/**
 * Per-process {@link RateLimitHooks} — synchronous, so race-free. Holds
 * at most `maxKeys` live windows (expired ones are evicted first, then
 * the oldest), so a client-derived `key` cannot grow memory without
 * bound.
 *
 * @throws {RapidError} RAPID_CONFIG when `maxKeys` is not a positive
 *   integer.
 */
export function memoryRateLimitHooks(
  options: { maxKeys?: number } = {},
): RateLimitHooks {
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  if (!Number.isInteger(maxKeys) || maxKeys < 1) {
    throw new RapidError('RAPID_CONFIG', {
      message: 'memoryRateLimitHooks maxKeys must be a positive integer',
      details: { maxKeys },
    });
  }
  const windows = expiringMap<RateLimitWindow>({ maxEntries: maxKeys });
  return {
    increment(key, window) {
      const now = Date.now();
      const current = windows.get(key);
      const next: RateLimitWindow =
        current === undefined || current.resetAt <= now
          ? { count: 1, resetAt: now + window * 1000 }
          : { count: current.count + 1, resetAt: current.resetAt };
      windows.set(key, next, (next.resetAt - now) / 1000);
      return next;
    },
  };
}

/**
 * One client's part of an address: an IPv4 address whole, an IPv6 address its
 * /64 — a client is routinely handed all of one. IPv4-mapped is IPv4.
 */
function addressKey(address: string): string {
  const expanded = expandIPv6(address);
  if (expanded === null) return address;
  const groups = expanded.split(':').map((group) => parseInt(group, 16));
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return groups.slice(6).flatMap((g) => [g >> 8, g & 0xff]).join('.');
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

/** The default transport-aware key (see {@link RateLimitOptions.key}). */
function defaultKey(ctx: RapidContext): string {
  if (ctx.type === 'HTTP') {
    // With no proxy trusted the chain holds only the socket peer. With one
    // trusted it can start at a forwarded entry, which the client may forge.
    const address = ctx.remoteAddress ||
      (ctx.app.option('server')?.trustProxy ? '' : ctx.remoteAddrList[0] ?? '');
    return addressKey(address) || 'unknown';
  }
  return ctx.connectionId;
}

/** Refuse a budget that would mean no limit; the message is what gets logged. */
function assertPositive(name: 'max' | 'window', value: number): void {
  if (Number.isInteger(value) && value >= 1) return;
  throw new RapidError('RAPID_CONFIG', {
    message: `rateLimit ${name} must be a positive integer, got ${
      String(value)
    }`,
    details: { [name]: value },
  });
}

/**
 * Build the limiter.
 *
 * @throws {RapidError} RAPID_CONFIG when `max`/`window` (or `maxKeys`,
 *   when the memory hooks are in use) are not positive integers, or a
 *   header name is not a token (factory time; per invocation for the
 *   result of a `max` function).
 * @throws {RapidError} RAPID_RATE_LIMITED (429) as a rejection of the
 *   middleware's promise when the key's window is over budget — on
 *   HTTP the rate headers (and `retry-after`) are already stamped and
 *   survive the error override.
 */
export function rateLimit(options: RateLimitOptions = {}): RapidMiddleware {
  const max = options.max ?? 60;
  const window = options.window ?? 60;
  if (typeof max !== 'function') assertPositive('max', max);
  assertPositive('window', window);
  const hooks = options.hooks ??
    memoryRateLimitHooks({ maxKeys: options.maxKeys });
  const key = options.key ?? defaultKey;
  const names = options.headers === false ? undefined : {
    limit: 'x-ratelimit-limit',
    remaining: 'x-ratelimit-remaining',
    reset: 'x-ratelimit-reset',
    retryAfter: 'retry-after',
    ...(typeof options.headers === 'object' ? options.headers : {}),
  };
  for (const [option, value] of Object.entries(names ?? {})) {
    if (!TOKEN.test(value)) {
      throw new RapidError('RAPID_CONFIG', {
        message:
          `rateLimit headers.${option} '${value}' is not a valid header name`,
        details: { [option]: value },
      });
    }
  }

  return async (ctx, next) => {
    const bucket = key(ctx);
    if (bucket === null) return await next();
    let limit: number;
    if (typeof max === 'function') {
      limit = await max(ctx);
      assertPositive('max', limit);
    } else limit = max;
    const { count, resetAt } = await hooks.increment(bucket, window);
    if (ctx.type === 'HTTP' && names !== undefined) {
      ctx.setHeader(names.limit, String(limit));
      ctx.setHeader(names.remaining, String(Math.max(0, limit - count)));
      ctx.setHeader(names.reset, String(Math.ceil(resetAt / 1000)));
    }
    if (count > limit) {
      if (ctx.type === 'HTTP' && names !== undefined) {
        ctx.setHeader(
          names.retryAfter,
          String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))),
        );
      }
      ctx.meter?.middleware('rateLimit', 'rejected', meterAction(ctx));
      throw new RapidError('RAPID_RATE_LIMITED', {
        details: { max: limit, window },
      });
    }
    await next();
  };
}
