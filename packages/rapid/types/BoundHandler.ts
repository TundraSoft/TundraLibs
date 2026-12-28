/**
 * @fileoverview {@link RapidBoundHandler} — a route function whose arguments
 * come from binders.
 *
 * @module
 */

import type { RapidBoundReply } from './BoundReply.ts';

/** Receives what the route's `bind` names, in order, and returns the reply. */
export type RapidBoundHandler<A extends readonly unknown[]> = (
  ...args: A
) => RapidBoundReply;
