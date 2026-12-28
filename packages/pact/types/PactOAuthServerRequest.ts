/** What a client asks for, or why the request is refused. */
export type PactOAuthServerRequest =
  | {
    readonly ok: true;
    /** `name` and `uri` are the client's own words: escape them. */
    readonly client: {
      readonly id: string;
      readonly name: string;
      readonly uri?: string;
    };
    /** The host of a client whose id is an `https://` address. */
    readonly clientHost?: string;
    /** The host the person is sent back to. Always show it. */
    readonly redirectHost: string;
    /**
     * The person is sent to a program on their own computer, which any
     * program there can pretend to be. Warn them.
     */
    readonly loopback: boolean;
    /** Empty when the client named none: choose for it. */
    readonly scopes: readonly string[];
    readonly resource: string;
  }
  | {
    readonly ok: false;
    /** An OAuth error code, such as `invalid_request`. */
    readonly error: string;
    readonly description: string;
    /**
     * The address that tells the client. Absent when the client or its
     * redirect address is not known to be real.
     */
    readonly returnUrl?: string;
  };
