/**
 * @fileoverview {@link ModuleUnitOfWork} — the port that makes changes all or nothing.
 *
 * @module
 */

/** Implement it over a database transaction. */
export type ModuleUnitOfWork<C = unknown> = {
  /**
   * Run `work`, keep what it did when it resolves, undo it when it throws,
   * and settle as `work` did. Modules read `context`, such as a transaction
   * handle, with `this.unit()`.
   */
  run<T>(work: (context: C) => Promise<T>): Promise<T>;
  /**
   * What `this.unit()` returns when no unit is open, such as the plain
   * database handle. With it a module needs no other way to the database.
   * @default undefined
   */
  readonly outside?: C;
};
