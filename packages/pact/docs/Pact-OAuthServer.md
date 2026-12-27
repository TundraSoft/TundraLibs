# OAuth server

Let an OAuth client, such as an MCP client, call your API for a person. There
are two halves, and either works without the other: your API
[accepts access tokens](#accepting-access-tokens), and your
[sign-in server](#issuing-access-tokens) issues them once the person agrees.

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)

## Table of Contents

- [Accepting access tokens](#accepting-access-tokens)
  - [The hook](#the-hook)
  - [The middleware option](#the-middleware-option)
  - [The metadata document](#the-metadata-document)
  - [What a 401 and a 403 say](#what-a-401-and-a-403-say)
  - [How long a token works](#how-long-a-token-works)
- [Issuing access tokens](#issuing-access-tokens)
  - [The routes](#the-routes)
  - [The consent page](#the-consent-page)
  - [Clients](#clients)
  - [Storing codes and connections](#storing-codes-and-connections)
  - [Refresh tokens](#refresh-tokens)
  - [Connected apps](#connected-apps)
  - [Several servers](#several-servers)
  - [What is not included](#what-is-not-included)

## Accepting access tokens

pact finds the access token by its hash, checks that it was issued for the
address being called, that it has not expired, and that the person is still
active. The token may do what the `grants` your hook returns allow, and never
more than the person may do now.

### The hook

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

### The middleware option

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

### The metadata document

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

### What a 401 and a 403 say

| Response                            | `WWW-Authenticate`                                                                                                             |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 401, no credential                  | `Bearer resource_metadata="…", scope="posts:read"`, then the other accepted schemes                                            |
| 401, access token refused           | the same, with `error="invalid_token"` after the scope                                                                         |
| 403, the token lacks the permission | `Bearer error="insufficient_scope", scope="posts:write", resource_metadata="…"` when `scopesFor` names a scope, else no header |

`scope` is left out of a 401 when the resource lists none. A scope from
`scopesFor` with a character OAuth does not allow is left out of the header.
`challenge: false` turns all of these off.

### How long a token works

Every request looks the token up again, so a token you delete fails on the
next one. A principal you hold on to, on a WebSocket for example, is checked
again after 60 seconds, so it can outlive the token by up to that long. Call
`pact.invalidatePrincipal(tokenId)` when you revoke a token and it stops at
its next check.

## Issuing access tokens

`oauthServer` runs the OAuth 2.1 protocol: it checks what a client asks for,
issues one-time codes and tokens, renews them and revokes them. Your app keeps
the routes, the pages, the storage, and the meaning of each scope.

```ts
import type { Pact } from '@tundralibs/pact';
import {
  clientDocuments,
  oauthServer,
  type PactOAuthServerClient,
  type PactOAuthServerHooks,
} from '@tundralibs/pact/oauth/server';
import { lookup } from 'node:dns/promises';

declare const pact: Pact<{ READ: 1n; EDIT: 2n }, 'Post'>;
declare const storage: Omit<PactOAuthServerHooks, 'getClient'>;
declare function registeredClient(
  id: string,
): Promise<PactOAuthServerClient | null>;

const documents = clientDocuments({
  lookup: async (host) =>
    (await lookup(host, { all: true })).map(({ address }) => address),
});

export const ai = oauthServer(pact, {
  issuer: 'https://console.example.com',
  resources: ['https://api.example.com/mcp'],
  scopes: ['posts:read', 'posts:write'],
  clientDocuments: true,
  hooks: {
    ...storage,
    getClient: (id) =>
      id.startsWith('https://') ? documents(id) : registeredClient(id),
  },
});
```

To accept these tokens with the same pact:

- Spell each of `resources` like the `url` the middleware is given.
- Put the `issuer`, spelled the same, in `authorizationServers` of the
  [metadata document](#the-metadata-document).
- Use one `getAccessToken` function for both. `scopes` on the stored token are
  the ones the person approved, without `offline_access`.

| Option            | Default                      | Meaning                                                                      |
| ----------------- | ---------------------------- | ---------------------------------------------------------------------------- |
| `issuer`          | required                     | This server's address: `https`, no query                                     |
| `resources`       | required                     | The addresses tokens are issued for                                          |
| `hooks`           | required                     | [Storage](#storing-codes-and-connections) and [clients](#clients)            |
| `scopes`          | —                            | Listed in the metadata; a client may still ask for others                    |
| `endpoints`       | `<issuer>/oauth/authorize` … | `authorize`, `token` and `revoke`, when your routes are elsewhere            |
| `accessTtl`       | 60 minutes                   | How long an access token works                                               |
| `refreshTtl`      | 30 days                      | How long a connection lasts after its last refresh                           |
| `refreshGrace`    | 0 seconds                    | How long the previous [refresh token](#refresh-tokens) still works           |
| `clientDocuments` | `false`                      | Tells clients that `getClient` understands ids that are `https://` addresses |

### The routes

```ts
import type {
  PactOAuthServer,
  PactOAuthServerReply,
  PactOAuthServerRequest,
} from '@tundralibs/pact/oauth/server';

declare const ai: PactOAuthServer;
/** Your app: who is signed in, its pages, its CSRF check. */
declare const app: {
  userId(request: Request): Promise<string | null>;
  signIn(request: Request): Response;
  consent(asked: Extract<PactOAuthServerRequest, { ok: true }>): Response;
  message(text: string, link?: string): Response;
  isOwnForm(request: Request, form: FormData): Promise<boolean>;
};

const send = (reply: PactOAuthServerReply) => new Response(reply.body, reply);

export async function handle(request: Request): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const authorization = request.headers.get('authorization');
  switch (`${request.method} ${pathname}`) {
    // The address `serverMetadataUrl(issuer)` gives.
    case 'GET /.well-known/oauth-authorization-server':
      return Response.json(ai.metadata());
    case 'POST /oauth/token':
      return send(await ai.token(await request.text(), authorization));
    case 'POST /oauth/revoke':
      return send(await ai.revoke(await request.text(), authorization));
    case 'GET /oauth/authorize': {
      if (await app.userId(request) === null) return app.signIn(request);
      const asked = await ai.authorize(search);
      return asked.ok
        ? app.consent(asked)
        : app.message(asked.description, asked.returnUrl);
    }
    // The form posts to the address it is shown at, query included.
    case 'POST /oauth/authorize': {
      const userId = await app.userId(request);
      const form = await request.formData();
      if (userId === null || !await app.isOwnForm(request, form)) {
        return new Response(null, { status: 403 });
      }
      if (form.get('answer') !== 'allow') {
        return app.message('Not connected.', await ai.deny(search));
      }
      const scopes = form.getAll('scope').map(String);
      return Response.redirect(
        await ai.approve(search, { userId, scopes }),
        303,
      );
    }
  }
  return new Response(null, { status: 404 });
}
```

- **Redirect with 303**, never 307: a 307 sends the form on to the client.
- **Limit how often the token route may be called**, so that nobody can guess a
  client's secret. Limit the consent route too when you use `clientDocuments`,
  since every new id there makes your server send a request.
- **Clients that run in a browser** need CORS headers on the metadata, token
  and revoke routes. The consent route must not have them.
- `token` and `revoke` answer protocol errors themselves. `approve` and `deny`
  throw `OAUTH_REQUEST_INVALID` for a request `authorize` refuses. A hook that
  throws makes any of them throw.

### The consent page

pact checks the request. What the person sees is up to you, and it is what
protects them:

- **Sign the person in first**, before you show anything or send them on.
- **Put a CSRF token on the form** and check it, or another site can press the
  button for them.
- **Forbid framing**, with `content-security-policy: frame-ancestors 'none'`.
- **Escape `client.name` and `client.uri`.** The client wrote them, and can
  call itself anything.
- **Always show `redirectHost`**, and `clientHost` when there is one. They say
  where the person is really sent and who really asks; the name does not.
- **Warn when `loopback` is true.** The person is sent to a program on their
  own computer, and pact cannot tell which program that is.
- **List the scopes**, and leave out any you do not know. `scopes` is empty when
  the client named none, and then you choose. `offline_access` means the client
  stays connected while the person is away.
- **Ask every time.** Skip the page only for a client you registered yourself,
  and never when `loopback` is true.

**Do not redirect on your own after an error or a refusal.** Show `returnUrl`,
or what `deny` returns, as a link on a page of yours. Anyone can write a client
document with any address in it, so a page that forwards by itself sends your
visitors wherever a stranger likes. Redirect directly only for clients you
registered yourself. `returnUrl` is absent when the client or its address is
not known to be real.

### Clients

`getClient(id)` returns `{ id, name, redirectUris, uri?, grantTypes?,
secretHash? }`, or `null`. There are two kinds.

**Clients you registered.** With `secretHash`, the sha-256 of its secret in hex,
a client has to send that secret, in the `Authorization` header or the form.
Generate the secret: a plain hash does not protect one that can be guessed.
Without `secretHash` the client is public.

**Clients named by an address.** An id that starts with `https://` is the
address of a JSON document about the client. MCP recommends it for clients that
you have never met. `clientDocuments()` reads it:

- It asks only for a name with a dot, never for an IP address, `localhost`, or
  a name under `.local`, `.internal` or `.home.arpa`. It follows no redirect,
  reads at most 5 KB of JSON, and stops after `timeout` seconds, 5 by default.
- `lookup` returns every address of a name, and one private address refuses the
  client. **Without `lookup`, a public name that points into your network is
  fetched.** With it, a name can still change its address before the request.
  That reaches a server of yours, but reads nothing from it, since its
  certificate is not one for that name.
- `allow(url)` is your own rule, asked every time.
- A client is remembered in memory as long as the document's `cache-control`
  says, at most a day, or five minutes without one.
- Every refusal is `null`. The document must repeat its own address as
  `client_id`, and must not ask for a secret.

Such a client is public, so one that sends a secret is refused. It must always
send `redirect_uri`. OAuth 2.1 lets a client with one address leave it out, but
this document can change after the page was shown, and the person would be sent
to a host they never saw.

Only `https` addresses, and `http` on `127.0.0.1`, `[::1]` and `localhost`, are
redirected to. They are compared character for character, except that the port
of those `http` ones may differ.

### Storing codes and connections

A connection is one client connected to one person. The
[Storage](Pact-Storage.md#oauth_connections) page has the tables. All nine
hooks are required, and pact hands them hashes only.

| Hook                                      | What it has to do                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------- |
| `getClient(id)`                           | Return the client with exactly this id                                           |
| `saveCode(record)`                        | Insert                                                                           |
| `consumeCode(id)`                         | Return and delete in one statement: `DELETE … WHERE id = $1 RETURNING *`         |
| `saveConnection(record)`                  | Insert                                                                           |
| `getConnection(id)`                       | Read from the primary, not from a replica or a cache                             |
| `rotateConnection(id, currentHash, next)` | `UPDATE … WHERE id = $1 AND refresh_hash = $2`, and return whether a row changed |
| `deleteConnection(id, reason)`            | Delete the connection and every access token with its `connectionId`             |
| `saveAccessToken(record)`                 | Insert; the record has no `grants`, since `getAccessToken` computes them         |
| `getAccessToken(id)`                      | The same function as [the hook](#the-hook) above                                 |

> **`consumeCode` and `rotateConnection` have to be one statement each.** With a
> read and then a write, one code or one refresh token can be used twice.

`reason` is `'REVOKED'` when the client asked, and `'CODE_REUSED'` or
`'REFRESH_REUSED'` when an old code or refresh token came back. The last two can
mean that it was stolen, so log them. A connection's `id` is safe to log and to
show: it is not part of any token.

`metadata` given to `approve` is copied to the connection and to each of its
access tokens, and from there onto the principal.

### Refresh tokens

A client gets one when its `grantTypes` include `refresh_token`, or when the
person approved `offline_access`. Without one, it has to ask the person again
after `accessTtl`.

Each refresh replaces the refresh token. When an old one comes back, the
connection ends with all its access tokens, because the client and a thief
cannot be told apart. The same happens when a client sends a code it already
used. If that code comes back before the first use has saved its connection, it
is refused but ends nothing.

**With `refreshGrace` at 0, a client that loses the reply to a refresh, or
refreshes twice at once, has to sign in again.** With 30, the refresh token just
before the current one still works for 30 seconds after it was replaced, so such
a client recovers, as long as it keeps the reply that came last. In exchange,
someone who stole that token has the same 30 seconds to use it. An older one
still ends the connection.

The person is looked up at every exchange and refresh. While they are inactive
both are refused, and the connection stays for when they are active again. A
client may ask for fewer scopes on a refresh, never for more.

### Connected apps

List the connections of the signed-in person by `userId`, with each client's
name and `rotatedAt`, when it last got a token. To disconnect one, delete it and
its access tokens; with the foreign key from the
[Storage](Pact-Storage.md#notes-per-table) page, one statement does both. The id
comes from the browser, so match the person too:

```sql
DELETE FROM oauth_connections WHERE id = $1 AND user_id = $2;
```

To block a client whose id is an `https://` address, refuse it in `allow` **and
delete its connections**. Its document is not read when it refreshes, so a
client that is already connected stays connected. A client you registered stops
at its next refresh when `getClient` returns `null`.

### Several servers

Create one `oauthServer` per issuer, for example one per tenant. They can share
a pact and the same tables: every code and connection carries its `issuer`, and
a server refuses those of another. An access token is accepted by its `resource`
alone, so give each tenant a resource of its own.

### What is not included

| Not included                                | What that means                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------- |
| Dynamic client registration (RFC 7591)      | A client you did not register, and that has no document of its own, cannot connect     |
| `private_key_jwt`                           | A client whose document asks for it is refused; one you register uses a secret instead |
| OpenID Connect                              | No ID token: a client can act for the person, but is not told who they are             |
| `client_credentials`                        | No tokens without a person; use an [API key](Pact-Hooks.md#how-secrets-are-stored)     |
| Redirects to an app's own scheme (`app:/…`) | A desktop or mobile app has to use `https`, or `http` on its own machine               |

---

[← Back to Pact](../README.md)
