/**
 * SSL / TLS configuration for a driver engine connection.
 *
 * @module
 */

import type { ClientTLSOptions } from '@tundralibs/compat/net';

/**
 * SSL / TLS configuration for the connection.
 *
 * - `boolean`: enable / disable SSL with default settings (system trust
 *   roots, no client cert).
 * - `object`: a {@link compat.ClientTLSOptions} (inline PEM via `cert` /
 *   `key` / `ca`, or paths via `certFile` / `keyFile` / `caFile`, plus
 *   `rejectUnauthorized` and `servername`) extended with one engine-only field,
 *   `enforce`. We deliberately mirror compat's shape so engines can
 *   pass the option straight through to `compat.connect` without a
 *   reshape step.
 *
 * `enforce` is the engine-layer addition:
 * - `true` (default) — any TLS failure (server doesn't speak TLS,
 *   cert chain invalid, handshake aborted) → throw.
 * - `false` — on TLS failure, silently fall back to a plain
 *   (unencrypted) TCP connection. Credentials and query data travel
 *   in cleartext. Only set `false` if the server explicitly allows
 *   plaintext **and** you understand the implications.
 *
 * ### Per-engine behaviour
 *
 * Same option name, different semantics — `enforce` is **not** uniform
 * because the underlying transport layer differs:
 *
 * | Engine    | `enforce: true` (default)            | `enforce: false`                                          |
 * |-----------|--------------------------------------|------------------------------------------------------------|
 * | Postgres  | TLS failure throws                   | Retries the connection plaintext, emits `notice`           |
 * | Redis     | TLS failure throws                   | Retries the connection plaintext, emits `notice`           |
 * | Memcached | TLS failure throws                   | Retries the connection plaintext, emits `notice`           |
 * | MariaDB   | TLS failure throws                   | **Ignored** — `npm:mariadb` has no auto-downgrade path     |
 * | MongoDB   | TLS failure throws                   | Reconnects without the `ssl` settings, emits `notice`      |
 * | SQLite    | Field ignored — embedded, no network |                                                            |
 *
 * Engines that own their wire protocol (Postgres, Redis, Memcached) can
 * actually fall back to plaintext on TLS failure because they manage
 * the socket themselves. MariaDB delegates to `npm:mariadb`, which
 * rejects on TLS failure with no retry shim. `npm:mongodb` has none
 * either, but reports each server's handshake error, so the MongoDB
 * engine closes that client and connects a second one without the TLS
 * settings `ssl` added. SQLite is in-process — `ssl` has no meaning there.
 *
 * `servername` (Postgres, MariaDB, MongoDB, Redis, Memcached) verifies the server
 * as that DNS name instead of `host` — for a database reached by an
 * address its certificate doesn't name, such as a private IP. @since 1.7.0
 */
export type EngineSSLOptions = ClientTLSOptions & { enforce?: boolean };
