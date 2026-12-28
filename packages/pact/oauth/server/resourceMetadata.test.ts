/**
 * @fileoverview Tests for the RFC 9728 protected resource metadata helpers:
 * where the document lives, what it says, and what is refused.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { PactError } from '../../errors/mod.ts';
import { resourceMetadata, resourceMetadataUrl } from './mod.ts';

describe('resourceMetadataUrl', () => {
  it('puts the well-known part between the host and the path', () => {
    const known = '/.well-known/oauth-protected-resource';
    const cases = {
      'https://api.dev': `https://api.dev${known}`,
      // Only the slash right after the host is dropped.
      'https://api.dev/': `https://api.dev${known}`,
      'https://api.dev/mcp': `https://api.dev${known}/mcp`,
      'https://api.dev/mcp/': `https://api.dev${known}/mcp/`,
      'https://api.dev/a/b': `https://api.dev${known}/a/b`,
      'https://api.dev:8443/mcp': `https://api.dev:8443${known}/mcp`,
      'https://api.dev/mcp?t=1': `https://api.dev${known}/mcp?t=1`,
      'https://api.dev/?t=1': `https://api.dev${known}?t=1`,
      'http://localhost:3000/mcp': `http://localhost:3000${known}/mcp`,
      'http://[::1]:3000': `http://[::1]:3000${known}`,
    };
    for (const [resource, expected] of Object.entries(cases)) {
      asserts.assertStrictEquals(resourceMetadataUrl(resource), expected);
    }
  });

  it('refuses an address that is not an absolute https URL', () => {
    for (
      const address of [
        '/mcp',
        'api.dev/mcp',
        'https:api.dev/mcp',
        'https:///mcp',
        'ftp://api.dev/mcp',
        'http://api.dev/mcp',
        'http://localhost.evil.dev/mcp',
        'https://api.dev/mcp#',
        'https://api.dev/mcp#tools',
        'https://user@api.dev/mcp',
        'https://:pass@api.dev/mcp',
        ' https://api.dev/mcp',
        'https://api.dev/m\ncp',
        'https://api.dev/"mcp',
        'https://api.dev/mcp?\\',
        '',
        undefined as unknown as string,
      ]
    ) {
      const error = asserts.assertThrows(
        () => resourceMetadataUrl(address),
        PactError,
        "option 'resource'",
        JSON.stringify(address),
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
    }
  });
});

describe('resourceMetadata', () => {
  const resource = 'https://api.dev/mcp';
  const authorizationServers = ['https://login.dev'];

  it('describes the resource, leaving out what was not given', () => {
    asserts.assertEquals(
      resourceMetadata({
        resource,
        authorizationServers,
        scopes: ['posts:read', 'posts:write'],
        name: 'Posts',
      }),
      {
        resource,
        authorization_servers: authorizationServers,
        scopes_supported: ['posts:read', 'posts:write'],
        bearer_methods_supported: ['header'],
        resource_name: 'Posts',
      },
    );
    // RFC 9728 section 3.2: a parameter with zero values is omitted.
    asserts.assertEquals(
      resourceMetadata({ resource, authorizationServers, scopes: [] }),
      {
        resource,
        authorization_servers: authorizationServers,
        bearer_methods_supported: ['header'],
      },
    );
  });

  it('refuses a missing or invalid authorization server and an unusable scope', () => {
    const cases: [string, Partial<Parameters<typeof resourceMetadata>[0]>][] = [
      ['resource', { resource: 'http://api.dev/mcp' }],
      ['authorizationServers', { authorizationServers: [] }],
      [
        'authorizationServers[1]',
        { authorizationServers: ['https://login.dev', 'login.dev'] },
      ],
      ['scopes', { scopes: ['posts:read', 'offline_access'] }],
      ['scopes', { scopes: ['posts read'] }],
      ['scopes', { scopes: ['"'] }],
      ['scopes', { scopes: [''] }],
    ];
    for (const [option, bad] of cases) {
      const error = asserts.assertThrows(
        () => resourceMetadata({ resource, authorizationServers, ...bad }),
        PactError,
        `option '${option}'`,
      );
      asserts.assertStrictEquals(error.code, 'INVALID_OPTION');
    }
  });
});
