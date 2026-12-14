/**
 * Token-endpoint client authentication method (RFC 6749 §2.3.1 / RFC 8414 §2):
 * - `'AUTO'` (default for discovery-driven kinds): inspect
 *   `token_endpoint_auth_methods_supported` from OIDC discovery, using
 *   `'BASIC'` when omitted or listed, else `'POST'` when listed.
 * - `'POST'`: send `client_id` and `client_secret` in the form body.
 * - `'BASIC'`: send them in an `Authorization: Basic` header.
 */
export type PactOAuthClientAuth = 'AUTO' | 'POST' | 'BASIC';
