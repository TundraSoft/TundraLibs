/**
 * @fileoverview {@link McpOptions} — the options of `mcp()`.
 *
 * @module
 */

/** One Model Context Protocol server: its address, what it calls itself, who may use it. */
export type McpOptions = {
  /** Where it is served, for example `/mcp`. */
  path: string;
  /**
   * The name clients show.
   * @default the app's `name`
   */
  name?: string;
  /** @default '1.0.0' */
  version?: string;
  /** What the model is told about using the server as a whole. */
  instructions?: string;
  /** Guards the whole address, judged by `app.auth()` before any message is read. */
  access?: string;
  /**
   * `'access'` lists only the tools and prompts this caller may run. Without it
   * every caller sees them all; running one is judged either way.
   */
  filter?: 'access';
  /**
   * Seconds a client may keep a list before asking again.
   * @default 300
   */
  ttl?: number;
  /**
   * Turns the error a tool or prompt failed with, refused input included, into
   * the one to answer with, usually a `RapidError`. An error rapid does not know is a 500, whose message the
   * model never sees; `app.use()` and `app.onError` do not get to change that,
   * since the request itself succeeds. Returning nothing keeps the error.
   */
  mapError?: (error: unknown) => unknown;
  /**
   * The web origins whose pages may call, for example
   * `https://app.example`. A request with any other `Origin` is a 403; one
   * without the header, as every client outside a browser sends, is let in.
   * @default []
   */
  origins?: readonly string[];
};
