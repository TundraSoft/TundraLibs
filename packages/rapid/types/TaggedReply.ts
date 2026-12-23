/**
 * @fileoverview {@link RapidTaggedReply} — a handler's return value that is
 * not a reply yet.
 *
 * @module
 */

/**
 * A value that names its own `kind` instead of carrying `content`. The
 * app's {@link RapidReplyAdapter} turns it into a reply; without one it is
 * RAPID_RESPONSE_INVALID.
 */
export type RapidTaggedReply = {
  readonly kind: string;
  readonly content?: never;
};
