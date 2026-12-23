/**
 * @fileoverview {@link ModuleCliIo} — where the command line reads and writes.
 *
 * @module
 */

/** Replace the process's own streams, as a test does. */
export type ModuleCliIo = {
  /** Write to standard output. */
  out(chunk: string | Uint8Array): void | Promise<void>;
  /** Write a line to standard error. */
  err(line: string): void;
  /**
   * Ask a yes or no question. `undefined` when nobody can answer.
   * @default asks on a terminal, `undefined` elsewhere
   */
  confirm(question: string): Promise<boolean | undefined>;
};
