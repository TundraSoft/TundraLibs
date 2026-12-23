/**
 * @fileoverview {@link ModuleSchema} — what this package needs from a guardian schema.
 *
 * @module
 */

/**
 * A `@tundralibs/guardian` schema, seen by its output type `T`. Structural,
 * so a finished chain (`.optional()`, `.nullable()`) fits as well.
 */
export type ModuleSchema<T = unknown> = {
  /** Validate `value` and return it typed, or throw. */
  parse(value: unknown): T;
  /** The schema as JSON schema, for the host's spec. */
  toJSONSchema(): Record<string, unknown>;
};
