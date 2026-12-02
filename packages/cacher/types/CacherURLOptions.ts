import type { CacherOptions } from './CacherOptions.ts';

/**
 * Options for `Cacher.create(name, url, options)`: what a URL cannot carry,
 * such as `defaultExpiry`, `pool`, timeouts, TLS certificates under `ssl`, a
 * Workers KV `binding`, or its `apiToken` and `baseURL`.
 *
 * The URL carries the server identity, so `host`, `port`, `username`,
 * `password`, `db` and `database` are rejected here at compile time and at
 * runtime.
 */
export type CacherURLOptions =
  & CacherOptions
  & Record<string, unknown>
  & {
    host?: never;
    port?: never;
    username?: never;
    password?: never;
    db?: never;
    database?: never;
  };
