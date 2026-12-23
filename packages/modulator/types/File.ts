/**
 * @fileoverview {@link ModuleFile} — what a `file()` access point returns.
 *
 * @module
 */

/** A file for the caller to save. */
export type ModuleFile = {
  readonly kind: 'file';
  /** The suggested file name. */
  readonly name: string;
  /** The media type, `text/csv`. */
  readonly type: string;
  readonly body:
    | string
    | Uint8Array
    | ReadableStream<Uint8Array>
    | AsyncIterable<Uint8Array | string>;
};
