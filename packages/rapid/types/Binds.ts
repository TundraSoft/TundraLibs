/**
 * @fileoverview {@link RapidBinds} — the bind TUPLE that drives a
 * handler's parameter types.
 *
 * @module
 */

import type { RapidBinder } from './Binder.ts';

/**
 * Maps a parameter tuple `A` to the binder tuple that produces it —
 * `bind: [param('id'), payload(Schema)]` infers
 * `A = [string, Schema]`, so the handler's parameters are checked
 * against the binds where the route is registered (arity overflow
 * included).
 */
export type RapidBinds<A extends readonly unknown[]> = {
  readonly [K in keyof A]: RapidBinder<A[K]>;
};
