import type { EnginePoolOptions, EngineSSLOptions } from '@tundralibs/drivers';
import type { CacherOptions } from '../../../types/mod.ts';

/**
 * Configuration options for the Memcached cacher.
 *
 * `host` is required. All TLS configuration is delegated to the
 * underlying `MemcachedEngine` via the standard
 * {@link EngineSSLOptions} shape — both inline PEM (`ca`/`cert`/`key`)
 * and file paths (`caFile`/`certFile`/`keyFile`) are accepted, plus
 * `rejectUnauthorized` and `enforce`. Stock memcached doesn't speak
 * TLS unless built with `--enable-tls`; the relevant deployments are
 * managed offerings (e.g. AWS ElastiCache for Memcached).
 *
 * @extends CacherOptions
 * @see {@link MemCacher} The class that uses these options
 * @example
 * ```ts
 * const options: MemCacherOptions = {
 *   host: 'localhost',
 *   port: 11211,
 *   defaultExpiry: 600,
 * };
 * ```
 */
export type MemCacherOptions = CacherOptions & {
  /** The Memcached server host. Required. */
  host: string;

  /** The Memcached server port. Defaults to 11211 if not specified. */
  port?: number;

  /** Maximum buffer size for the Memcached client (in mb). Defaults to 10. */
  maxBufferSize?: number;

  /**
   * TLS configuration. Pass `true` for default TLS (system roots,
   * no client cert), or an {@link EngineSSLOptions} object for fine
   * control. Forwarded verbatim to the underlying `MemcachedEngine`.
   */
  ssl?: boolean | EngineSSLOptions;

  /**
   * Connection pool of the underlying `MemcachedEngine`, forwarded verbatim.
   * Defaults to `{ min: 1, max: 20 }`; on Cloudflare Workers it defaults to
   * drivers' single connection. Instances whose connection options (pool
   * included) are identical share one engine.
   */
  pool?: EnginePoolOptions;

  /**
   * Seconds to open one connection — the dial, TLS and the handshake
   * together — before it fails with `CONNECTION_FAILED`. `0` waits
   * indefinitely. Unset: the driver's default, 10 seconds. Forwarded as
   * the engine's `connectTimeoutMs`.
   */
  connectTimeout?: number;

  /**
   * Seconds a command may wait for its reply. Past it the operation fails
   * with `OPERATION_FAILED`, the driver's `QUERY_TIMEOUT` as its `cause`,
   * and the connection is discarded. Unset or `0`: no deadline. Forwarded
   * as the engine's `commandTimeoutMs`.
   */
  commandTimeout?: number;
};
