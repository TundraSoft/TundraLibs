import type { PactOAuthServerReply } from './PactOAuthServerReply.ts';
import type { PactOAuthServerRequest } from './PactOAuthServerRequest.ts';

/** An OAuth sign-in server, as `oauthServer` returns it. */
export type PactOAuthServer = {
  /**
   * Check a request to connect. Call it on the consent page, once the person
   * has signed in.
   *
   * On `ok: false`, show an error page with `returnUrl` as a link and do not
   * redirect on your own: anyone can register any address, which would make
   * this page forward visitors anywhere. Redirect directly only for a client
   * you registered yourself.
   */
  authorize(query: string | URLSearchParams): Promise<PactOAuthServerRequest>;
  /**
   * The person agreed: the address to redirect them to, with a code for the
   * client. The whole request is checked again.
   *
   * @param answer.scopes - What the person approved: scopes the client asked
   *   for, or any when it named none.
   * @param answer.metadata - Copied to the connection and its access tokens.
   *
   * @throws {PactError} OAUTH_REQUEST_INVALID for a request `authorize`
   *   refuses or a scope that was not asked for; INVALID_CREDENTIALS when
   *   `userId` is not an active person.
   */
  approve(
    query: string | URLSearchParams,
    answer: {
      readonly userId: string;
      readonly scopes: readonly string[];
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
  ): Promise<string>;
  /**
   * The person refused: the address that tells the client. As with
   * `returnUrl`, show it as a link and redirect directly only for a client
   * you registered yourself: whoever refused saw something wrong.
   *
   * @throws {PactError} OAUTH_REQUEST_INVALID for a request `authorize`
   *   refuses.
   */
  deny(query: string | URLSearchParams): Promise<string>;
  /**
   * The token endpoint: a code or a refresh token for an access token.
   * Protocol errors are replies; a failing hook throws.
   *
   * @param form - The request body.
   * @param authorizationHeader - The request's `Authorization` header.
   */
  token(
    form: string | URLSearchParams,
    authorizationHeader?: string | null,
  ): Promise<PactOAuthServerReply>;
  /**
   * The RFC 7009 revocation endpoint. An access token and a refresh token
   * both end the whole connection.
   *
   * @param form - The request body.
   * @param authorizationHeader - The request's `Authorization` header.
   */
  revoke(
    form: string | URLSearchParams,
    authorizationHeader?: string | null,
  ): Promise<PactOAuthServerReply>;
  /** The RFC 8414 document. Serve it as JSON at `serverMetadataUrl`. */
  metadata(): {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    revocation_endpoint: string;
    scopes_supported: string[];
    response_types_supported: string[];
    response_modes_supported: string[];
    grant_types_supported: string[];
    code_challenge_methods_supported: string[];
    token_endpoint_auth_methods_supported: string[];
    revocation_endpoint_auth_methods_supported: string[];
    authorization_response_iss_parameter_supported: boolean;
    client_id_metadata_document_supported?: boolean;
  };
};
