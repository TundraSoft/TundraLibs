# Routes

How to declare HTTP routes and socket commands: what a registration takes,
how a handler gets its arguments, how routes share a prefix and options, and
what the generated API document says about them.

---

## TL;DR

- **Two ways, no third.** `app.get(path, options?, ...middleware, handler)`
  and its siblings, or a row of the [bridge's route table](./Rapid-Bridge.md)
  over a `@tundralibs/modulator` class. Business code that several apps
  share, scheduled jobs and events live in modulator.
- **`bind` types the handler.** `{ bind: [param('id'), payload(Schema)] }`
  calls it as `(id, body)`; without `bind` it gets the context.
- **`app.group(prefix, options?, ...middleware)`** shares a prefix, options
  and middleware between routes.
- **A route module is a function.** `export function users(app, store)`
  registers its routes; `main.ts` calls it. Dependencies are its arguments.

---

## Registering

```ts
import { Guardian } from '@tundralibs/guardian'; // also: deno add @tundralibs/guardian
import type { Application } from '@tundralibs/rapid';
import { param, payload } from '@tundralibs/rapid/binders';

type User = { id: string; name: string };
type Users = {
  find(id: string): Promise<User>;
  add(name: string): Promise<User>;
};
const NewUser = Guardian.object({ name: Guardian.string() });
const UserShape = Guardian.object({
  id: Guardian.string(),
  name: Guardian.string(),
});

export function users(app: Application, store: Users): void {
  const group = app.group('/users', { openapi: { tags: ['Users'] } });

  group.get(
    '/:id:',
    { bind: [param('id')], response: UserShape },
    async (id) => ({ content: await store.find(id) }),
  );

  group.post('/', {
    bind: [payload(NewUser)],
    access: 'Users:EDIT',
    response: { status: 201, body: UserShape },
  }, async ({ name }) => ({ status: 201, content: await store.add(name) }));
}
```

| Call                                                            | Registers                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `app.get/post/put/patch/delete(path, options?, ...mw, handler)` | An HTTP route.                                                                  |
| `app.route(verb, path, options?, ...mw, handler)`               | The same, for any verb.                                                         |
| `app.group(prefix, options?, ...mw)`                            | Nothing by itself: the five verb helpers with the prefix, options and mw added. |
| `app.socket(command, { bind?, access? }?, ...mw, handler)`      | A websocket command, answered on `server.socketPath`.                           |
| `await routes(app, host, {}, [GET('/tags', Tags, 'list'), …])`  | A route table over modulator classes; see the [Bridge](./Rapid-Bridge.md).      |

A route's options:

| Option               | Meaning                                                                                                                     |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `bind`               | Where each argument comes from; see [Binders](#binders).                                                                    |
| `response`           | What it answers with, required on a route that answers data: [Declaring the response](../README.md#declaring-the-response). |
| `access`             | Who may call it, one string for the auth binding; none means public. See [Authentication & authorization](./Rapid-Auth.md). |
| `version`            | The version slot, resolved by `server.versioning`.                                                                          |
| `template`, `layout` | How it renders as HTML; see [UI](./Rapid-UI.md).                                                                            |
| `compose`            | GET only: the routes this page is made of; see [Composed pages](./Rapid-UI.md#composed-pages--one-request-many-tiles).      |
| `cache`              | GET only: how long the data reply may be reused; see [Route cache](../README.md#route-cache).                               |
| `partOnly`           | GET only: a part of composed pages that has no URL of its own.                                                              |
| `uploads`            | `maxSize`, `maxFiles` and `allowedExtensions` for this route, over the app's [`uploads`](./Rapid-Configuration.md#uploads). |
| `apiOnly`, `uiOnly`  | Serve it on one surface only.                                                                                               |
| `openapi`            | `summary`, `description`, `tags`, `operationId`, `security`, `paging`, `module`; see [below](#what-the-api-document-says).  |

A mistake fails at registration as `RAPID_CONFIG`: a middleware factory you
forgot to call, a `param()` in none of the paths, a wrong template. Register
everything before `start()` or the first `fetch()`; later is refused.

`rapid routes ./main.ts` lists every route with its surface, `part` for a
`partOnly` one, and its access, and
the module, command, permission and effect behind a route-table row.

## Several paths, prefixes and groups

A path takes a LIST: one handler, one route per path. A group's prefix takes a
list too, and the two multiply:

```ts
import { Application } from '@tundralibs/rapid';
import { param } from '@tundralibs/rapid/binders';

const app = await Application.initialize({ name: 'directory' });

// GET /users/:id: and GET /:orgCode:/users/:id:
app.group(['', '/:orgCode:'], { access: 'Users:READ' })
  .get('/users/:id:', {
    bind: [param('id'), param('orgCode')],
    openapi: { operationId: 'findUser' },
  }, (id, orgCode) => ({ content: { id, orgCode: orgCode ?? null } }));
```

- On a path without `:orgCode:` that argument is `undefined`. A `param()` in
  none of the paths is `RAPID_CONFIG`.
- An explicit `operationId` gets a suffix per path, because the document needs
  each to be unique: `findUser_users_id` and `findUser_orgCode_users_id`.
- An empty list, a repeated path, or a prefix that is neither empty nor starts
  with `/` is `RAPID_CONFIG`.

A group shares `version`, `access`, `layout`, `apiOnly`, `uiOnly` and
`openapi`. The route's own value wins; `openapi.tags` add up, and `layout`
reaches only routes with a template. A route cannot opt out of its group's
`access` by passing `undefined`: register a public route outside the group.
The group's middleware runs after the app's and before the route's.

## Middleware on a route

Middleware goes between the options and the handler. The order is the app's
`use()`, then the group's, then the route's, then the handler:

```ts
import { Application, type RapidHTTPMiddleware } from '@tundralibs/rapid';
import { param } from '@tundralibs/rapid/binders';

const audit: RapidHTTPMiddleware = async (ctx, next) => {
  await next();
  ctx.app.log.info('admin call', { action: ctx.action, status: ctx.status });
};

const app = await Application.initialize({ name: 'admin' });
app.group('/admin', { access: 'Admin:READ' }, audit).get(
  '/users/:id:',
  { bind: [param('id')] },
  (id) => ({ content: { id } }),
);
```

For authorization use `access`, not a middleware: one string, checked on every
transport and for a composed part, listed by `rapid access`, and documented as
`x-access`. See the [middleware catalog](./Rapid-Middleware.md) for the rest.

## Binders

`bind` is a tuple in argument order; its element types become the parameter
types. The handler gets the values instead of the context and must return its
reply. All of them come from `@tundralibs/rapid/binders`.

| Binder                           | Yields                                                                                                | Notes                                                                                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `param(name, schemaOrValidate?)` | `ctx.args.params[name]` — `string` without a validator                                                | A present, non-string value with no validator is a 400 at invocation. A schema **object** (a guardian) also documents the path parameter's shape in OpenAPI.                                                                                        |
| `payload(schemaOrValidate?)`     | `await ctx.payload` — `unknown` without a validator                                                   | A schema **object** (anything with `.parse`) also documents the request body in OpenAPI.                                                                                                                                                            |
| `payload(Schema, { unknown })`   | the body parsed by the schema, after its undeclared keys are handled                                  | `unknown: 'drop'` removes top-level keys the schema does not list; `'reject'` answers 400 with a field error per key; `{ api, ui }` decides per surface (a socket frame always rejects a key it does not list). Needs a schema that lists its keys. |
| `payload(Schema, { parse })`     | a `RapidSurfacePayload`: `{ surface, body }`, the body parsed only on a surface marked `true`         | `parse: { api, ui }` of booleans; a `false` surface gets the raw body (after `unknown`), for `formState()`. A socket frame counts as `api`. The body documents as the schema.                                                                       |
| `query(validate?)`               | `ctx.args.query` (`{ filters, sorting }`)                                                             | Untrusted as-is; the validator is where the allow-list lives. Not emitted into OpenAPI.                                                                                                                                                             |
| `query(Schema, { unknown? })`    | the query **flattened** (`flatQuery`: `?next=/users` → `{ next: '/users' }`) and parsed by the schema | For a page's plain parameters, documented in OpenAPI one per key. `unknown: 'drop'` removes keys the schema does not list before parsing; `'reject'` answers 400 naming them; either needs a schema that lists its keys.                            |
| `state(key, validate?)`          | `ctx.state[key]` — what a middleware wrote for this request                                           | `unknown` without a validator. A cached route must carry the same `state(key)` in `cache.key`.                                                                                                                                                      |
| `surface()`                      | `ctx.surface` on HTTP (`'api'` / `'ui'`), else `undefined`                                            | For a handler that answers the API differently from its page.                                                                                                                                                                                       |
| `clientAddress()`                | `ctx.remoteAddress` on HTTP (the trusted address), else `undefined`                                   | A cached route must carry `clientAddress()` in `cache.key`.                                                                                                                                                                                         |
| `paging()`                       | `ctx.args.paging`                                                                                     | Always valid (clamped).                                                                                                                                                                                                                             |
| `header(name, validate?)`        | the header on HTTP, the upgrade header on SOCKET                                                      | Emitted as an optional header parameter in OpenAPI.                                                                                                                                                                                                 |
| `cookie(name, validate?)`        | the cookie on HTTP, `null` elsewhere                                                                  |                                                                                                                                                                                                                                                     |
| `auth(validate?)`                | `ctx.auth`                                                                                            | `undefined` until an auth middleware set it.                                                                                                                                                                                                        |
| `session()`                      | `await getSession(ctx)` — HTTP with `session()` installed, else `undefined`                           | Exported from `@tundralibs/rapid/binders` only (the root's `session` is the middleware).                                                                                                                                                            |
| `connection()`                   | `ctx.connection`                                                                                      | `app.socket()` only — on a route it is `RAPID_CONFIG` at registration.                                                                                                                                                                              |
| `config('set.key')`              | `ctx.config.get(path)` on any transport                                                               | Set = lowercased file name, keys case-sensitive; a missing path binds `undefined`.                                                                                                                                                                  |

Validation rule: a `@tundralibs/guardian` failure is automatically a 400
with per-field messages; any other validator's throw is a 500 unless wrapped
in `validated()`. A `RapidError` you throw is used as-is.

### One body schema, two surfaces

A page form carries keys the resource does not, such as `_csrf`: drop them on
`ui` and reject them on `api`. It also posts text, so a schema that suits the
API can refuse it, as when a checkbox list with one box ticked arrives as a
string. With `parse: { api: true, ui: false }` the page gets its raw body for
`formState()`, tagged with the surface:

```ts
import { Application } from '@tundralibs/rapid';
import { payload } from '@tundralibs/rapid/binders';
import { formState } from '@tundralibs/rapid/ui';
import type { RapidSchema } from '@tundralibs/rapid';

type Group = { name: string; perms?: string[] };
declare const GroupSchema: RapidSchema<Group>;
declare const GroupForm: RapidSchema<Group>; // takes one ticked box as a list
declare const GroupPage: RapidSchema<unknown>;

const app = await Application.initialize({ name: 'groups' });
app.post('/groups', {
  bind: [
    payload(GroupSchema, {
      parse: { api: true, ui: false },
      unknown: { api: 'reject', ui: 'drop' },
    }),
  ],
  response: { api: GroupSchema, ui: GroupPage },
}, async (input) => {
  if (input.surface === 'api') {
    return { content: input.body, status: 201 }; // already parsed
  }
  const form = await formState(GroupForm, input.body);
  if (!form.ok) return { content: form.error }; // 200: the form, re-filled
  return { content: form.data, status: 201 };
});
```

`response: { api, ui }` checks a reply against the schema of the surface it
answers on; a surface with none is not checked, and the API document shows
`api`.

## Socket commands

`app.socket()` takes the same shape. `param()` reads a key of the frame's
payload, `payload()` the whole of it, `connection()` the upgrade:

```ts
import { Application } from '@tundralibs/rapid';
import { connection, param } from '@tundralibs/rapid/binders';

const app = await Application.initialize({ name: 'chat' });
app.socket(
  'room.say',
  { bind: [param('text'), connection()], access: 'Chat:WRITE' },
  (text, { id }) => ({ content: { from: id, text } }),
);
```

Only an app that listens answers a command. `app.fetch()`, and so
`client(app)`, serves the HTTP routes and warns once about the commands.

## What a handler returns

`{ content, status?, headers?, cookies?, redirect?, notice?, paging? }`, or
nothing for a 204; see [Shaping output](./Rapid-Context.md#shaping-output). A
handler that takes the context may set `ctx.response` instead. Any other value
is a 500 `RAPID_RESPONSE_INVALID`. A value with a `kind` goes to the app's
`app.adaptReply(adapter)`, which is how the bridge's `moduleReply` lets a
handler return a module's page or file.

## What the API document says

`openapi` on the route describes the operation; on a group it is what the
routes start from. Nothing is derived from a function's or a file's name, so
name the operations a generated client calls:

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'shop' });
const orders = app.group('/orders', {
  openapi: {
    tags: ['Orders'],
    security: ['bearerAuth'],
    module: { name: 'Orders', namespace: 'shop', description: 'Orders' },
  },
});
orders.get('/', {
  openapi: { operationId: 'ordersList', summary: 'List', paging: true },
}, () => ({ content: [], paging: { total: 0 } }));
```

`module` names the tag's description and, with a `namespace`, its tag group.
A schema bound with `payload()`, `query()` or `param()` documents the input;
`security: []` marks a route deliberately public. See
[OpenAPI and the API reference](./Rapid-OpenAPI.md).

---

[← Back to rAPId](../README.md)
