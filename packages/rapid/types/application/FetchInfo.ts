/**
 * @fileoverview {@link RapidApplicationFetchInfo} — the per-request
 * extras a host may hand `Application.fetch()` alongside the `Request`.
 *
 * @module
 */

/**
 * What the host knows about a request that the `Request` itself does
 * not carry. Rapid stays host-agnostic: a Worker passes
 * `request.headers.get('cf-connecting-ip')`, `Deno.serve` passes
 * `info.remoteAddr.hostname`, a test passes nothing.
 */
export type RapidApplicationFetchInfo = {
  /** Client address; `ctx.remoteAddress` is `''` when absent. */
  remoteAddress?: string | null;
  /**
   * The host's way to keep running after the response — a Worker passes
   * `ctx.waitUntil.bind(ctx)`. It is handed a promise for each
   * `app.onFinish` hook that returned one and, when a tracer exporter is
   * configured, one that flushes it: the exporter's `forceFlush()`, so an
   * exporter without one is not waited for. Without `waitUntil` a Worker
   * cancels that work and loses the spans a batching exporter still holds.
   */
  waitUntil?: (promise: Promise<unknown>) => void;
};
