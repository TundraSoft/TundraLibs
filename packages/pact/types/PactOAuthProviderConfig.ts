import type { PactOAuthClientAuth } from './PactOAuthClientAuth.ts';
import type { PactOAuthDiscoveryEndpointKind } from './PactOAuthDiscoveryEndpointKind.ts';
import type { PactOAuthEndpoints } from './PactOAuthEndpoints.ts';
import type { PactOAuthFetch } from './PactOAuthFetch.ts';
import type { PactOAuthProfileNormalizer } from './PactOAuthProfileNormalizer.ts';
import type { PactOAuthProviderKind } from './PactOAuthProviderKind.ts';

/**
 * One configured OAuth provider instance. The `oauth` option is a record
 * of instance name → config; the name IS the login-method name, and
 * multiple instances of one kind may coexist.
 */
export type PactOAuthProviderConfig = {
  kind: PactOAuthProviderKind;
  clientId: string;
  /**
   * Absent = public client; the exchange then relies on PKCE alone. Pass
   * a callback when the secret rotates per exchange (for example Apple's
   * short-lived ES256 client-secret JWT).
   */
  clientSecret?: string | (() => string | Promise<string>);
  /**
   * Token-endpoint client authentication method (RFC 6749 §2.3.1 / RFC
   * 8414 §2). Overrides the preset default (`'BASIC'` for `X`, `'POST'`
   * for all others). Pass `'AUTO'` on discovery-driven kinds to negotiate
   * `token_endpoint_auth_methods_supported`. Ignored for public clients
   * without `clientSecret`.
   */
  clientAuth?: PactOAuthClientAuth;
  /**
   * Custom `fetch` transport routed through `RESTler` for every outbound
   * request this provider makes: OIDC discovery, token exchange,
   * userinfo, GitHub `/user/emails`, and JWKS fetches. Use this to wire
   * an SSRF-hardened `safeFetch` wrapper for customer-supplied issuers or
   * an offline test stub.
   */
  fetch?: PactOAuthFetch;
  /** Must EXACTLY match the URI registered with the provider. */
  redirectUri: string;
  /** Overrides the preset's default scopes. */
  scopes?: readonly string[];
  /**
   * `OIDC` kind only: the https issuer used for endpoint discovery and
   * as the id_token trust anchor.
   */
  issuer?: string;
  /**
   * Discovery-driven kinds (`OIDC`, `OKTA`, `AUTH0`, `COGNITO`,
   * `KEYCLOAK`): hosts besides the issuer's own (and its subdomains)
   * that the discovery document may point an endpoint at, as lowercase
   * hostnames — e.g. `['oauth2.googleapis.com', 'www.googleapis.com']`.
   * A discovered authorization, token, userinfo, JWKS, or end_session
   * endpoint anywhere else fails the flow with `OAUTH_EXCHANGE_FAILED`.
   */
  discoveryHosts?: readonly string[];
  /**
   * Discovery-driven kinds (`OIDC`, `OKTA`, `AUTH0`, `COGNITO`,
   * `KEYCLOAK`): optional policy hook consulted when a discovered
   * `https://` endpoint sits outside the issuer's host and
   * `discoveryHosts`. Return `true` to accept it; `https://` is always
   * enforced before this hook runs.
   */
  trustDiscoveryEndpoint?: (
    endpoint: URL,
    kind: PactOAuthDiscoveryEndpointKind,
  ) => boolean;
  /**
   * Tenant for tenant-scoped presets (`MICROSOFT`). Pin a concrete
   * organization tenant GUID or domain to use `emailTrust: 'ALWAYS'` or
   * `allowedDomains`; multi-tenant aliases (`common`, `organizations`,
   * `consumers`) and the personal MSA GUID
   * (`9188040d-6c67-4c5b-b112-36a304b66dad`) reject both with
   * `INVALID_OPTION`.
   * @default 'common'
   */
  tenant?: string;
  /**
   * Hostname for `OKTA` (`acme.okta.com`), `AUTH0` (`acme.us.auth0.com`),
   * or `COGNITO` Hosted UI (`acme.auth.eu-west-1.amazoncognito.com`).
   */
  domain?: string;
  /**
   * `OKTA` only: custom authorization server id (e.g. `'default'` or
   * `'aus...'`), resolving the issuer to `https://{domain}/oauth2/{authServer}`.
   * Omit to use Okta's Org Authorization Server (`https://{domain}`).
   */
  authServer?: string;
  /** `COGNITO` only: AWS region (e.g. `'eu-west-1'`). */
  region?: string;
  /** `COGNITO` only: User Pool id (e.g. `'eu-west-1_Ab12Cd34'`). */
  userPoolId?: string;
  /**
   * `KEYCLOAK` (required) or `GITLAB` (optional, defaults to
   * `'https://gitlab.com'`): `https://` server base URL.
   */
  baseUrl?: string;
  /** `KEYCLOAK` only: realm name. */
  realm?: string;
  /** `CUSTOM` only: explicit `https://` OAuth2 endpoints. */
  endpoints?: PactOAuthEndpoints;
  /**
   * Optional custom profile normalizer overriding the preset's default.
   * Useful with `CUSTOM` providers or custom OIDC claim mappings. When
   * set, pact skips automatic `id_token` claim fallback so stricter
   * verdicts (such as `emailVerified: false`) are never overruled;
   * verified `id_token` claims remain on `profile.idTokenClaims`.
   */
  profile?: PactOAuthProfileNormalizer;
  /**
   * Restrict logins to verified email addresses under these domains
   * (lowercase hostnames). On `GOOGLE`, also requires the Workspace `hd`
   * hosted-domain claim to match, rejecting consumer or unmanaged
   * accounts. On `MICROSOFT`, rejected with `INVALID_OPTION` for
   * multi-tenant aliases (`common`, `organizations`, `consumers`) and the
   * personal MSA GUID (`9188040d-6c67-4c5b-b112-36a304b66dad`); pin a
   * concrete organization tenant instead. Rejects non-matching or
   * unverified identities with `OAUTH_DOMAIN_NOT_ALLOWED`.
   */
  allowedDomains?: readonly string[];
  /**
   * id_token availability policy: `'PREFERRED'` degrades to
   * claim-validated decoding when the provider's key set is unreachable,
   * and reads identity from userinfo when no `id_token` is returned;
   * `'REQUIRED'` fails the login in both cases. Signature and claim
   * failures are fatal under both.
   * @default 'PREFERRED'
   */
  idToken?: 'PREFERRED' | 'REQUIRED';
  /**
   * Create the user on first login via the `createUser` hook. Without it
   * an unlinked identity throws `OAUTH_UNLINKED`.
   */
  autoProvision?: boolean;
  /**
   * Which of this provider's addresses count as verified: `'CLAIM'` takes
   * the provider's own flag (Google's `email_verified`, GitHub's verified
   * primary address), `'ALWAYS'` trusts every address it returns — only
   * for an IdP whose users' domains you control, such as one tenant's own
   * SSO with tenant-scoped identifiers — and `'NEVER'` trusts none. On
   * `MICROSOFT`, `'ALWAYS'` throws `INVALID_OPTION` for multi-tenant
   * aliases (`common`, `organizations`, `consumers`) and the personal MSA
   * GUID (`9188040d-6c67-4c5b-b112-36a304b66dad`); pin a concrete
   * organization tenant or inspect `profile.idTokenClaims`. A verified
   * address becomes the provisioned identifier and may link an existing
   * account (`linkVerifiedEmail`).
   * @default 'CLAIM'
   */
  emailTrust?: 'CLAIM' | 'ALWAYS' | 'NEVER';
  /**
   * On a first login whose verified address matches an existing local
   * identifier, link the identity to that account through the `linkOAuth`
   * hook instead of failing with `USER_EXISTS`. Safe only as far as
   * `emailTrust` is: whoever controls a verified address gets its
   * account.
   */
  linkVerifiedEmail?: boolean;
  /**
   * Extra authorization-URL params. Cannot override the generated
   * `state`/PKCE/`nonce`/`redirect_uri`.
   */
  authParams?: Record<string, string>;
};
