import type { PactOAuthServerHooks } from './PactOAuthServerHooks.ts';

/** What `oauthServer` is configured with. */
export type PactOAuthServerOptions = {
  /**
   * This server's own address, exactly as `authorizationServers` in the
   * resource metadata spells it. `https`, or `http` on localhost, 127.0.0.1
   * and [::1]; no query, fragment or credentials.
   */
  readonly issuer: string;
  /**
   * The addresses tokens are issued for, each spelled like the `url` the
   * middleware is given.
   */
  readonly resources: readonly string[];
  /** Listed in the metadata document; nothing is checked against them. */
  readonly scopes?: readonly string[];
  /**
   * Where the app serves its routes.
   *
   * @default `<issuer>/oauth/authorize`, `/oauth/token`, `/oauth/revoke`
   */
  readonly endpoints?: {
    readonly authorize?: string;
    readonly token?: string;
    readonly revoke?: string;
  };
  /** Minutes an access token lives. @default 60 */
  readonly accessTtl?: number;
  /**
   * Minutes a connection lives after its last refresh, at least `accessTtl`.
   *
   * @default 43200, or `accessTtl` when that is longer
   */
  readonly refreshTtl?: number;
  /**
   * Seconds the previous refresh token is still accepted. With 0 a client
   * that loses the reply to a refresh, or refreshes twice at once, has to
   * sign in again.
   *
   * @default 0
   */
  readonly refreshGrace?: number;
  /**
   * Whether `getClient` understands ids that are `https://` addresses, for
   * the metadata document to say.
   *
   * @default false
   */
  readonly clientDocuments?: boolean;
  readonly hooks: PactOAuthServerHooks;
};
