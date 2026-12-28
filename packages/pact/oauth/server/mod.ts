/**
 * OAuth for a server of yours (`@tundralibs/pact/oauth/server`): the RFC 9728
 * protected resource metadata of an API that accepts access tokens, and the
 * OAuth 2.1 sign-in server that issues them.
 *
 * @module
 */
export { clientDocuments } from './clientDocuments.ts';
export { oauthServer } from './oauthServer.ts';
export { resourceMetadata, resourceMetadataUrl } from './resourceMetadata.ts';
export { serverMetadataUrl } from './serverMetadata.ts';
export type {
  PactOAuthClientDocumentsOptions,
  PactOAuthServer,
  PactOAuthServerClient,
  PactOAuthServerHooks,
  PactOAuthServerOptions,
  PactOAuthServerReply,
  PactOAuthServerRequest,
  PactStoredAccessToken,
  PactStoredOAuthCode,
  PactStoredOAuthConnection,
} from '../../types/mod.ts';
