/**
 * @fileoverview {@link ModuleStream} — what a `stream(...)` access point returns.
 *
 * @module
 */

/**
 * Every row of a list, one at a time, for a list too long to hold. The
 * delivery picks the format. Rows are read after the method returned, so
 * outside its unit of work.
 */
export type ModuleStream<T> = {
  readonly kind: 'stream';
  readonly rows: AsyncIterable<T>;
};
