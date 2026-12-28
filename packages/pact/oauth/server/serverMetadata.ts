/**
 * @fileoverview The address of an RFC 8414 authorization server metadata
 * document, and the checks on the issuer it belongs to.
 *
 * @module
 */
import { PactError } from '../../errors/mod.ts';
import { parseAddress } from './resourceMetadata.ts';

/** Where RFC 8414 puts the document, before the issuer's own path. */
const WELL_KNOWN_PATH = '/.well-known/oauth-authorization-server';

/**
 * Parse an issuer.
 *
 * @throws {PactError} INVALID_OPTION for an address `parseAddress` refuses,
 *   or one with a query (RFC 8414, section 2).
 */
export function parseIssuer(issuer: string): URL {
  const url = parseAddress('issuer', issuer);
  if (issuer.includes('?')) {
    throw new PactError('INVALID_OPTION', {
      option: 'issuer',
      reason: 'must not have a query',
    });
  }
  return url;
}

/**
 * The address clients look for a sign-in server's metadata document at (RFC
 * 8414 section 3.1): the well-known part goes between the host and the path.
 *
 * @example
 * ```ts
 * import { serverMetadataUrl } from '@tundralibs/pact/oauth/server';
 *
 * serverMetadataUrl('https://id.example.com/one');
 * // https://id.example.com/.well-known/oauth-authorization-server/one
 * ```
 *
 * @throws {PactError} INVALID_OPTION unless `issuer` is an absolute `https`
 *   URL (`http` on localhost, 127.0.0.1 or [::1]) with no query, no fragment
 *   and no credentials.
 */
export function serverMetadataUrl(issuer: string): string {
  const { origin, pathname } = parseIssuer(issuer);
  return `${origin}${WELL_KNOWN_PATH}${pathname.replace(/\/$/, '')}`;
}
