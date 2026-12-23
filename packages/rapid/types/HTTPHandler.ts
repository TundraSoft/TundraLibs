/**
 * @fileoverview {@link RapidHTTPHandler} — the HTTP route handler signature.
 *
 * @module
 */

import type { HTTPContext } from '../context/mod.ts';
import type { RapidContextResponse } from './context/Response.ts';
import type { RapidContextState } from './context/State.ts';
import type { RapidTaggedReply } from './TaggedReply.ts';

/**
 * A handler either SETS `ctx.response` or RETURNS the reply, which applies
 * only when nothing was set. A returned {@link RapidTaggedReply} goes
 * through the app's `adaptReply`. `S` is the app's state shape.
 */
export type RapidHTTPHandler<S extends RapidContextState = RapidContextState> =
  (
    ctx: HTTPContext<S>,
  ) =>
    | RapidContextResponse
    | RapidTaggedReply
    | void
    | Promise<RapidContextResponse | RapidTaggedReply | void>;
