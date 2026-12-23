/**
 * @fileoverview `compose` — the middleware-onion runner shared by every
 * transport's invocation cycle, decoupled for independent testing.
 *
 * @module
 */
import type { RapidContextState } from '../types/mod.ts';
import type { Context } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import { isThenable } from './isThenable.ts';

/**
 * The callable shape `compose` runs — structural, so BOTH universal
 * middleware (accepting the context union) and transport-scoped
 * middleware (accepting exactly `C`) fit the same chain.
 */
type ComposableMiddleware<C> = (
  ctx: C,
  next: () => void | Promise<void>,
) => void | Promise<void>;

/** Shared resolved promise returned by `next()` when downstream completes synchronously. */
const RESOLVED_VOID: Promise<void> = Promise.resolve();

/** Preserves async-dispatch settlement timing for abandonment detection (async path only). */
async function wrapAsync(p: Promise<void>): Promise<void> {
  return await p;
}

/** Log an abandoned downstream rejection without leaking an unhandled rejection. */
function watchAbandoned(
  ctx: {
    requestId?: string;
    action?: string;
    app?: {
      log: { warn(message: string, meta: Record<string, unknown>): void };
    };
  },
  downstream: Promise<void>,
): void {
  downstream.catch((error: unknown) => {
    // Structurally guarded: unit tests drive compose with bare
    // context doubles that carry no app.
    ctx.app?.log.warn(
      'a handler rejected after a middleware abandoned next() — return or await next()',
      {
        requestId: ctx.requestId,
        action: ctx.action,
        error: error instanceof Error ? error.message : String(error),
      },
    );
  });
}

/**
 * Compose an onion of middleware into a single `(ctx, next)` runner. A
 * nullish slot is SKIPPED (it never aborts the chain).
 *
 * Sync-through: when every middleware and `next` return synchronously,
 * the runner completes without allocating a `Promise` or microtask hop.
 *
 * A middleware's OWN throw propagates unwrapped to the disclosure boundary
 * (`RapidError.from` classifies it — a guardian failure → 400, else 500);
 * `compose` never re-codes what flows through it. The one error it raises
 * itself is the `next()`-twice programmer bug below.
 *
 * @throws {@link RapidError} RAPID_UNHANDLED — rejects the runner's promise when
 *   a middleware calls `next()` more than once (a server bug; surfaces as 500).
 */
export const compose = <
  S extends RapidContextState,
  C extends Context<S, unknown>,
>(
  middleware: readonly ComposableMiddleware<C>[],
): (ctx: C, next: () => void | Promise<void>) => void | Promise<void> => {
  // Filter nullish slots once at compose time so runtime dispatch never
  // has to check for holes (and an all-nullish list takes the empty fast path).
  let compacted:
    | ComposableMiddleware<C>[]
    | readonly ComposableMiddleware<C>[] = middleware;
  for (let i = 0; i < middleware.length; i++) {
    if (!middleware[i]) {
      compacted = middleware.filter(Boolean);
      break;
    }
  }
  const len = compacted.length;
  // Zero-middleware fast path: with no onion to run, the runner is just
  // "call the handler". Returning `next` directly avoids allocating the
  // per-call `dispatch`/`next` closures and the index bookkeeping the
  // general runner sets up on EVERY invocation — a cost a route/command/
  // command with no middleware (the common case) would otherwise pay for
  // nothing. The transports already cache this runner per registration,
  // so the saving lands once per request.
  if (len === 0) {
    return (_ctx: C, next: () => void | Promise<void>): void | Promise<void> =>
      next();
  }
  const list = compacted;
  return (ctx: C, next: () => void | Promise<void>): void | Promise<void> => {
    let index = -1;

    const dispatch = (i: number): void | Promise<void> => {
      if (i <= index) {
        return Promise.reject(
          new RapidError('RAPID_UNHANDLED', {
            message: 'next() called multiple times — a middleware invoked ' +
              'next() more than once',
          }),
        );
      }
      index = i;
      if (i === len) {
        try {
          return next();
        } catch (err) {
          return Promise.reject(err);
        }
      }
      const fn = list[i]!;
      try {
        // A middleware that abandons next() (`void next()`, no return)
        // leaves the downstream promise unowned: a handler throw that
        // lands after the middleware returned would then be a
        // process-fatal unhandled rejection instead of a disclosed
        // response. Abandonment is DETECTED only when downstream is a
        // promise that was NOT returned directly (`out !== downstream`)
        // and is still pending when the middleware settles.
        let downstream: Promise<void> | undefined;
        let downstreamSettled = false;
        const out = fn(ctx, () => {
          const res = dispatch(i + 1);
          if (isThenable(res)) {
            downstream = wrapAsync(res as Promise<void>);
            downstream.then(
              () => {
                downstreamSettled = true;
              },
              () => {
                downstreamSettled = true;
              },
            );
            return downstream;
          }
          // `RapidMiddleware` guarantees `next()` returns a `Promise<void>`
          // (callers like `timeout()` call `next().catch(...)` / `Promise.race`).
          // Returning a shared resolved promise honours that contract with
          // zero per-request allocation.
          return RESOLVED_VOID;
        });
        if (downstream === undefined) {
          return out === RESOLVED_VOID ? undefined : out;
        }
        // Middleware returned `next()` directly: caller owns the promise.
        if (out === downstream) return out;
        if (isThenable(out)) {
          return (out as Promise<void>).then(
            (value) => {
              if (!downstreamSettled) watchAbandoned(ctx, downstream!);
              return value;
            },
            (error: unknown) => {
              if (!downstreamSettled) watchAbandoned(ctx, downstream!);
              throw error;
            },
          );
        }
        if (!downstreamSettled) watchAbandoned(ctx, downstream);
        return out;
      } catch (err) {
        return Promise.reject(err);
      }
    };

    return dispatch(0);
  };
};
