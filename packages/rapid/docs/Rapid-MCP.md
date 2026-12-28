# Serving AI clients over MCP

`mcp()` in `@tundralibs/rapid/mcp` serves tools and prompts to AI clients
such as Claude over the [Model Context Protocol](https://modelcontextprotocol.io).
Each one is an action of the app, with its own `access`.

---

## TL;DR

- `mcp(app, { path: '/mcp' })` adds one `POST` route and returns the object
  tools and prompts are registered on. Register them before the app starts.
- A tool is a name, a description, a schema for its input and a handler that
  returns data. It is public unless it declares `access`.
- `access` is judged by the same `app.auth()` binding as a route's. A refusal
  is an HTTP 401 or 403, which is what makes a client offer to
  [sign in](#signing-in).
- Input the schema refuses, and an error the handler throws, go back to the
  model as a failed result it can read and correct.
- There are no sessions and no streams, so any replica can answer any request,
  and it runs under `app.fetch()` on Cloudflare Workers as it does on a server.

---

## A first server

```ts
import { Application } from '@tundralibs/rapid';
import { mcp } from '@tundralibs/rapid/mcp';
import { Guardian } from '@tundralibs/guardian';

const app = await Application.initialize({ name: 'links' });

const LinkInput = Guardian.object({
  slug: Guardian.string().minLength(3),
  url: Guardian.string(),
});

const ai = mcp(app, {
  path: '/mcp',
  instructions: 'Creates short links and reads their click counts.',
});

ai.tool('create_link', {
  description: 'Create a short link. Fails when the slug is taken.',
  input: LinkInput,
}, (input) => ({ short: `https://sho.rt/${input.slug}`, to: input.url }));

await app.start();
```

Give a client the address, `https://<host>/mcp`. It asks the server what it
offers and shows the model `create_link` with its description and schema.

| Option         | Default          | What it does                                                                          |
| -------------- | ---------------- | ------------------------------------------------------------------------------------- |
| `path`         | required         | Where it is served. A path parameter works: `/:org:/mcp` puts `org` in `ctx.params`.  |
| `name`         | the app's `name` | The name clients show.                                                                |
| `version`      | `'1.0.0'`        | The version clients show.                                                             |
| `instructions` | none             | What the model is told about the server as a whole.                                   |
| `access`       | none             | Guards the whole address, before any message is read.                                 |
| `filter`       | none             | `'access'` lists only what the caller may run. See [Filtered lists](#filtered-lists). |
| `ttl`          | `300`            | Seconds a client may keep a list before asking again.                                 |
| `mapError`     | none             | Turns your own errors into rapid's. See [Errors](#errors).                            |
| `origins`      | `[]`             | Web origins whose pages may call. See [Calls from a browser](#calls-from-a-browser).  |

Middleware after the options runs for this address only, inside its `access`:
`mcp(app, { path: '/mcp' }, timeout(20))`.

## Tools

```ts
import { Application } from '@tundralibs/rapid';
import { mcp } from '@tundralibs/rapid/mcp';
import { Guardian } from '@tundralibs/guardian';

declare const app: Application;
declare function countClicks(slug: string): Promise<number>;

mcp(app, { path: '/mcp' }).tool('click_count', {
  title: 'Click count',
  description: 'How often a short link was opened.',
  input: Guardian.object({ slug: Guardian.string() }),
  output: Guardian.object({ clicks: Guardian.number() }),
  annotations: { readOnlyHint: true },
}, async (input) => ({ clicks: await countClicks(input.slug) }));
```

- **`description`** is what the model chooses by. Say what the tool does, when
  to use it and when it fails.
- **`input`** checks the arguments and types the handler's `input`. It is any
  schema with `parse()` and `toJSONSchema()`, and must describe an object:
  wrap a union in one. A validator other than guardian has to throw from
  `parse()`, not reject, for its message to reach the model. Without `input`
  the tool takes no arguments and refuses any.
- **`output`** publishes the shape of the result and checks what the handler
  returns, in every mode. A result that fails it is a failed call, logged as
  `RAPID_RESPONSE_INVALID`.
- **`annotations`** are hints a client may show, such as `readOnlyHint` and
  `destructiveHint`. They guard nothing.
- **A name** is 1 to 128 letters, digits, `_`, `-` or `.`, and is taken once
  per address.

The published schema describes the input a caller may send. A field with a
default is left out of `required`, and a schema that converts text to a date or
a number publishes the converted type, which it also accepts.

The handler returns the data itself, with no `{ content }` around it:

| It returns           | The model gets                                                                   |
| -------------------- | -------------------------------------------------------------------------------- |
| a string             | that text                                                                        |
| any other JSON value | its JSON as text, and as structured content where the client's version allows it |
| `undefined`          | an empty result                                                                  |
| anything else        | a failed call: bytes, a stream, a function or a `bigint` cannot be sent as JSON  |

Keep the handler thin. When business code lives in modules, call the method the
route calls, `(input) => modules.call('Links', 'create', input)`, and turn the
module's own errors into rapid's once, with [`mapError`](#errors). The tool's
`access` stays the one check of who may run it.

## Prompts

A prompt is text a person picks from a menu in the client, with its arguments
filled in. The handler returns the text.

```ts
import { Application } from '@tundralibs/rapid';
import { mcp } from '@tundralibs/rapid/mcp';

declare const app: Application;

mcp(app, { path: '/mcp' }).prompt(
  'weekly_report',
  {
    description: 'Write the weekly report for a team.',
    arguments: [
      { name: 'team', required: true },
      { name: 'tone', description: 'formal or casual' },
    ],
  },
  (args) => `Write the ${args.tone ?? 'formal'} weekly report for ${args.team}`,
);
```

Every argument is a string. A missing required argument, or one the prompt does
not declare, is refused before the handler runs.

## Public and guarded tools

A tool without `access` is public, and one with it is judged by `app.auth()`.
Both can sit at one address:

```ts
import { Application } from '@tundralibs/rapid';
import { mcp } from '@tundralibs/rapid/mcp';
import { pactAuth } from '@tundralibs/rapid/middlewares/pact';
import type { Pact } from '@tundralibs/pact';

declare const app: Application;
declare const pact: Pact<{ READ: 1n; CREATE: 2n }, 'Links'>;
declare function search(): Promise<string[]>;
declare function removeAll(user: unknown): Promise<number>;

app.auth(pactAuth(pact, { schemes: ['BEARER'] }).binding);

mcp(app, { path: '/mcp' })
  .tool('search', { description: 'Find public links.' }, () => search())
  .tool('remove_all', {
    description: 'Remove every link of the caller.',
    access: 'Links:CREATE',
    annotations: { destructiveHint: true },
  }, (_input, ctx) => removeAll(ctx.auth));
```

A caller without a token connects, sees both tools and runs `search`. Running
`remove_all` answers 401 with the `www-authenticate` header the binding set, so
the client can ask its user to sign in and try again. A signed-in caller who
may not run it gets a 403.

Put `access` in the options of `mcp()` to guard the address as a whole. Nothing
is then answered without it, the lists included, and a tool with an `access` of
its own needs both.

`rapid access` lists each tool and prompt as an action, `/mcp remove_all`, under
the `access` that guards it. One that declares `access` in an app with no
`app.auth()` fails the boot with `RAPID_AUTH_UNBOUND`.

### Filtered lists

By default every caller is shown every tool, which lets an anonymous one learn
what signing in would offer. `filter: 'access'` shows each caller only what the
binding allows them:

```ts ignore
const ai = mcp(app, { path: '/mcp', filter: 'access' });
```

It hides names and descriptions. Running a tool is judged either way. The lists
are then marked private, so no shared cache gives one caller's list to another.

## Signing in

An AI client signs its user in with OAuth and calls with an access token. pact
checks that token when `pactAuth` knows the address it is for. Creating tokens
is the work of the authorization server you name.

```ts
import { Application } from '@tundralibs/rapid';
import { mcp } from '@tundralibs/rapid/mcp';
import { pactAuth } from '@tundralibs/rapid/middlewares/pact';
import type { Pact } from '@tundralibs/pact';
import {
  resourceMetadata,
  resourceMetadataUrl,
} from '@tundralibs/pact/oauth/server';

declare const app: Application;
declare const pact: Pact<{ READ: 1n; CREATE: 2n }, 'Links'>;

/** Exactly what people paste into their client. */
const ADDRESS = 'https://links.example.com/mcp';

app.auth(
  pactAuth(pact, {
    oauth: {
      resources: [{ url: ADDRESS, scopes: ['links:read'] }],
      scopesFor: (_auth, module, permission) =>
        module === 'Links' && permission === 'CREATE'
          ? ['links:write']
          : undefined,
    },
  }).binding,
);

// Public: a client reads it to find out where to sign in.
const metadata = resourceMetadata({
  resource: ADDRESS,
  authorizationServers: ['https://login.example.com'],
  scopes: ['links:read', 'links:write'],
});
app.get(
  new URL(resourceMetadataUrl(ADDRESS)).pathname,
  () => ({ content: metadata }),
);

mcp(app, { path: '/mcp', access: 'signed-in' });
```

pact looks each token up through its `getAccessToken` hook, which you write
over your own storage: see
[Accepting access tokens](../../pact/docs/Pact-OAuthServer.md#the-hook).

| The client                                      | Gets                                                                                               |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| calls without a token                           | 401, with the address of the metadata document and the scopes to ask for                           |
| reads the document                              | the authorization server, where its user signs in                                                  |
| calls with the token                            | what the token's grants allow, within what the person may do now                                   |
| runs a tool the token's grants do not allow     | 403, naming the scopes from `scopesFor`, so it can ask the person for more. No header without them |
| calls with an expired, revoked or foreign token | 401 with `error="invalid_token"`                                                                   |

With `access: 'signed-in'` the client asks its user to sign in as it connects.
Without it the public tools work at once, and the first guarded one asks.

- **API keys and signed requests keep working at the address. Sessions do
  not**: a session token is refused, and a session cookie is neither read nor
  cleared. Both work on the app's other routes.
- **List the address you hand out.** Another path to the same route, such as
  one with or without the api prefix, another version or a parameter in
  percent encoding, takes neither sessions nor access tokens.
- **With a path parameter, list each address**: `https://…/acme/mcp` for
  `/:org:/mcp`. One you do not list is an ordinary route: it takes sessions
  and no access tokens.

The option in full is under
[OAuth access tokens](./Rapid-Auth.md#oauth-access-tokens).

## Several addresses

Each call to `mcp()` is a separate server with its own tools, lists and
options. An internal set beside a public one is two calls:

```ts ignore
const open = mcp(app, { path: '/mcp' });
const staff = mcp(app, { path: '/staff/mcp', access: 'Staff:READ' });
```

## Calls from a browser

Browsers send an `Origin` header and other clients do not. A request that
carries one is refused with a 403 unless `origins` lists it, which keeps other
sites from calling with a visitor's cookies. Your own pages are refused too
until they are listed.

A page on another origin also needs [`cors()`](./Rapid-Middleware.md#cors) in
`app.use()` with the same origin. An app-wide `csrf()` refuses AI clients, which
have no token to send; scope it with `onlyUi(csrf())`, and give clients the
address on the api surface.

## Errors

| What happened                                                           | What the client gets                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Input the schema refuses, or an error the tool throws                   | HTTP 200 and a result with `isError`, its text the error envelope as JSON |
| An unknown tool or prompt, bad prompt arguments, an error in a prompt   | HTTP 200 and a JSON-RPC error                                             |
| `access` refuses                                                        | 401 or 403 and a JSON-RPC error                                           |
| A middleware refuses, a body over the cap, a type other than JSON       | the status a route would send, and a JSON-RPC error                       |
| A malformed message, a batch, a missing version, one that is not served | 400 and a JSON-RPC error                                                  |
| A method other than `POST`                                              | 405                                                                       |

The error envelope is the one a route sends and follows the same
[disclosure rule](./Rapid-Errors.md): in PRODUCTION a 4xx keeps its message and
details, and a 5xx says only "Internal server error". Throw a 4xx `RapidError`
whose message tells the model what to change.

Any other error is a 500, so the model learns nothing from one your business code
defines. `mapError` turns those into a `RapidError`, for every tool and prompt of
the server:

```ts ignore
mcp(app, {
  path: '/mcp',
  mapError: (error) =>
    error instanceof ShopError
      ? new RapidError('RAPID_CONFLICT', { message: error.message })
      : error,
});
```

An error a tool throws is logged with its cause and counted in the metrics. It
reaches neither the `catch` of an `app.use()` middleware nor `app.onError`, since
the request itself succeeded. An error that
is the request's own does reach it, and a reply returned there replaces the
JSON-RPC body.

A request that runs a registered tool or prompt is recorded under its name:
`/mcp create_link` on the access line and in the metrics, and as a span inside
the one of `POST /mcp`. A name nobody registered stays `POST /mcp`.

## What it speaks

Protocol versions `2026-07-28`, `2025-11-25` and `2025-06-18`, on one address. A client picks one, and the reply has the form that version
defines. Every reply is a single JSON message.

Not included: resources, completion, subscriptions, sampling, roots, logging,
requests for more input, tools that read headers of their own (`x-mcp-header`,
refused at registration) and batches. The server does not claim them, and
version `2025-03-26` is refused because it requires batches.

---

[← Back to rAPId](../README.md)
