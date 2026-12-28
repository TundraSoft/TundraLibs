/**
 * Metadata of a `ModuleError`: the keys below, and any others as template
 * values.
 */
export type ModuleErrorMeta = {
  /** The name of the module concerned. */
  module: string;
  /**
   * Replaces the code's text for this one error. It is used as written: a
   * `${key}` in it is not filled in.
   */
  message?: string;
  /** Field name to what is wrong with it. */
  fields?: Readonly<Record<string, string>>;
  /** Details for whoever fixes it, not for whoever caused it. */
  debug?: unknown;
} & Record<string, unknown>;
