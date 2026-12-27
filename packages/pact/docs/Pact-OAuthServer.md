# Accepting access tokens

Let an OAuth client, such as an MCP client, call your API for a person.
pact finds the access token by its hash, checks that it was issued for the
address being called, that it has not expired, and that the person is still
active. The token may do what the `grants` your hook returns allow, and never
more than the person may do now.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)

## Table of Contents

- [The hook](#the-hook)
- [The middleware option](#the-middleware-option)
- [The metadata document](#the-metadata-document)
- [What a 401 and a 403 say](#what-a-401-and-a-403-say)
- [How long a token works](#how-long-a-token-works)

## The hook

`getAccessToken(id)` returns the stored record for the token's sha-256, with
its `grants` computed there from the scopes the person approved. The
[Storage](Pact-Storage.md) table keeps everything else.

```ts
import { Pact, serializeGrants } from '@tundralibs/pact';
import type {
  PactStoredAccessToken,
  PactStoredUser,
} from '@tundralibs/pact/types';

declare const db: {
  userById(id: string): Promise<PactStoredUser | null>;
  accessToken(
    id: string,
  ): Promise<Omit<PactStoredAccessToken, 'grants'> | null>;
};

/** What each scope allows. */
const SCOPES: Record<string, Record<string, bigint>> = {
  'posts:read': { Post: 1n },
  'posts:write': { Post: 1n | 2n },
};

export const pact = Pact.create({
  bits: { READ: 1n, EDIT: 2n },
  modulePermissions: { Post: ['READ', 'EDIT'] },
  hooks: {
    getUser: (query) => query.by === 'ID' ? db.userById(query.id) : null,
    getAccessToken: async (id) => {
      const token = await db.accessToken(id);
      if (!token) return null;
      const grants: Record<string, bigint> = {};
      for (const scope of token.scopes) {
        for (const [module, mask] of Object.entries(SCOPES[scope] ?? {})) {
          grants[module] = (grants[module] ?? 0n) | mask;
        }
      }
      return { ...token, grants: serializeGrants(grants) };
    },
  },
});
```

The hook does not look at the person's permissions. pact reads them through
`getUser` or `getPrincipal` and limits the token to them on every use, so a
person who loses a permission loses it through every token too. See
[Owner limit](Pact-Security.md#owner-limit).

> **If you do not keep people's permissions in pact, set
> `options.ownerLimit.tokens` to `false`**, or every token is allowed nothing.
> If you switch the limit off, a token can do more than the person who
> approved it: pact does not read `scopes`, so limit `grants` in this hook.

The rest of the contract:

- Return `null` for an unknown or revoked token.
- Leave `grants` out, or empty, and the token is allowed nothing. Grants
  that cannot be read throw `INVALID_GRANTS`.
- Return the record's own `id` and its `userId`. A record with another id, or
  with no person, is refused.
- The hook runs on every request, and its answer is never cached.

A token authenticates as itself, not as the person: `auth.via` is `'OAUTH'`,
`auth.token` is the record, and `auth.principal` has `kind: 'TOKEN'`, the
record's `id`, and the person's id as `userId`.

## The middleware option

```ts ignore
import { expressPact } from '@tundralibs/pact/middleware/express';

const RESOURCE = 'https://api.example.com/mcp';

const { authenticate, authorize } = expressPact(pact, {
  oauth: {
    resources: [{ url: RESOURCE, scopes: ['posts:read'] }],
    // Asking again only helps when the person has the permission.
    scopesFor: async (auth, module, permission) =>
      module === 'Post' && permission === 'EDIT' &&
        await pact.hasPermission(auth.token!.userId, module, permission)
        ? ['posts:write']
        : undefined,
  },
});
```

On a request to `/mcp` or anything below it, a bearer token is an access
token for `https://api.example.com/mcp`. It does not matter whether
`'BEARER'` is in `schemes`, and a session token is refused there. API keys
and signed requests work as before. On every other path nothing changes, so
an access token is refused as an unknown session.

- **`url` is the address exactly as clients use it.** A token's `resource`
  must equal it, character for character. It is `https`, or `http` on
  `localhost`, `127.0.0.1` and `[::1]`.
- **The longest path wins.** With `/mcp` and `/mcp/admin` both listed, a
  token for `/mcp` is refused at `/mcp/admin`. A resource with no path, such
  as `https://mcp.example.com`, has every path this middleware serves, on
  every host, so sessions stop working there. Give it a path when one app
  serves both.
- **Two resources on one path** are told apart by the request's host. When
  it matches neither, a bearer token is refused. A path that only one
  resource has ignores the host, since proxies rewrite it.
- **Paths are compared as received**, including case. A bearer token is
  refused when a path under a resource has a `.` or `..` segment.

The other adapters take the same option. For a framework of your own, see
[`resourceOf` and `challengeFor`](../middleware/Pact-Middleware.md#writing-your-own-adapter).

## The metadata document

A client that gets a 401 reads a public JSON document (RFC 9728) to find out
where to sign in. Serve it before `authenticate`, at the address
`resourceMetadataUrl` gives:

```ts ignore
import {
  resourceMetadata,
  resourceMetadataUrl,
} from '@tundralibs/pact/oauth/server';

const metadata = resourceMetadata({
  resource: RESOURCE,
  authorizationServers: ['https://login.example.com'],
  scopes: ['posts:read', 'posts:write'],
  name: 'Example posts',
});

// /.well-known/oauth-protected-resource/mcp
app.get(new URL(resourceMetadataUrl(RESOURCE)).pathname, (_req, res) => {
  res.json(metadata);
});
app.use(authenticate);
```

If you serve it somewhere else, set `metadataUrl` on the resource.
`offline_access` is refused in `scopes`, here and on the resource: MCP keeps
it out of both the document and the 401.

## What a 401 and a 403 say

| Response                            | `WWW-Authenticate`                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 401, no credential                  | `Bearer resource_metadata="…", scope="posts:read"`, then the other accepted schemes                                            |
| 401, access token refused           | the same, with `error="invalid_token"` after the scope                                                                         |
| 403, the token lacks the permission | `Bearer error="insufficient_scope", scope="posts:write", resource_metadata="…"` when `scopesFor` names a scope, else no header |

`scope` is left out of a 401 when the resource lists none. A scope from
`scopesFor` with a character OAuth does not allow is left out of the header.
`challenge: false` turns all of these off.

## How long a token works

Every request looks the token up again, so a token you delete fails on the
next one. A principal you hold on to, on a WebSocket for example, is checked
again after 60 seconds, so it can outlive the token by up to that long. Call
`pact.invalidatePrincipal(tokenId)` when you revoke a token and it stops at
its next check.

---

[← Back to Pact](../README.md)
