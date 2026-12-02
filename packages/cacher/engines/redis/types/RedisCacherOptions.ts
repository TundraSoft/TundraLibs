import type { EnginePoolOptions, EngineSSLOptions } from '@tundralibs/drivers';
import type { CacherOptions } from '../../../types/mod.ts';

/**
 * Configuration options for the Redis cacher.
 *
 * `host` is required; the constructor throws `CONFIG_MISSING` when it
 * isn't supplied. All TLS configuration is delegated to the underlying
 * `RedisEngine` via the standard {@link EngineSSLOptions} shape — both
 * inline PEM (`ca`/`cert`/`key`) and file paths (`caFile`/`certFile`/
 * `keyFile`) are accepted, plus `rejectUnauthorized` and `enforce`.
 *
 * @extends CacherOptions Base options inherited by all cachers
 * @see {@link RedisCacher} The class that uses these options
 * @see {@link CacherOptions} For common caching options
 * @example
 * ```ts
 * const options: RedisCacherOptions = {
 *   host: 'localhost',
 *   port: 6379,
 *   password: 'securepassword',
 *   db: 0,
 *   defaultExpiry: 600,
 *   ssl: { caFile: '/etc/ssl/redis-ca.pem' },
 * };
 * ```
 */
export type RedisCacherOptions = CacherOptions & {
  /** The Redis server host. Required. */
  host: string;

  /** The Redis server port. Defaults to 6379 if not specified. */
  port?: number;

  /** Optional Redis username for authentication. */
  username?: string;

  /** Optional Redis password for authentication. */
  password?: string;

  /** Optional Redis database number. */
  db?: number;

  /**
   * TLS configuration. Pass `true` for default TLS (system roots,
   * no client cert), or an {@link EngineSSLOptions} object for fine
   * control. Forwarded verbatim to the underlying `RedisEngine`.
   */
  ssl?: boolean | EngineSSLOptions;

  /**
   * Connection pool of the underlying `RedisEngine`, forwarded verbatim.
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
