/**
 * @fileoverview {@link RapidBoundReply} — what a handler with `bind` returns.
 *
 * @module
 */

import type { RapidContextResponse } from './context/Response.ts';

/**
 * A handler with `bind` has no context to answer through, so it returns its
 * reply. Checked at run time too.
 */
export type RapidBoundReply =
  | RapidContextResponse
  | Promise<RapidContextResponse>;
