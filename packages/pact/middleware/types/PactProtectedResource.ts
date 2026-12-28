/**
 * @fileoverview {@link PactProtectedResource} — one address the middleware
 * accepts OAuth access tokens at.
 *
 * @module
 */

/** One address that accepts OAuth access tokens issued for it. */
export type PactProtectedResource = {
  /**
   * The address, exactly as clients use it: a token's `resource` must equal
   * it. Absolute `https`, or `http` on localhost, 127.0.0.1 and [::1]; no
   * fragment, no credentials. Requests are matched on its path.
   */
  readonly url: string;
  /** The scopes a client should ask for, sent in the 401 challenge. */
  readonly scopes?: readonly string[];
  /**
   * Where the RFC 9728 document is served.
   *
   * @default the well-known address of `url` (`resourceMetadataUrl`)
   */
  readonly metadataUrl?: string;
};
