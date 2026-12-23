/**
 * @fileoverview {@link ModuleToolCallOptions} — limits on one tool call.
 *
 * @module
 */

/** Limits on one tool call. */
export type ModuleToolCallOptions = {
  /**
   * The most bytes of a file or a stream to answer with. A longer file is an
   * error; a longer stream is cut after a whole row, and says so.
   * @default 100_000
   */
  readonly maxBytes?: number;
};
