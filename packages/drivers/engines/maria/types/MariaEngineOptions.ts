import type {
  EngineConnectOptions,
  SQLEngineOptions,
} from '../../../types/mod.ts';

/**
 * Configuration options for `MariaEngine`.
 *
 * Network fields (`host`, `port`, `username`, `password`, `database`)
 * are inherited from {@link SQLEngineOptions}. The constructor enforces
 * that `host`, `database`, and `username` are present.
 *
 * @extends SQLEngineOptions
 */
export type MariaEngineOptions = SQLEngineOptions & EngineConnectOptions & {
  /**
   * Application name sent as the `program_name` connect attribute (visible
   * in `performance_schema.session_connect_attrs`). Defaults to the
   * engine's `Name`.
   */
  applicationName?: string;
  /**
   * Let the connector fetch a MySQL server's RSA public key, which MySQL
   * 8's default `caching_sha2_password` login needs to send the password
   * on a connection without TLS. The key arrives unauthenticated, so set
   * it only on a network you trust; with `ssl` it is not needed. Defaults
   * to `false`.
   */
  allowPublicKeyRetrieval?: boolean;
};
