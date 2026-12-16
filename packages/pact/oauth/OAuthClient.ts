/**
 * @fileoverview OAuth2 / OIDC client — authorization-code + PKCE, built
 * on `@tundralibs/restler` (timeouts, credential-redacted errors, and
 * the `witness` tracing seam come from the base).
 *
 * Transport-neutral by design: the client performs no redirects, sets no
 * cookies, and holds no per-flow state — the consumer redirects to the
 * returned `url` and holds `state`/`verifier`/`nonce` until the
 * callback.
 *
 * Flow:
 * 1. {@link OAuthClient.authorizationUrl} → `{ url, state, verifier,
 *    nonce }`
 * 2. consumer redirects; provider calls back with `code` (+ `state`)
 * 3. {@link OAuthClient.callback} → exchange code (PKCE) → fetch
 *    profile, or verify the `id_token` when the provider publishes no
 *    userinfo endpoint ({@link IdTokenVerifier}).
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import { generateAlphanumericSecret } from '@tundralibs/crypt/generators';
import { RESTler } from '@tundralibs/restler';
import { PactError } from '../errors/mod.ts';
import { IdTokenVerifier } from './IdTokenVerifier.ts';
import { PROVIDERS } from './providers.ts';
import type {
  PactOAuthCallbackParams,
  PactOAuthDiscoveryEndpointKind,
  PactOAuthLogoutOptions,
  PactOAuthProfile,
  PactOAuthProviderConfig,
  PactOAuthProviderPreset,
  PactOAuthTokens,
} from '../types/mod.ts';

/** A bare lowercase hostname, as `URL.hostname` renders one. */
const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/;

/** Safe single path segment for tenant / authServer / realm templates. */
const PATH_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Single URL path segment that cannot traverse (`'.'` and `'..'` rejected). */
const isPathSegment = (value: string): boolean =>
  PATH_SEGMENT.test(value) && value !== '.' && value !== '..';

/** AWS region identifier (e.g. `eu-west-1`, `us-gov-west-1`). */
const AWS_REGION = /^[a-z0-9-]+$/;

/** Amazon Cognito User Pool identifier (e.g. `eu-west-1_Ab12Cd34`). */
const COGNITO_POOL_ID = /^[A-Za-z0-9_-]+$/;

/** Default GitLab server when `baseUrl` is omitted. */
const DEFAULT_GITLAB_BASE_URL = 'https://gitlab.com';

/** Default User-Agent header sent on outbound OAuth requests (required by GitHub). */
const DEFAULT_USER_AGENT = 'tundralibs-pact';

/** Microsoft personal account (MSA) tenant GUID in Entra ID v2.0 `tid` claims. */
const MICROSOFT_MSA_TENANT_ID = '9188040d-6c67-4c5b-b112-36a304b66dad';

/** Microsoft Entra ID tenant GUID (UUID) format. */
const MICROSOFT_GUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `emailTrust` policies. */
const EMAIL_TRUST: ReadonlySet<string> = new Set(['CLAIM', 'ALWAYS', 'NEVER']);

/** The `idToken` availability policies. */
const ID_TOKEN_POLICY: ReadonlySet<string> = new Set(['PREFERRED', 'REQUIRED']);

/** Supported token-endpoint client authentication methods. */
const CLIENT_AUTH: ReadonlySet<string> = new Set(['AUTO', 'POST', 'BASIC']);

/** OIDC discovery-document cache lifetime — one hour. */
const DISCOVERY_TTL_MS = 3_600_000;

/**
 * Microsoft multi-tenant endpoint aliases: tokens issued through these
 * carry the user's actual tenant GUID in `iss`, not the literal alias.
 */
const MULTI_TENANT_ALIASES: ReadonlySet<string> = new Set([
  'common',
  'organizations',
  'consumers',
]);

/** Resolved provider endpoints (preset constants, custom config, or oidc discovery). */
type Endpoints = {
  authorization: string;
  token: string;
  userinfo?: string;
  jwks?: string;
  endSession?: string;
  tokenAuthMethods?: readonly string[];
};

/** Validated, normalized per-instance metadata computed at construction. */
type ResolvedProvider = {
  anchor: string;
  discoveryIssuer?: string;
  discoveryHosts: readonly string[];
  baseUrl?: string;
  allowedDomains?: ReadonlySet<string>;
};

// ── boundary schemas — guardian at every external-JSON boundary ─────

/** The shape a consumer hands `options.oauth[<name>]` (function fields validated separately). */
const PROVIDER_CONFIG_SCHEMA = Guardian.object({
  kind: Guardian.string().notEmpty(),
  clientId: Guardian.string().notEmpty(),
  clientAuth: Guardian.string().optional(),
  redirectUri: Guardian.string().url(),
  scopes: Guardian.array(Guardian.string()).optional(),
  issuer: Guardian.string().url().optional(),
  discoveryHosts: Guardian.array(Guardian.string()).optional(),
  tenant: Guardian.string().notEmpty().optional(),
  domain: Guardian.string().notEmpty().optional(),
  authServer: Guardian.string().notEmpty().optional(),
  region: Guardian.string().notEmpty().optional(),
  userPoolId: Guardian.string().notEmpty().optional(),
  baseUrl: Guardian.string().url().optional(),
  realm: Guardian.string().notEmpty().optional(),
  endpoints: Guardian.object({
    authorization: Guardian.string().url(),
    token: Guardian.string().url(),
    userinfo: Guardian.string().url(),
  }).optional(),
  allowedDomains: Guardian.array(Guardian.string().notEmpty()).optional(),
  idToken: Guardian.string().optional(),
  autoProvision: Guardian.boolean().optional(),
  emailTrust: Guardian.string().optional(),
  linkVerifiedEmail: Guardian.boolean().optional(),
  authParams: Guardian.object().optional(),
});

/** Token-endpoint response — extra provider fields pass through via
 * `raw`; only the fields pact consumes are validated. */
const TOKEN_RESPONSE_SCHEMA = Guardian.object({
  access_token: Guardian.string().notEmpty(),
  refresh_token: Guardian.string().optional(),
  id_token: Guardian.string().optional(),
  expires_in: Guardian.number().optional(),
});

/** OIDC discovery document — only the fields pact consumes. */
const DISCOVERY_SCHEMA = Guardian.object({
  authorization_endpoint: Guardian.string().url(),
  token_endpoint: Guardian.string().url(),
  userinfo_endpoint: Guardian.string().url().optional(),
  jwks_uri: Guardian.string().url().optional(),
  end_session_endpoint: Guardian.string().url().optional(),
  token_endpoint_auth_methods_supported: Guardian.array(Guardian.string())
    .optional(),
});

/** RFC 4648 §5 base64url (unpadded) of raw bytes. */
function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(
    /=+$/,
    '',
  );
}

/** RFC 6749 §2.3.1 application/x-www-form-urlencoded encoding for Basic creds. */
function formEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/%20/g, '+')
    .replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
}

/** PKCE S256 challenge for a verifier. */
async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(verifier),
  );
  return base64url(new Uint8Array(digest));
}

/** Split an absolute URL into restler's `baseURL` + `path` (+ query). */
function splitUrl(
  url: string,
): { baseURL: string; path: string; query?: Record<string, string> } {
  const u = new URL(url);
  const query: Record<string, string> = {};
  u.searchParams.forEach((value, key) => {
    query[key] = value;
  });
  return {
    baseURL: u.origin,
    path: u.pathname,
    query: Object.keys(query).length > 0 ? query : undefined,
  };
}

/** Strip trailing `/` characters in linear time (avoids regex backtracking). */
function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end--;
  return end === value.length ? value : value.slice(0, end);
}

/** Validate a URL is `https://` and (optionally) free of query/hash. */
function requireHttpsUrl(
  url: string | undefined,
  option: string,
  reason: string,
  bareBase = false,
): string {
  if (url === undefined || !url.startsWith('https://')) {
    throw new PactError('INVALID_OPTION', { option, reason });
  }
  if (bareBase) {
    const parsed = new URL(url);
    if (parsed.search !== '' || parsed.hash !== '') {
      throw new PactError('INVALID_OPTION', {
        option,
        reason: 'must not include query parameters or a fragment',
      });
    }
  }
  return url;
}

/**
 * Validate the provider config and derive the instance's anchor URL,
 * discovery metadata, base URL, and normalized domain allow-list. Runs
 * before `super()`, so config errors throw before any base construction.
 *
 * @throws {PactError} `INVALID_OPTION` on any malformed or mismatched
 *   provider option.
 */
function resolveProvider(
  name: string,
  config: PactOAuthProviderConfig,
): ResolvedProvider {
  try {
    PROVIDER_CONFIG_SCHEMA.parse(config);
  } catch (cause) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}`,
      reason: 'provider config failed schema validation',
    }, cause as Error);
  }
  if (config.clientSecret !== undefined) {
    const validSecret = (typeof config.clientSecret === 'string' &&
      config.clientSecret.length > 0) ||
      typeof config.clientSecret === 'function';
    if (!validSecret) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.clientSecret`,
        reason: 'must be a non-empty string or a function',
      });
    }
  }
  if (
    config.clientAuth !== undefined && !CLIENT_AUTH.has(config.clientAuth)
  ) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.clientAuth`,
      reason: "must be 'AUTO', 'POST' or 'BASIC'",
    });
  }
  if (config.fetch !== undefined && typeof config.fetch !== 'function') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.fetch`,
      reason: 'must be a function',
    });
  }
  if (
    config.emailTrust !== undefined &&
    !EMAIL_TRUST.has(config.emailTrust)
  ) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.emailTrust`,
      reason: "must be 'CLAIM', 'ALWAYS' or 'NEVER'",
    });
  }
  if (
    config.idToken !== undefined &&
    !ID_TOKEN_POLICY.has(config.idToken)
  ) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.idToken`,
      reason: "must be 'PREFERRED' or 'REQUIRED'",
    });
  }
  if (config.profile !== undefined && typeof config.profile !== 'function') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.profile`,
      reason: 'must be a function',
    });
  }
  let allowedDomains: Set<string> | undefined;
  if (config.allowedDomains !== undefined) {
    if (config.allowedDomains.length === 0) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.allowedDomains`,
        reason: 'must contain at least one domain',
      });
    }
    allowedDomains = new Set<string>();
    for (const rawDomain of config.allowedDomains) {
      const lower = rawDomain.toLowerCase();
      if (!HOSTNAME.test(lower)) {
        throw new PactError('INVALID_OPTION', {
          option: `oauth.${name}.allowedDomains`,
          reason: `'${rawDomain}' is not a valid domain hostname`,
        });
      }
      allowedDomains.add(lower);
    }
  }
  const preset = Object.hasOwn(PROVIDERS, config.kind)
    ? PROVIDERS[config.kind]
    : undefined;
  if (preset === undefined) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.kind`,
      reason: `unknown provider kind '${String(config.kind)}'`,
    });
  }

  // Reject options belonging to other provider kinds so typos never
  // silently succeed.
  if (config.tenant !== undefined) {
    if (config.kind !== 'MICROSOFT') {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.tenant`,
        reason: 'only the MICROSOFT kind accepts tenant',
      });
    }
    if (!isPathSegment(config.tenant)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.tenant`,
        reason: 'must contain only A-Z, a-z, 0-9, dot, underscore, or hyphen',
      });
    }
  }
  if (config.kind === 'MICROSOFT') {
    const tenant = (config.tenant ?? 'common').toLowerCase();
    if (
      MULTI_TENANT_ALIASES.has(tenant) || tenant === MICROSOFT_MSA_TENANT_ID
    ) {
      if (config.emailTrust === 'ALWAYS') {
        throw new PactError('INVALID_OPTION', {
          option: `oauth.${name}.emailTrust`,
          reason:
            "emailTrust 'ALWAYS' cannot be used on multi-tenant or personal-account MICROSOFT tenants ('common', 'organizations', 'consumers', or MSA GUID) — pin a concrete organization tenant",
        });
      }
      if (allowedDomains !== undefined) {
        throw new PactError('INVALID_OPTION', {
          option: `oauth.${name}.allowedDomains`,
          reason:
            "allowedDomains cannot be used on multi-tenant or personal-account MICROSOFT tenants ('common', 'organizations', 'consumers', or MSA GUID) — pin a concrete organization tenant",
        });
      }
    }
  }
  if (config.issuer !== undefined && config.kind !== 'OIDC') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.issuer`,
      reason: 'only the OIDC kind accepts issuer',
    });
  }
  if (
    config.domain !== undefined &&
    config.kind !== 'OKTA' && config.kind !== 'AUTH0' &&
    config.kind !== 'COGNITO'
  ) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.domain`,
      reason: 'only OKTA, AUTH0, and COGNITO kinds accept domain',
    });
  }
  if (config.authServer !== undefined && config.kind !== 'OKTA') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.authServer`,
      reason: 'only the OKTA kind accepts authServer',
    });
  }
  if (config.region !== undefined && config.kind !== 'COGNITO') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.region`,
      reason: 'only the COGNITO kind accepts region',
    });
  }
  if (config.userPoolId !== undefined && config.kind !== 'COGNITO') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.userPoolId`,
      reason: 'only the COGNITO kind accepts userPoolId',
    });
  }
  if (
    config.baseUrl !== undefined &&
    config.kind !== 'KEYCLOAK' && config.kind !== 'GITLAB'
  ) {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.baseUrl`,
      reason: 'only KEYCLOAK and GITLAB kinds accept baseUrl',
    });
  }
  if (config.realm !== undefined && config.kind !== 'KEYCLOAK') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.realm`,
      reason: 'only the KEYCLOAK kind accepts realm',
    });
  }
  if (config.endpoints !== undefined && config.kind !== 'CUSTOM') {
    throw new PactError('INVALID_OPTION', {
      option: `oauth.${name}.endpoints`,
      reason: 'only the CUSTOM kind accepts endpoints',
    });
  }
  if (config.discoveryHosts !== undefined) {
    if (preset.discovery !== true) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.discoveryHosts`,
        reason: 'only discovery-driven kinds accept discoveryHosts',
      });
    }
    for (const host of config.discoveryHosts) {
      if (!HOSTNAME.test(host)) {
        throw new PactError('INVALID_OPTION', {
          option: `oauth.${name}.discoveryHosts`,
          reason: `'${host}' is not a lowercase hostname`,
        });
      }
    }
  }
  if (config.trustDiscoveryEndpoint !== undefined) {
    if (preset.discovery !== true) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.trustDiscoveryEndpoint`,
        reason: 'only discovery-driven kinds accept trustDiscoveryEndpoint',
      });
    }
    if (typeof config.trustDiscoveryEndpoint !== 'function') {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.trustDiscoveryEndpoint`,
        reason: 'must be a function',
      });
    }
  }

  const extraHosts = config.discoveryHosts ?? [];

  if (config.kind === 'OIDC') {
    const issuer = requireHttpsUrl(
      config.issuer,
      `oauth.${name}.issuer`,
      'the OIDC kind requires an https issuer',
    );
    return {
      anchor: new URL(issuer).origin,
      discoveryIssuer: issuer,
      discoveryHosts: extraHosts,
      allowedDomains,
    };
  }

  if (config.kind === 'OKTA') {
    if (config.domain === undefined || !HOSTNAME.test(config.domain)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.domain`,
        reason: 'the OKTA kind requires a lowercase hostname domain',
      });
    }
    if (
      config.authServer !== undefined && !isPathSegment(config.authServer)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.authServer`,
        reason: 'must contain only A-Z, a-z, 0-9, dot, underscore, or hyphen',
      });
    }
    const discoveryIssuer = config.authServer === undefined
      ? `https://${config.domain}`
      : `https://${config.domain}/oauth2/${config.authServer}`;
    return {
      anchor: `https://${config.domain}`,
      discoveryIssuer,
      discoveryHosts: extraHosts,
      allowedDomains,
    };
  }

  if (config.kind === 'AUTH0') {
    if (config.domain === undefined || !HOSTNAME.test(config.domain)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.domain`,
        reason: 'the AUTH0 kind requires a lowercase hostname domain',
      });
    }
    // Auth0 stamps its ID tokens with a trailing slash in `iss`.
    return {
      anchor: `https://${config.domain}`,
      discoveryIssuer: `https://${config.domain}/`,
      discoveryHosts: extraHosts,
      allowedDomains,
    };
  }

  if (config.kind === 'COGNITO') {
    if (config.region === undefined || !AWS_REGION.test(config.region)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.region`,
        reason: 'the COGNITO kind requires a lowercase AWS region',
      });
    }
    if (
      config.userPoolId === undefined ||
      !COGNITO_POOL_ID.test(config.userPoolId)
    ) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.userPoolId`,
        reason: 'the COGNITO kind requires a valid userPoolId',
      });
    }
    if (config.domain === undefined || !HOSTNAME.test(config.domain)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.domain`,
        reason:
          'the COGNITO kind requires the Hosted UI lowercase hostname in domain',
      });
    }
    const anchor = `https://cognito-idp.${config.region}.amazonaws.com`;
    return {
      anchor,
      discoveryIssuer: `${anchor}/${config.userPoolId}`,
      discoveryHosts: [config.domain, ...extraHosts],
      allowedDomains,
    };
  }

  if (config.kind === 'KEYCLOAK') {
    const base = trimTrailingSlashes(
      requireHttpsUrl(
        config.baseUrl,
        `oauth.${name}.baseUrl`,
        'the KEYCLOAK kind requires an https baseUrl',
        true,
      ),
    );
    if (config.realm === undefined || !isPathSegment(config.realm)) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.realm`,
        reason:
          'the KEYCLOAK kind requires a realm containing only A-Z, a-z, 0-9, dot, underscore, or hyphen',
      });
    }
    return {
      anchor: new URL(base).origin,
      discoveryIssuer: `${base}/realms/${config.realm}`,
      discoveryHosts: extraHosts,
      allowedDomains,
    };
  }

  if (config.kind === 'GITLAB') {
    const base = trimTrailingSlashes(
      config.baseUrl === undefined ? DEFAULT_GITLAB_BASE_URL : requireHttpsUrl(
        config.baseUrl,
        `oauth.${name}.baseUrl`,
        'GITLAB baseUrl must be an https URL',
        true,
      ),
    );
    return {
      anchor: new URL(base).origin,
      discoveryHosts: [],
      baseUrl: base,
      allowedDomains,
    };
  }

  if (config.kind === 'CUSTOM') {
    if (config.endpoints === undefined) {
      throw new PactError('INVALID_OPTION', {
        option: `oauth.${name}.endpoints`,
        reason:
          'the CUSTOM kind requires https authorization, token, and userinfo endpoints',
      });
    }
    requireHttpsUrl(
      config.endpoints.authorization,
      `oauth.${name}.endpoints.authorization`,
      'must be an https URL',
    );
    const tokenUrl = requireHttpsUrl(
      config.endpoints.token,
      `oauth.${name}.endpoints.token`,
      'must be an https URL',
    );
    requireHttpsUrl(
      config.endpoints.userinfo,
      `oauth.${name}.endpoints.userinfo`,
      'must be an https URL',
    );
    return {
      anchor: new URL(tokenUrl).origin,
      discoveryHosts: [],
      allowedDomains,
    };
  }

  return {
    anchor: new URL(
      preset.token.replace('{tenant}', config.tenant ?? 'common'),
    ).origin,
    discoveryHosts: [],
    allowedDomains,
  };
}

/**
 * One configured OAuth provider instance. Composed by the `Pact` engine
 * (one per `oauth` option entry) but usable standalone.
 */
export class OAuthClient extends RESTler {
  /** RESTler vendor label — surfaces in request error/trace context. */
  public readonly vendor = 'pact-oauth';

  private readonly __name: string;
  private readonly __config: PactOAuthProviderConfig;
  private readonly __preset: PactOAuthProviderPreset;
  private readonly __discoveryIssuer?: string;
  private readonly __discoveryHosts: readonly string[];
  private readonly __baseUrl?: string;
  private readonly __allowedDomains?: ReadonlySet<string>;
  /** JWKS-backed id_token verifier (owns its own key cache). */
  private readonly __idTokens: IdTokenVerifier;
  /** Discovered oidc endpoints (fetched once, then cached). */
  private __discovered?: Endpoints;
  /** When {@link OAuthClient.__discovered} was fetched (epoch ms). */
  private __discoveredAt = 0;

  /**
   * Create a client for one configured provider instance. Endpoints
   * come from the named preset, `config.endpoints` (`CUSTOM`), or OIDC
   * discovery (`OIDC`, `OKTA`, `AUTH0`, `COGNITO`, `KEYCLOAK`). Nothing
   * is fetched here — discovery is deferred to first use.
   *
   * @throws {PactError} `INVALID_OPTION` on an unknown kind or any
   *   malformed / mismatched provider option.
   */
  constructor(
    name: string,
    config: PactOAuthProviderConfig,
    onIdTokenUnverified?: (reason: string) => void,
  ) {
    const resolved = resolveProvider(name, config);
    super({
      baseURL: resolved.anchor,
      ...(config.fetch !== undefined ? { fetch: config.fetch } : {}),
    });
    this.__name = name;
    this.__config = config;
    this.__preset = PROVIDERS[config.kind];
    this.__discoveryIssuer = resolved.discoveryIssuer;
    this.__discoveryHosts = resolved.discoveryHosts;
    this.__baseUrl = resolved.baseUrl;
    this.__allowedDomains = resolved.allowedDomains;
    this.__idTokens = new IdTokenVerifier(name, () => this._fetch, {
      policy: config.idToken,
      onDegraded: onIdTokenUnverified,
    });
  }

  /** The configured instance name. */
  get name(): string {
    return this.__name;
  }

  /** Whether first logins may auto-provision via the createUser hook. */
  get autoProvision(): boolean {
    return this.__config.autoProvision === true;
  }

  /** Whether a verified address may link an existing account. */
  get linkVerifiedEmail(): boolean {
    return this.__config.linkVerifiedEmail === true;
  }

  /**
   * Build the authorization redirect URL plus the `state` (CSRF token),
   * PKCE `verifier`, and OIDC `nonce` the consumer must hold until the
   * callback. Optional `extraParams` (e.g. per-request `login_hint`,
   * `hd`, or `prompt`) are merged before pact's generated security
   * params so they can never override `state`, PKCE, `nonce`, or
   * `redirect_uri`.
   *
   * @throws {PactError} `OAUTH_EXCHANGE_FAILED` for discovery-driven
   *   kinds when discovery fails or declares an untrusted endpoint.
   */
  async authorizationUrl(
    extraParams?: Readonly<Record<string, string>>,
  ): Promise<{ url: string; state: string; verifier: string; nonce?: string }> {
    const endpoints = await this.__endpoints();
    const state = generateAlphanumericSecret(32);
    const verifier = generateAlphanumericSecret(64);
    const oidc = this.__preset.oidc === true;
    const nonce = oidc ? generateAlphanumericSecret(32) : undefined;
    const url = new URL(endpoints.authorization);
    const scope = (this.__config.scopes ?? this.__preset.scopes).join(' ');
    const params: Record<string, string> = {
      // App-supplied params FIRST — every pact-generated param below
      // wins, so config `authParams` and per-request `extraParams` can
      // never override `state`, PKCE, `nonce`, or `redirect_uri`.
      ...this.__preset.authParams,
      ...this.__config.authParams,
      ...extraParams,
      response_type: 'code',
      client_id: this.__config.clientId,
      redirect_uri: this.__config.redirectUri,
      ...(scope.length > 0 ? { scope } : {}),
      ...(nonce !== undefined ? { nonce } : {}),
      state,
      code_challenge: await s256(verifier),
      code_challenge_method: 'S256',
    };
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return { url: url.toString(), state, verifier, nonce };
  }

  /**
   * Build the OIDC RP-Initiated Logout redirect URL, or `null` when
   * this provider publishes no `end_session_endpoint`. For `COGNITO`,
   * uses `https://{domain}/logout` with `logout_uri` per AWS Cognito's
   * managed-login logout contract and requires `postLogoutRedirectUri`.
   *
   * @throws {PactError} `OAUTH_EXCHANGE_FAILED` when OIDC discovery fails;
   *   `INVALID_OPTION` when `COGNITO` logout is called without
   *   `postLogoutRedirectUri`.
   */
  async logoutUrl(
    options: PactOAuthLogoutOptions = {},
  ): Promise<string | null> {
    const endpoints = await this.__endpoints();
    const target = endpoints.endSession ??
      (this.__config.kind === 'COGNITO'
        ? `https://${this.__config.domain}/logout`
        : undefined);
    if (target === undefined) return null;
    const url = new URL(target);
    url.searchParams.set('client_id', this.__config.clientId);
    if (this.__config.kind === 'COGNITO') {
      if (options.postLogoutRedirectUri === undefined) {
        throw new PactError('INVALID_OPTION', {
          option: `oauth.${this.__name}.postLogoutRedirectUri`,
          reason:
            'COGNITO logout requires postLogoutRedirectUri (mapped to logout_uri)',
        });
      }
      url.searchParams.set('logout_uri', options.postLogoutRedirectUri);
      if (options.state !== undefined) {
        url.searchParams.set('state', options.state);
      }
      return url.toString();
    }
    if (options.idTokenHint !== undefined) {
      url.searchParams.set('id_token_hint', options.idTokenHint);
    }
    if (options.postLogoutRedirectUri !== undefined) {
      url.searchParams.set(
        'post_logout_redirect_uri',
        options.postLogoutRedirectUri,
      );
    }
    if (options.state !== undefined) {
      url.searchParams.set('state', options.state);
    }
    return url.toString();
  }

  /**
   * Finish the flow: (fail-closed) `state` check, code + PKCE verifier
   * → token exchange, and profile resolution — userinfo fetch, or
   * verified `id_token` when the provider publishes no userinfo
   * endpoint. Fails closed when the normalized profile carries no
   * subject rather than mint a fabricated `'undefined'` principal.
   *
   * @throws {PactError} `OAUTH_STATE_MISMATCH` on a state mismatch;
   *   `OAUTH_EXCHANGE_FAILED` on a failed exchange;
   *   `OAUTH_PROFILE_FAILED` on a failed profile fetch / id_token
   *   decode / subject-less profile; `OAUTH_IDTOKEN_INVALID` on a
   *   rejected id_token; `OAUTH_JWKS_UNAVAILABLE` under the
   *   `'REQUIRED'` policy when the key set is unobtainable;
   *   `OAUTH_DOMAIN_NOT_ALLOWED` when `allowedDomains` rejects the
   *   identity.
   */
  async callback(params: PactOAuthCallbackParams): Promise<PactOAuthProfile> {
    // Fail closed: once the caller opts into CSRF protection by
    // supplying `expectedState`, a missing or mismatched callback
    // `state` is rejected — dropping the param cannot bypass the check.
    if (
      params.expectedState !== undefined &&
      (params.expectedState === '' || params.state !== params.expectedState)
    ) {
      throw new PactError('OAUTH_STATE_MISMATCH', { provider: this.__name });
    }
    const tokens = await this.__exchange(params.code, params.verifier);
    // Verify the id_token whenever an OIDC provider returns one (or the
    // caller supplied expectedNonce), retaining the verified claims so
    // callers can inspect provider-specific claims (Microsoft `tid` /
    // `xms_edov`, Google `hd`) without re-decoding. Under
    // `idToken: 'REQUIRED'` an OIDC provider that omits `id_token` fails
    // the login; otherwise identity comes from userinfo.
    const requireIdToken = this.__preset.oidc === true &&
      this.__config.idToken === 'REQUIRED';
    let idTokenClaims: Record<string, unknown> | undefined;
    if (
      tokens.idToken !== undefined &&
      (this.__preset.identity === 'id_token' || this.__preset.oidc === true ||
        params.expectedNonce !== undefined)
    ) {
      idTokenClaims = await this.__idTokenIdentity(tokens, params);
    } else if (requireIdToken) {
      throw new PactError('OAUTH_IDTOKEN_INVALID', {
        provider: this.__name,
        reason: 'provider returned no id_token',
      });
    }
    let raw: Record<string, unknown>;
    if (this.__preset.identity === 'id_token') {
      raw = idTokenClaims ?? await this.__idTokenIdentity(tokens, params);
      idTokenClaims = raw;
    } else {
      const endpoints = await this.__endpoints();
      if (endpoints.userinfo === undefined) {
        idTokenClaims = idTokenClaims ??
          await this.__idTokenIdentity(tokens, params);
        raw = idTokenClaims;
      } else {
        raw = await this.__userinfoFrom(endpoints.userinfo, tokens);
      }
    }
    // OIDC Core §5.3.4: when both an id_token and a userinfo response are
    // present, their `sub` claims MUST match exactly.
    if (
      idTokenClaims !== undefined && raw !== idTokenClaims &&
      typeof idTokenClaims.sub === 'string' && raw.sub !== idTokenClaims.sub
    ) {
      throw new PactError('OAUTH_PROFILE_FAILED', {
        provider: this.__name,
        reason: 'userinfo sub does not match id_token sub',
      });
    }
    const normalizer = this.__config.profile ?? this.__preset.profile;
    let profile = normalizer(raw);
    if (
      this.__config.profile === undefined &&
      idTokenClaims !== undefined && raw !== idTokenClaims
    ) {
      // Only fill omitted standard OIDC fields from id_token claims when
      // using the built-in preset normalizer: a custom `config.profile`
      // owns every field (including deliberately returning
      // `emailVerified: false`) and can read `profile.idTokenClaims`.
      const fallback = this.__preset.profile(idTokenClaims);
      const email = profile.email ?? fallback.email;
      const emailVerified = profile.email !== undefined
        ? (profile.emailVerified === true
          ? true
          : fallback.email === profile.email
          ? fallback.emailVerified
          : profile.emailVerified)
        : fallback.emailVerified;
      profile = {
        ...profile,
        email,
        emailVerified,
        name: profile.name ?? fallback.name,
        avatar: profile.avatar ?? fallback.avatar,
      };
    }
    // Fail closed on a subject-less profile: minting a principal from a
    // fabricated '<provider>:undefined' id would silently merge
    // distinct users into one account.
    const id = profile.id;
    if (id === undefined) {
      throw new PactError('OAUTH_PROFILE_FAILED', {
        provider: this.__name,
        reason: 'profile is missing a subject identifier',
      });
    }
    const trust = this.__config.emailTrust ?? 'CLAIM';
    if (
      trust === 'CLAIM' && this.__preset.emails !== undefined &&
      profile.emailVerified !== true
    ) {
      const email = await this.__verifiedEmail(this.__preset.emails, tokens);
      if (email !== undefined) {
        profile = { ...profile, email, emailVerified: true };
      }
    }
    const emailVerified = trust === 'CLAIM'
      ? profile.emailVerified === true
      : trust === 'ALWAYS' && profile.email !== undefined;
    if (this.__allowedDomains !== undefined) {
      this.__assertAllowedDomain(
        profile.email,
        emailVerified,
        raw,
        idTokenClaims,
      );
    }
    return {
      provider: this.__name,
      ...profile,
      id,
      emailVerified,
      raw,
      ...(idTokenClaims !== undefined ? { idTokenClaims } : {}),
      tokens,
    };
  }

  /**
   * Enforce `allowedDomains` on the verified email address, plus the
   * Workspace `hd` hosted-domain claim on `GOOGLE`.
   */
  private __assertAllowedDomain(
    email: string | undefined,
    emailVerified: boolean,
    raw: Record<string, unknown>,
    idTokenClaims?: Record<string, unknown>,
  ): void {
    const allowed = this.__allowedDomains!;
    if (!emailVerified || email === undefined) {
      throw new PactError('OAUTH_DOMAIN_NOT_ALLOWED', {
        provider: this.__name,
        domain: 'unverified',
      });
    }
    const parts = email.split('@');
    const domain = parts.length === 2 ? parts[1]!.toLowerCase() : '';
    if (domain.length === 0 || !allowed.has(domain)) {
      throw new PactError('OAUTH_DOMAIN_NOT_ALLOWED', {
        provider: this.__name,
        domain: domain.length > 0 ? domain : 'invalid',
      });
    }
    if (this.__config.kind === 'GOOGLE') {
      const rawHd = typeof raw.hd === 'string' && raw.hd.length > 0
        ? raw.hd.toLowerCase()
        : undefined;
      const idHd =
        typeof idTokenClaims?.hd === 'string' && idTokenClaims.hd.length > 0
          ? idTokenClaims.hd.toLowerCase()
          : undefined;
      if (rawHd !== undefined && idHd !== undefined && rawHd !== idHd) {
        throw new PactError('OAUTH_DOMAIN_NOT_ALLOWED', {
          provider: this.__name,
          domain: rawHd,
        });
      }
      const hd = idHd ?? rawHd;
      if (hd === undefined || !allowed.has(hd)) {
        throw new PactError('OAUTH_DOMAIN_NOT_ALLOWED', {
          provider: this.__name,
          domain: hd ?? 'unmanaged',
        });
      }
    }
  }

  /**
   * The primary verified address from an address-list endpoint, or
   * undefined — also when the list cannot be read (a scope the app
   * dropped), which leaves the profile unverified, never wrongly
   * verified.
   */
  private async __verifiedEmail(
    url: string,
    tokens: PactOAuthTokens,
  ): Promise<string | undefined> {
    let list: unknown;
    try {
      list = await this.__getJson(
        url,
        'address list',
        { Authorization: `Bearer ${tokens.accessToken}` },
        'OAUTH_PROFILE_FAILED',
      );
    } catch {
      return undefined;
    }
    if (!Array.isArray(list)) return undefined;
    const entry = list.find((e) =>
      e !== null && typeof e === 'object' && e.primary === true &&
      e.verified === true && typeof e.email === 'string' && e.email !== ''
    );
    return entry?.email;
  }

  // ── internals ─────────────────────────────────────────────────────

  /**
   * Identity from the `id_token` — signature-checked against the
   * provider's JWKS and claim-validated.
   */
  private async __idTokenIdentity(
    tokens: PactOAuthTokens,
    params: PactOAuthCallbackParams,
  ): Promise<Record<string, unknown>> {
    const endpoints = await this.__endpoints();
    const claims = await this.__idTokens.verify(tokens.idToken, {
      jwksUri: endpoints.jwks,
      // For OIDC the anchor is the CONFIGURED (https-validated) issuer —
      // checking a token against an issuer the discovery document itself
      // supplied would be circular.
      issuer: this.__expectedIssuer(),
      audience: this.__config.clientId,
      nonce: params.expectedNonce,
    });
    if (this.__config.kind === 'MICROSOFT') {
      this.__assertMicrosoftIssuer(claims);
    }
    return claims;
  }

  /**
   * Enforce Microsoft Entra ID v2.0 `iss` / `tid` binding: `iss` must
   * equal `https://login.microsoftonline.com/{tid}/v2.0`, and `organizations`
   * / `consumers` aliases must match work vs personal MSA `tid` rules.
   */
  private __assertMicrosoftIssuer(claims: Record<string, unknown>): void {
    const tid = claims.tid;
    if (typeof tid !== 'string' || !isPathSegment(tid)) {
      throw new PactError('OAUTH_IDTOKEN_INVALID', {
        provider: this.__name,
        reason: 'Microsoft id_token is missing a valid tid claim',
      });
    }
    const expectedIss = `https://login.microsoftonline.com/${tid}/v2.0`;
    if (claims.iss !== expectedIss) {
      throw new PactError('OAUTH_IDTOKEN_INVALID', {
        provider: this.__name,
        reason: 'Microsoft id_token iss does not match tid',
      });
    }
    const tenant = (this.__config.tenant ?? 'common').toLowerCase();
    const isMsa = tid.toLowerCase() === MICROSOFT_MSA_TENANT_ID;
    if (tenant === 'organizations' && isMsa) {
      throw new PactError('OAUTH_IDTOKEN_INVALID', {
        provider: this.__name,
        reason:
          'personal Microsoft accounts are not allowed on organizations tenant',
      });
    }
    if (tenant === 'consumers' && !isMsa) {
      throw new PactError('OAUTH_IDTOKEN_INVALID', {
        provider: this.__name,
        reason:
          'only personal Microsoft accounts are allowed on consumers tenant',
      });
    }
  }

  /** Expected `iss` claim(s) for this instance's id_token verification. */
  private __expectedIssuer(): string | readonly string[] | undefined {
    if (this.__preset.discovery === true) return this.__discoveryIssuer;
    const presetIssuer = this.__preset.issuer;
    if (typeof presetIssuer !== 'string') return presetIssuer;
    if (presetIssuer.includes('{baseUrl}')) {
      return presetIssuer.replace('{baseUrl}', this.__baseUrl!);
    }
    if (!presetIssuer.includes('{tenant}')) return presetIssuer;
    const tenant = this.__config.tenant ?? 'common';
    // Real Microsoft Entra ID v2.0 tokens always carry the tenant GUID in
    // `iss` and `tid` — never multi-tenant aliases ('common',
    // 'organizations', 'consumers') or domain-style tenants
    // ('contoso.onmicrosoft.com'). Pin `iss` only for a GUID;
    // `__assertMicrosoftIssuer` always enforces `iss` ↔ `tid` binding.
    return MICROSOFT_GUID.test(tenant)
      ? presetIssuer.replace('{tenant}', tenant.toLowerCase())
      : undefined;
  }

  /** Preset endpoints, custom endpoints, or cached OIDC discovery. */
  private async __endpoints(): Promise<Endpoints> {
    if (this.__preset.discovery === true) {
      // Re-discover past the TTL so a rotated `jwks_uri`/endpoint is not
      // pinned until restart.
      if (
        this.__discovered === undefined ||
        Date.now() - this.__discoveredAt > DISCOVERY_TTL_MS
      ) {
        const issuer = trimTrailingSlashes(this.__discoveryIssuer!);
        let doc: Record<string, unknown>;
        try {
          doc = await this.__getJson(
            `${issuer}/.well-known/openid-configuration`,
            'OIDC discovery',
          );
        } catch (err) {
          // A refetch that fails must not discard a still-valid cached
          // document — serve the stale copy and, since __discoveredAt is
          // left unadvanced, retry on the next call. Only a cold cache
          // is fatal. Mirrors the JWKS degrade-on-refetch policy.
          if (this.__discovered !== undefined) return this.__discovered;
          throw err;
        }
        let discovered: {
          authorization_endpoint: string;
          token_endpoint: string;
          userinfo_endpoint?: string;
          jwks_uri?: string;
          end_session_endpoint?: string;
          token_endpoint_auth_methods_supported?: string[];
        };
        try {
          discovered = DISCOVERY_SCHEMA.parse(doc) as typeof discovered;
        } catch (cause) {
          throw new PactError('OAUTH_EXCHANGE_FAILED', {
            provider: this.__name,
            reason: 'discovery document failed schema validation',
          }, cause as Error);
        }
        this.__discovered = {
          authorization: this.__requireTrusted(
            discovered.authorization_endpoint,
            'authorization',
          ),
          token: this.__requireTrusted(discovered.token_endpoint, 'token'),
          userinfo: discovered.userinfo_endpoint === undefined
            ? undefined
            : this.__requireTrusted(discovered.userinfo_endpoint, 'userinfo'),
          // https-enforced here too (symmetric with the other three) —
          // the verifier's own check only DEGRADES under 'PREFERRED'.
          jwks: discovered.jwks_uri === undefined
            ? undefined
            : this.__requireTrusted(discovered.jwks_uri, 'jwks'),
          endSession: discovered.end_session_endpoint === undefined
            ? undefined
            : this.__requireTrusted(
              discovered.end_session_endpoint,
              'end_session',
            ),
          tokenAuthMethods: discovered.token_endpoint_auth_methods_supported,
        };
        this.__discoveredAt = Date.now();
      }
      return this.__discovered;
    }
    if (this.__config.kind === 'CUSTOM') {
      const e = this.__config.endpoints!;
      return {
        authorization: e.authorization,
        token: e.token,
        userinfo: e.userinfo,
      };
    }
    const tenant = this.__config.tenant ?? 'common';
    const baseUrl = this.__baseUrl ?? DEFAULT_GITLAB_BASE_URL;
    const expand = (s?: string): string | undefined =>
      s?.replace('{tenant}', tenant).replace('{baseUrl}', baseUrl);
    let userinfo = expand(this.__preset.userinfo);
    // X returns 403 if `confirmed_email` is requested without `users.email`.
    if (
      this.__config.kind === 'X' && userinfo !== undefined &&
      !(this.__config.scopes ?? this.__preset.scopes).includes('users.email')
    ) {
      userinfo = 'https://api.x.com/2/users/me?user.fields=profile_image_url';
    }
    return {
      authorization: expand(this.__preset.authorization)!,
      token: expand(this.__preset.token)!,
      userinfo,
      jwks: expand(this.__preset.jwks),
      endSession: expand(this.__preset.endSession),
    };
  }

  /**
   * Reject a discovered endpoint that isn't `https`, or whose host is
   * neither the issuer's host, a subdomain of it, nor listed in
   * `discoveryHosts`. The endpoints a discovery document DECLARES are
   * attacker-influenceable data: the user is sent to the authorization
   * endpoint, the token endpoint carries the code + client_secret,
   * userinfo the bearer token, and the JWKS decides which id_tokens
   * verify.
   *
   * @throws {PactError} `OAUTH_EXCHANGE_FAILED` when `endpoint` is not
   *   an `https://` URL or sits on an untrusted host.
   */
  private __requireTrusted(
    endpoint: string,
    kind: PactOAuthDiscoveryEndpointKind,
  ): string {
    if (!endpoint.startsWith('https://')) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: `discovery returned a non-https ${kind} endpoint`,
      });
    }
    const url = new URL(endpoint);
    const host = url.hostname;
    const issuer = new URL(this.__discoveryIssuer!).hostname;
    if (
      host !== issuer && !host.endsWith(`.${issuer}`) &&
      !this.__discoveryHosts.includes(host)
    ) {
      const trust = this.__config.trustDiscoveryEndpoint;
      if (trust !== undefined) {
        let trusted = false;
        try {
          trusted = trust(url, kind) === true;
        } catch (cause) {
          throw new PactError('OAUTH_EXCHANGE_FAILED', {
            provider: this.__name,
            reason: `trustDiscoveryEndpoint threw for ${kind} endpoint`,
          }, cause as Error);
        }
        if (trusted) return endpoint;
      }
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason:
          `discovery returned a ${kind} endpoint on '${host}', outside the issuer's host (list it in discoveryHosts if the provider serves it there)`,
      });
    }
    return endpoint;
  }

  /** Resolve static or dynamic `clientSecret` for a single exchange. */
  private async __resolveClientSecret(): Promise<string | undefined> {
    const raw = this.__config.clientSecret;
    if (typeof raw !== 'function') return raw;
    let resolved: unknown;
    try {
      resolved = await raw();
    } catch (cause) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: 'clientSecret callback failed',
      }, cause as Error);
    }
    if (typeof resolved !== 'string' || resolved.length === 0) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: 'clientSecret callback must return a non-empty string',
      });
    }
    return resolved;
  }

  /** POST the token endpoint (form-encoded; JSON accepted for GitHub). */
  private async __exchange(
    code: string,
    verifier: string,
  ): Promise<PactOAuthTokens> {
    const endpoints = await this.__endpoints();
    const target = splitUrl(endpoints.token);
    const secret = await this.__resolveClientSecret();
    const configured = this.__config.clientAuth ?? this.__preset.clientAuth ??
      'POST';
    let authMethod: 'POST' | 'BASIC';
    if (configured === 'AUTO') {
      if (this.__preset.discovery === true) {
        const supported = endpoints.tokenAuthMethods;
        // RFC 8414 §2: default is client_secret_basic when omitted.
        authMethod = supported === undefined ||
            supported.includes('client_secret_basic')
          ? 'BASIC'
          : supported.includes('client_secret_post')
          ? 'POST'
          : 'BASIC';
      } else {
        authMethod = this.__preset.clientAuth === 'BASIC' ? 'BASIC' : 'POST';
      }
    } else {
      authMethod = configured;
    }
    const useBasic = authMethod === 'BASIC' && secret !== undefined;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': DEFAULT_USER_AGENT,
    };
    if (useBasic) {
      headers.Authorization = `Basic ${
        btoa(`${formEncode(this.__config.clientId)}:${formEncode(secret)}`)
      }`;
    }
    const payload: Record<string, unknown> = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.__config.redirectUri,
      code_verifier: verifier,
      ...(!useBasic
        ? {
          client_id: this.__config.clientId,
          ...(secret !== undefined ? { client_secret: secret } : {}),
        }
        : {}),
    };
    let status: number | null;
    let raw: Record<string, unknown>;
    try {
      const res = await this._makeRequest<Record<string, unknown>>({
        baseURL: target.baseURL,
        path: target.path,
        query: target.query,
        method: 'POST',
        contentType: 'FORM',
        payload,
        headers,
      });
      status = res.status;
      raw = typeof res.body === 'object' && res.body !== null
        ? res.body as Record<string, unknown>
        : {};
    } catch (cause) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: 'transport failure',
      }, cause as Error);
    }
    if (status === null || status < 200 || status >= 300) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: `token endpoint returned ${status}`,
        error: raw.error,
      });
    }
    if (this.__preset.okFlag === true && raw.ok === false) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: typeof raw.error === 'string' && raw.error.length > 0
          ? `token endpoint returned error '${raw.error}'`
          : 'token endpoint returned ok: false',
        error: raw.error,
      });
    }
    let tokens: {
      access_token: string;
      refresh_token?: string;
      id_token?: string;
      expires_in?: number;
    };
    try {
      tokens = TOKEN_RESPONSE_SCHEMA.parse(raw) as typeof tokens;
    } catch (cause) {
      throw new PactError('OAUTH_EXCHANGE_FAILED', {
        provider: this.__name,
        reason: 'token response failed schema validation',
      }, cause as Error);
    }
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      idToken: tokens.id_token,
      expiresIn: tokens.expires_in,
      raw,
    };
  }

  /** GET the userinfo endpoint with the bearer token. */
  private async __userinfoFrom(
    url: string,
    tokens: PactOAuthTokens,
  ): Promise<Record<string, unknown>> {
    const body = await this.__getJson(
      url,
      'profile fetch',
      { Authorization: `Bearer ${tokens.accessToken}` },
      'OAUTH_PROFILE_FAILED',
    );
    if (this.__preset.okFlag === true && body.ok === false) {
      throw new PactError('OAUTH_PROFILE_FAILED', {
        provider: this.__name,
        reason: typeof body.error === 'string' && body.error.length > 0
          ? `profile fetch returned error '${body.error}'`
          : 'profile fetch returned ok: false',
        error: body.error,
      });
    }
    return body;
  }

  /**
   * GET an absolute URL expecting a JSON object body.
   *
   * @throws {PactError} with `code` on transport failure or a non-2xx /
   *   non-object response.
   */
  private async __getJson(
    url: string,
    what: string,
    headers?: Record<string, string>,
    code: 'OAUTH_EXCHANGE_FAILED' | 'OAUTH_PROFILE_FAILED' =
      'OAUTH_EXCHANGE_FAILED',
  ): Promise<Record<string, unknown>> {
    const target = splitUrl(url);
    let status: number | null;
    let body: unknown;
    try {
      const res = await this._makeRequest<Record<string, unknown>>({
        baseURL: target.baseURL,
        path: target.path,
        query: target.query,
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': DEFAULT_USER_AGENT,
          ...headers,
        },
      });
      status = res.status;
      body = res.body;
    } catch (cause) {
      throw new PactError(code, {
        provider: this.__name,
        reason: `${what} transport failure`,
      }, cause as Error);
    }
    if (
      status === null || status < 200 || status >= 300 ||
      typeof body !== 'object' || body === null
    ) {
      throw new PactError(code, {
        provider: this.__name,
        reason: `${what} returned ${status}`,
      });
    }
    return body as Record<string, unknown>;
  }
}
