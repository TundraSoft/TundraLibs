/**
 * @fileoverview `D1BindingClient` — runs statements through a Cloudflare D1
 * Workers binding.
 * @module
 */

import type { D1Binding, D1QueryResult } from './types/mod.ts';

/**
 * Runs one statement per call through a D1 Workers binding and returns the
 * same normalized result as {@link D1HttpClient.query}. Values reach the
 * binding as given, and its errors are rethrown unchanged for the engine to
 * map.
 */
export class D1BindingClient {
  private readonly __binding: D1Binding;

  /** @param binding - The Worker's D1 binding, or a session from it. */
  constructor(binding: D1Binding) {
    this.__binding = binding;
  }

  /**
   * Runs one statement with positional params.
   *
   * @param sql - SQL text with positional (`?`) placeholders.
   * @param params - Bind values, in order.
   * @returns The rows as D1 returned them, and the normalized meta.
   */
  public async query<R = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<D1QueryResult<R>> {
    const { results, meta = {} } = await this.__binding.prepare(sql)
      .bind(...params).run();
    return {
      results: (results ?? []) as R[],
      meta: {
        changes: meta.changes ?? 0,
        lastRowId: meta.last_row_id ?? null,
        rowsRead: meta.rows_read,
        rowsWritten: meta.rows_written,
        duration: meta.duration,
      },
    };
  }
}
