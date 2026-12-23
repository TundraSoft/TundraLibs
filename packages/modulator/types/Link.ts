/**
 * @fileoverview {@link ModuleLink} — what a `link()` access point returns.
 *
 * @module
 */

/** Where to fetch a file that outside storage holds. */
export type ModuleLink = {
  readonly kind: 'link';
  /** Complete, with whatever signature the storage needs. */
  readonly url: string;
  /** The suggested file name. */
  readonly name?: string;
  /** The media type, `image/png`. */
  readonly type?: string;
  /** When `url` stops working. */
  readonly expiresAt?: Date;
};
