/**
 * @fileoverview RFC 9728 protected resource metadata, and the checks on the
 * addresses and scopes that go into it and into a `WWW-Authenticate` header.
 *
 * @module
 */
import { PactError } from '../../errors/mod.ts';

/** Hosts that may be reached over plain `http`. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
]);

/** Where RFC 9728 puts the document, before the resource's own path. */
const WELL_KNOWN_PATH = '/.well-known/oauth-protected-resource';

/** Visible ASCII without `"` and `\`: the RFC 6749 scope characters. */
const QUOTABLE = /^[\x21\x23-\x5b\x5d-\x7e]+$/;

/**
 * Whether `value` is safe inside a quoted header value. For a scope this is
 * also the whole RFC 6749 rule.
 */
export function isQuotable(value: unknown): value is string {
  return typeof value === 'string' && QUOTABLE.test(value);
}

/**
 * Check the scopes a resource advertises.
 *
 * @throws {PactError} INVALID_OPTION for one with a character RFC 6749 does
 *   not allow, or for `offline_access`: a refresh token is between the
 *   client and the authorization server, so MCP keeps it out of both the
 *   metadata document and the challenge.
 */
export function checkScopes(option: string, scopes: readonly string[]): void {
  for (const scope of scopes) {
    if (isQuotable(scope) && scope !== 'offline_access') continue;
    throw new PactError('INVALID_OPTION', {
      option,
      reason: isQuotable(scope)
        ? "'offline_access' is not a scope of a resource"
        : 'a scope is visible ASCII without spaces, quotes or backslashes',
    });
  }
}

/**
 * Parse an address used in OAuth metadata.
 *
 * @throws {PactError} INVALID_OPTION unless it is an absolute `https` URL
 *   (`http` on localhost, 127.0.0.1 or [::1]) with no fragment, no
 *   credentials, and only characters that are safe in a quoted header value.
 */
export function parseAddress(option: string, address: string): URL {
  const invalid = (reason: string): PactError =>
    new PactError('INVALID_OPTION', { option, reason });
  // Before `new URL`, which trims, drops line breaks, and repairs `https:x`.
  if (!isQuotable(address) || !/^https?:\/\/[^/?#]/i.test(address)) {
    throw invalid('must be an absolute https URL in plain ASCII');
  }
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw invalid('must be an absolute https URL');
  }
  if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    throw invalid('must use https unless the host is this machine');
  }
  if (address.includes('#')) throw invalid('must not have a fragment');
  if (url.username !== '' || url.password !== '') {
    throw invalid('must not carry credentials');
  }
  return url;
}

/** {@link parseAddress} for an address a client sent: `null` when refused. */
export function readAddress(address: string): URL | null {
  try {
    return parseAddress('address', address);
  } catch {
    return null;
  }
}

/**
 * The address clients look for a resource's metadata document at (RFC 9728
 * section 3.1): the well-known part goes between the host and the path.
 *
 * @example
 * ```ts
 * import { resourceMetadataUrl } from '@tundralibs/pact/oauth/server';
 *
 * resourceMetadataUrl('https://api.example.com/mcp');
 * // https://api.example.com/.well-known/oauth-protected-resource/mcp
 * ```
 *
 * @throws {PactError} INVALID_OPTION unless `resource` is an absolute
 *   `https` URL (`http` on localhost, 127.0.0.1 or [::1]) with no fragment
 *   and no credentials.
 */
export function resourceMetadataUrl(resource: string): string {
  const { origin, pathname, search } = parseAddress('resource', resource);
  return `${origin}${WELL_KNOWN_PATH}${
    pathname === '/' ? '' : pathname
  }${search}`;
}

/**
 * The RFC 9728 document for one protected resource. Serve it as JSON,
 * without authentication, at {@link resourceMetadataUrl}.
 *
 * @param input.resource - The address, exactly as clients use it.
 * @param input.authorizationServers - The issuer of each server whose
 *   tokens the resource accepts; at least one.
 * @param input.scopes - The scopes a client asks for when the 401 named none.
 * @param input.name - Shown to the person approving the connection.
 *
 * @throws {PactError} INVALID_OPTION for an address that
 *   {@link resourceMetadataUrl} would refuse, no authorization server, or a
 *   scope that RFC 6749 does not allow or that is `offline_access`.
 */
export function resourceMetadata(input: {
  resource: string;
  authorizationServers: readonly string[];
  scopes?: readonly string[];
  name?: string;
}): {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported: ['header'];
  resource_name?: string;
} {
  const { resource, authorizationServers, scopes = [], name } = input;
  parseAddress('resource', resource);
  if (authorizationServers.length === 0) {
    throw new PactError('INVALID_OPTION', {
      option: 'authorizationServers',
      reason: 'at least one authorization server is required',
    });
  }
  authorizationServers.forEach((issuer, i) =>
    parseAddress(`authorizationServers[${i}]`, issuer)
  );
  checkScopes('scopes', scopes);
  return {
    resource,
    authorization_servers: [...authorizationServers],
    ...(scopes.length === 0 ? {} : { scopes_supported: [...scopes] }),
    bearer_methods_supported: ['header'],
    ...(name === undefined ? {} : { resource_name: name }),
  };
}
