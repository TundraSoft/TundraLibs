/**
 * @fileoverview {@link runHandler} — a route's handler, through the route's
 * cache when it declares one. A request and a composed page's part both run
 * a handler here, so they share one cache entry.
 *
 * @module
 */

import type { HTTPContext } from '../context/HTTPContext.ts';
import type {
  RapidContextResponse,
  RapidContextState,
  RapidRouteEntry,
  RapidTaggedReply,
} from '../types/mod.ts';
import { extractBind, untagged } from './bindings.ts';
import { cached, type CacheHost, storableReply } from './cache.ts';

/** What a handler answers, before `adaptReply`. */
type Returned = RapidContextResponse | RapidTaggedReply | void;

/**
 * Run `entry`'s handler for `ctx`. A cached route stores a 2xx data reply
 * without cookies: `status`, `content`, `paging` and its headers, those the
 * handler set on the context included.
 */
export function runHandler<S extends RapidContextState>(
  ctx: HTTPContext<S>,
  host: CacheHost,
  entry: RapidRouteEntry<S>,
): Returned | Promise<Returned> {
  if (entry.cache === undefined) return entry.handler(ctx);
  let set: [string, string][] = [];
  return cached<RapidContextResponse | void>(
    ctx as unknown as HTTPContext<RapidContextState>,
    host,
    {
      // The auto-HEAD sibling shares its GET's entries, so one
      // invalidation drops both.
      source: `GET ${entry.path}`,
      ...(entry.version !== undefined ? { version: entry.version } : {}),
      cache: entry.cache,
      params: ctx.params,
      bind: (binder) => extractBind(binder, ctx),
      checkReads: true,
    },
    async () => {
      const before = new Map(ctx._outboundHeaders());
      const reply = untagged(await entry.handler(ctx), ctx);
      set = ctx._outboundHeaders().filter(([name, value]) =>
        name !== 'set-cookie' && before.get(name) !== value
      );
      return reply;
    },
    (reply) => storableReply(reply, set),
    (stored) => stored as RapidContextResponse,
  );
}
