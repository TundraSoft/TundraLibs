/**
 * @fileoverview {@link ModuleUpload} — an uploaded file, as a method receives it.
 *
 * @module
 */

/** One uploaded file. Read `body` once, or all of it with `bytesOf(body)`. */
export type ModuleUpload = {
  /** The name the sender gave it. Never use it as a path. */
  readonly name: string;
  /** The media type the sender declared. The content is not inspected. */
  readonly type: string;
  /** Bytes, when the sender said. */
  readonly size?: number;
  /**
   * The content. Reading it throws INVALID as soon as it is longer than the
   * input's maximum, or than `size`.
   */
  readonly body: AsyncIterable<Uint8Array>;
};
