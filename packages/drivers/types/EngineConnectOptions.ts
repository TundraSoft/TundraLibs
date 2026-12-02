/**
 * Connect deadline for the engines that hold their own sockets.
 *
 * @module
 */

/**
 * Accepted by the TCP engines — Postgres, MariaDB, Redis, Memcached and
 * MongoDB, and their aliases. The HTTP engines and SQLite do not take it.
 */
export type EngineConnectOptions = {
  /**
   * Milliseconds to open one connection — the TCP dial, TLS, and the
   * protocol handshake and login together — before the attempt fails. `0`
   * waits indefinitely. Default: `10000`.
   *
   * Postgres, MariaDB, Redis and Memcached fail with `CONNECTION_FAILED` and
   * free the pool slot. MongoDB hands it to its driver as `connectTimeoutMS`,
   * which bounds each socket; its `connect()` also waits for server
   * selection (`serverSelectionTimeoutMS`, 30 s unless set in
   * `driverOptions`).
   */
  connectTimeoutMs?: number;
};
