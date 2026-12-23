/**
 * @fileoverview {@link RapidReplyAdapter} — what `app.adaptReply` takes.
 *
 * @module
 */

import type { RapidContextResponse } from './context/Response.ts';
import type { RapidTaggedReply } from './TaggedReply.ts';

/**
 * Turn a handler's tagged return value into a reply. `undefined`
 * for a `kind` it does not know, which is then RAPID_RESPONSE_INVALID.
 */
export type RapidReplyAdapter = (
  reply: RapidTaggedReply,
) => RapidContextResponse | undefined;
