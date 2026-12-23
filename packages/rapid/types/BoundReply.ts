/**
 * @fileoverview {@link RapidBoundReply} — what a handler with `bind` returns.
 *
 * @module
 */

import type { RapidContextResponse } from './context/Response.ts';
import type { RapidTaggedReply } from './TaggedReply.ts';

/**
 * A handler with `bind` has no context to answer through, so it returns its
 * reply: a {@link RapidContextResponse}, or a {@link RapidTaggedReply} for
 * the app's `adaptReply`. Checked at run time too.
 */
export type RapidBoundReply =
  | RapidContextResponse
  | RapidTaggedReply
  | Promise<RapidContextResponse | RapidTaggedReply>;
