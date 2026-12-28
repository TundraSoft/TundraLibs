/** An OAuth client that may ask a person to connect it. */
export type PactOAuthServerClient = {
  /** The `client_id`. An `https://` address names a public client. */
  readonly id: string;
  /** Shown to the person who is asked. The client chose it: escape it. */
  readonly name: string;
  /**
   * Where the person may be sent back to. Only `https` addresses, and `http`
   * on 127.0.0.1, [::1] and localhost, are ever used.
   */
  readonly redirectUris: readonly string[];
  /** The client's home page. */
  readonly uri?: string;
  /** With `refresh_token` in it, the client gets refresh tokens unasked. */
  readonly grantTypes?: readonly string[];
  /**
   * sha-256, in hex, of the secret of a client you registered yourself. The
   * secret must be generated, never chosen: a plain hash does not protect a
   * guessable one. Without it the client is public.
   */
  readonly secretHash?: string;
};
