/**
 * @fileoverview The part of a Cloudflare D1 Workers binding that `D1Engine`
 * calls.
 * @module
 */

import type { D1RawMeta } from './D1RawMeta.ts';

/**
 * The part of a Cloudflare D1 Workers binding (`env.DB`) that `D1Engine`
 * calls, typed by shape so drivers needs no `@cloudflare/workers-types`
 * dependency. A `D1Database` fits, and so does the `D1DatabaseSession` that
 * `env.DB.withSession()` returns.
 */
export type D1Binding = {
  /** Prepares one statement with positional `?` placeholders. */
  prepare(sql: string): {
    /** Binds the values to the placeholders, in order. */
    bind(...values: unknown[]): {
      /** Runs the statement; rows come back for a read or `RETURNING`. */
      run(): Promise<{ results?: unknown[]; meta?: D1RawMeta }>;
    };
  };
};
