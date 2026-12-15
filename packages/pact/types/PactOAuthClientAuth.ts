/**
 * Token-endpoint client authentication method (RFC 6749 §2.3.1 / RFC 8414 §2):
 * - `'POST'` (default for all kinds except `X`): send `client_id` and
 *   `client_secret` in the form body.
 * - `'BASIC'` (default for `X`): send them in an `Authorization: Basic` header.
 * - `'AUTO'`: on discovery-driven kinds, inspect
 *   `token_endpoint_auth_methods_supported` from OIDC discovery, using
 *   `'BASIC'` when omitted or listed, else `'POST'` when listed.
 */
export type PactOAuthClientAuth = 'AUTO' | 'POST' | 'BASIC';
