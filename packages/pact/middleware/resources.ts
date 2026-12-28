/**
 * @fileoverview The `oauth` option's resources: checked once at boot, then
 * matched against each request's path and authority.
 *
 * @module
 */
import type {
  PactMiddlewareConfig,
  PactMiddlewareOptions,
  PactMiddlewareRequest,
  PactProtectedResource,
} from './types/mod.ts';
import { PactError } from '../errors/mod.ts';
// The file, not the barrel: the middleware needs nothing else from there.
import {
  checkScopes,
  parseAddress,
  resourceMetadataUrl,
} from '../oauth/server/resourceMetadata.ts';

type Resource = PactMiddlewareConfig['oauth'][number];

/**
 * A `.` or `..` path segment, however it is spelled. Whatever serves the
 * request may resolve it and leave the resource the path seems to be under.
 */
const DOT_SEGMENT = /(?:[/\\]|%2f|%5c)(?:\.|%2e){1,2}(?=[/\\]|%2f|%5c|$)/i;

/**
 * Check the `oauth` option and order its resources longest path first.
 *
 * @throws {PactError} INVALID_OPTION for an empty list, an address or scope
 *   `resourceMetadata` would refuse, or two resources with the same host
 *   and path.
 */
export function resolveResources(
  oauth: PactMiddlewareOptions['oauth'],
): readonly Resource[] {
  if (oauth === undefined) return [];
  if (!Array.isArray(oauth.resources) || oauth.resources.length === 0) {
    throw new PactError('INVALID_OPTION', {
      option: 'oauth.resources',
      reason: 'must list at least one resource',
    });
  }
  const seen = new Set<string>();
  const resources = oauth.resources.map((entry, i): Resource => {
    const option = `oauth.resources[${i}]`;
    const { url, scopes = [], metadataUrl }: PactProtectedResource =
      typeof entry === 'string' ? { url: entry } : entry;
    const { host, hostname, pathname, port, protocol } = parseAddress(
      `${option}.url`,
      url,
    );
    checkScopes(`${option}.scopes`, scopes);
    if (metadataUrl !== undefined) {
      parseAddress(`${option}.metadataUrl`, metadataUrl);
    }
    if (seen.has(host + pathname)) {
      throw new PactError('INVALID_OPTION', {
        option: `${option}.url`,
        reason: `another resource already has the address ${host}${pathname}`,
      });
    }
    seen.add(host + pathname);
    return {
      url,
      path: pathname,
      authorities: port === ''
        ? [host, `${hostname}:${protocol === 'https:' ? 443 : 80}`]
        : [host],
      scopes: [...scopes],
      metadataUrl: metadataUrl ?? resourceMetadataUrl(url),
    };
  });
  return resources.sort((a, b) => b.path.length - a.path.length);
}

/**
 * The resource a request belongs to: `undefined` when none has its path,
 * `null` when one does but the request cannot be placed — several share the
 * path and its authority names none, or the path has a dot segment.
 */
export function resourceAt(
  req: Pick<PactMiddlewareRequest, 'authority' | 'path'>,
  resources: readonly Resource[],
): Resource | null | undefined {
  const nearest = resources.find(({ path }) =>
    req.path === path ||
    req.path.startsWith(path.endsWith('/') ? path : `${path}/`)
  );
  if (nearest === undefined) return undefined;
  if (DOT_SEGMENT.test(req.path)) return null;
  const sharing = resources.filter(({ path }) => path === nearest.path);
  if (sharing.length === 1) return nearest;
  const authority = (req.authority ?? '').toLowerCase();
  return sharing.find((r) => r.authorities.includes(authority)) ?? null;
}
