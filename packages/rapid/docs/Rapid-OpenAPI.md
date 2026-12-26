# OpenAPI and the API reference

Where the OpenAPI document comes from, how security schemes are declared, and
the `docs()` page that renders it — with rapid's own templates by default, a
generated credential box, try-it forms, and two ways to make it yours.

---

## TL;DR

- The document is **assembled from the routes** you register — nothing is
  written by hand. `app.get('/openapi.json', openapi())` serves it (JSON,
  cached per version, DEVELOPMENT only unless `expose` says otherwise).
  `filter: 'access'` cuts it per viewer through the auth binding.
- **Security schemes are yours to declare.** `openapi({ securitySchemes })`
  takes the precise OpenAPI 3.0 shapes (`http`, `apiKey`, `oauth2`,
  `openIdConnect`), validated at mount; routes reference them by name in
  `security`. `bearerAuth` is declared for you once a route names it.
  Nothing is inferred from middleware.
- `docs(app, { spec: '/openapi.json' })` mounts the **reference page** at
  `/docs`: rendered server-side inside your app's `core`/`layout` (branding for
  free), no bundler, no CDN. `tryIt: true` adds the credential box (one control
  per declared scheme) and a "Try it" form under every operation.
- Customize by **branding** (the app's core/layout, or `layout: false`) or by
  **composition** (`render: (doc, view, opts) => html` built from the exported
  parts `DocsAuth`, `DocsReference`, `DocsOperation`, `DocsSchemas`).
- Prefer Scalar, Redoc or Swagger UI? `viewer: 'scalar' | 'redoc' | 'swagger'`
  serves a pinned, SRI-checked shell around the same document.

---

## Where the document comes from

(The handlers' mounting rules, the probes and the metrics endpoint are in
the [endpoints guide](./Rapid-Endpoints.md); this guide is about the document
and its page.)

Every registered HTTP route becomes an operation. A plain `app.get()` route
contributes its path, method and path parameters; its `openapi` option
adds `summary`, `description`, `tags`,
`operationId`, `security`, and the rest comes from its declarations: the request body from `payload(Schema)`, one
query parameter per key of `query(Schema)` and the response shape from
`response` (see [Routes](./Rapid-Routes.md#what-the-api-document-says)). Every operation references one shared `RapidError`
component for its `400`/`401`/`403`/`404`/`500` responses, so the error
envelope is documented once.

**Collections declare themselves.** `openapi: { paging: true }` says
the route answers with a collection. It is a documentation marker and
changes no behaviour:

- With no `response`, the documented body becomes an array of object
  instead of the bare-object default — which would be a lie for a list
  route, as it has been for any route returning a non-object.
- The `200` gains a `headers` section for the three configured
  `server.paging` names, so a generated client can learn a total exists.
- The operation documents how to ASK for a page: the `page` / `limit`
  query parameters and the two request headers. Without them a client
  can read the total but cannot discover how to leave page one.

**A declared `response` is used VERBATIM — nothing is wrapped.** Declare
the array yourself. The documented schema is then exactly the one
DEVELOPMENT validates the reply against, and an envelope route simply
leaves the marker unset and declares its own object.

A per-surface `response: { api, ui }` documents its `api` schema, the
same way; with no `api` entry the operation documents as if none were
declared.

A reply kind documents the reply it names in place of the JSON `200`:
`'none'` a `204`, `'text'` a `text/plain` string, `'bytes'` and `'stream'`
an `application/octet-stream` binary body (the stream's `200` carries
`x-stream: true`), and `'redirect'` a `3XX` with a `location` header.
`rapid sdk` generates a method returning `void`, a `string`, a
`Uint8Array` or an unread `ReadableStream`, and skips a redirect.

`response: { body, status?, type? }` documents `body` under that success
status and media type: `{ status: 201, body: Order }` is a `201` with the
JSON schema, `{ type: 'text/csv', body: 'text' }` a `text/csv` string,
`{ type: 'image/svg+xml', body: 'bytes' }` a binary body. `rapid sdk`
reads the lowest documented 2xx, and a body under any media type: a JSON
type as the schema, a binary one as bytes or a stream, any other as text.
See the [README](../README.md#declaring-the-response) for the rules.

The marker is independent of the runtime `paging` reply key, which is
what actually sets the headers. A marked route whose reply never sets
the key warns in DEVELOPMENT — the document promises headers that will
not arrive — but does not throw, since the marker describes the body's
shape rather than guaranteeing a window.

**`operationId` when one route serves several paths.** A list of prefixes or
paths registers one handler at more than one path, and the spec requires
`operationId` to be unique across the document. An explicit one is then
suffixed with a slug of each path — `listUsers_users`,
`listUsers_orgCode_users` — and used as it is on a route with one path. The
suffix comes from the path rather than a counter, so reordering the list
never renames an operation and a generated SDK stays stable. See
[Routes](./Rapid-Routes.md#several-paths-prefixes-and-groups).

```ts
import { Application } from '@tundralibs/rapid';
import { openapi } from '@tundralibs/rapid/endpoints';

const app = await Application.initialize({ name: 'shop' });

app.get(
  '/openapi.json',
  openapi({
    info: { version: '2.1.0', description: 'Orders and customers.' },
    servers: [{ url: 'https://api.example.com' }],
    expose: 'ALL', // default 'DEVELOPMENT' — see below
  }),
);
```

| Option            | Default                                       | Notes                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `info`            | `title` = the app `name`, `version` = `1.0.0` | Merged over the defaults.                                                                                                                                                                                                               |
| `servers`         | omitted                                       | `{ url, description? }[]` — never auto-generated (a surface or proxy decides the public origin, not the app).                                                                                                                           |
| `securitySchemes` | none (`bearerAuth` once a route names it)     | See the next section. Validated when `openapi()` is called.                                                                                                                                                                             |
| `expose`          | `'DEVELOPMENT'`                               | `'PRODUCTION'` or `'ALL'` to serve elsewhere; a non-matching mode answers a plain `RAPID_NOT_FOUND` 404.                                                                                                                                |
| `filter`          | none                                          | `'access'` cuts the document per viewer through `app.auth()`'s `authorize` (public operations always stay; `RAPID_CONFIG` with no binding), or `(operation, ctx) => boolean` of your own. Applied per request over the cached document. |

A per-viewer reference is `openapi({ expose: 'ALL', filter: 'access' })`:
every operation carries its route's `x-access`, the binding judges it for
the requesting caller, and what a viewer reads is exactly what they may
call — a public spec no longer publishes the permission catalogue, and the
app stops cutting the document by hand. Either `filter` also drops the tags,
`x-tagGroups` entries and `x-compose` parts that no remaining operation uses; a
part whose route is not a visible `GET` operation is left out.

Things the assembler decides for you:

- **Versions.** `?version=v2` serves only that version's routes plus the
  unversioned ones (header-versioned routes sharing a path cannot coexist in
  one document). The root carries `x-versions`, each operation `x-version`.
  Known versions are cached; an unknown value is built fresh and never cached
  (the query is client-controlled).
- **Pages.** A templated route with `prefer: 'html'` documents a `text/html`
  200; an API-first templated route documents both representations. On an app
  with an api surface (`server.api`, or `ui.enabled: false`) a page documents
  `application/json` instead — that is what the api surface serves.
- **UI infrastructure** (the runtime scripts, the `docs()` page itself) and
  `uiOnly` routes are never listed.

## Security schemes

rapid does not guess how you authenticate. The pact adapter, a bring-your-own
`authenticate`, an upstream gateway — the document cannot tell them apart, so
the schemes are declared once, by you, with the exact shapes OpenAPI 3.0
defines:

```ts
import type { OpenApiSecuritySchemes } from '@tundralibs/rapid/endpoints';

export const SCHEMES: OpenApiSecuritySchemes = {
  // Authorization: Bearer <jwt> — what pactAuth's authenticate reads.
  bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
  // HTTP basic.
  basic: { type: 'http', scheme: 'basic' },
  // A key in a header, a query parameter or a cookie.
  apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
  // OAuth 2.0 — at least one flow, each with the URLs that flow requires.
  oauth: {
    type: 'oauth2',
    flows: {
      authorizationCode: {
        authorizationUrl: 'https://idp.example.com/authorize',
        tokenUrl: 'https://idp.example.com/token',
        scopes: { 'orders:read': 'Read orders' },
      },
    },
  },
  // OpenID Connect discovery.
  oidc: {
    type: 'openIdConnect',
    openIdConnectUrl:
      'https://idp.example.com/.well-known/openid-configuration',
  },
};
```

| `type`          | Required fields                                                                                                                                           |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http`          | `scheme` (`'bearer'`, `'basic'`, or another IANA HTTP auth scheme); optional `bearerFormat`                                                               |
| `apiKey`        | `in: 'header' \| 'query' \| 'cookie'`, `name`                                                                                                             |
| `oauth2`        | `flows` with at least one of `implicit` (`authorizationUrl`), `password` / `clientCredentials` (`tokenUrl`), `authorizationCode` (both); `scopes` on each |
| `openIdConnect` | `openIdConnectUrl`                                                                                                                                        |

The rules the type cannot express are checked when the endpoint is created and
fail as `RAPID_CONFIG` naming the scheme: the key must match `[A-Za-z0-9._-]+`
(routes reference it by name), URLs must parse, a flow needs its URLs and a
`scopes` object (`{}` when the API defines none). Every scheme you pass is
declared. `bearerAuth` (HTTP bearer) is added when a route names it in
`security`; an entry of the same name overrides it (to add `bearerFormat`,
say). A document with no scheme left has no `securitySchemes` block.

A route names the schemes that protect it — `security: ['bearerAuth']` in its
`openapi` option; `security: []` marks
an operation deliberately public. There is no automatic link between an
`authorize()` middleware and the document: the guard is behaviour, the
requirement is documentation, and keeping them separate is what lets a
gateway-authenticated API document a scheme rapid never sees.

## The reference page — `docs()`

```ts
import { Application } from '@tundralibs/rapid';
import { docs, openapi } from '@tundralibs/rapid/endpoints';

const app = await Application.initialize({ name: 'shop' });
const SCHEMES = {
  apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
} as const;

app.get('/openapi.json', openapi({ securitySchemes: SCHEMES }));
docs(app, {
  spec: '/openapi.json', // linked from the page header
  securitySchemes: SCHEMES, // the page assembles the same document
  tryIt: { login: { path: '/login' } },
});
```

`docs()` mounts itself (it registers a page and, with `tryIt`, one script
route), which is why it takes the app instead of returning a handler. The page
is `GET /docs` by default, a templated route with `prefer: 'html'`, so it is
part of the ui surface and never the api surface; it is gated by `expose`
exactly like `openapi()`; and it is stamped as UI infrastructure so it never
lists itself.

| Option                                 | Default               | What it does                                                                                                                                                                   |
| -------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `path`                                 | `'/docs'`             | Where the page is mounted.                                                                                                                                                     |
| `viewer`                               | `'rapid'`             | `'rapid'` renders server-side from rapid's templates; `'scalar'` / `'redoc'` / `'swagger'` load a pinned viewer; an object supplies your own asset URLs + SRI hashes.          |
| `spec`                                 | —                     | The JSON document's URL. Linked by the rapid viewer; **required** by a third-party viewer (it fetches the document itself).                                                    |
| `title`                                | `'<app name> API'`    | Page title (also handed to the core/layout).                                                                                                                                   |
| `layout`                               | the app's `ui.layout` | The layout for this page; `false` renders straight into the core.                                                                                                              |
| `render`                               | the default page      | `(doc, view, opts) => Html` — compose your own body from the parts (rapid viewer only).                                                                                        |
| `tryIt`                                | `false`               | `true` renders the credential box and try-it forms; `{ login: { path, fields? } }` adds a sign-in form posting JSON to `path` (`fields` defaults to `identifier`, `password`). |
| `expose`                               | `'DEVELOPMENT'`       | As `openapi()`.                                                                                                                                                                |
| `filter`                               | none                  | As `openapi()` — the page lists only the operations the viewer may call.                                                                                                       |
| `guards`                               | none                  | Route middleware run before the page — an `authorize()` for a production reference.                                                                                            |
| `access`                               | none                  | The page route's `access` string, judged by `app.auth()` and listed by the `rapid access` audit. Declared only in the modes `expose` serves; elsewhere the page stays a 404.   |
| `info` · `servers` · `securitySchemes` | as `openapi()`        | The page builds the document itself, so give it the same options you gave `openapi()` (a shared constant keeps them in step).                                                  |

What the default page renders, top to bottom: the title, version, a link to
the JSON and the API versions; the credential box (when `tryIt` is on); a
two-column reference — a navigation of tag groups → tags → operations, and
each operation with its method badge, path, version and `deprecated`
badges, its security requirements (`public` for `security: []`), parameters
table, request body, responses with schema tables (`$ref`s link to the
schema section), and the try-it form; then every `components.schemas` entry
with an anchor. The stylesheet is inline and `docs-`-prefixed, so it neither
needs nor disturbs your own CSS.

### The credential box and "Try it"

`tryIt` turns the reference into a client. rapid serves one script of its
own at `/__rapid/docs.js` — same ETag/`no-cache`/`nosniff` treatment as the
UI runtime, no CDN, so a `script-src 'self'` policy is enough.

- **One control per declared scheme.** An `http` bearer scheme (and any
  non-basic scheme) gets a token field; `basic` gets user + password;
  `apiKey` gets a field for the header, query parameter or cookie it names;
  `oauth2` and `openIdConnect` get a token field with a link to the provider
  (the redirect dance is the provider's UI, not the reference's).
- **Values live in the tab's `sessionStorage`** under `rapid.docs.credentials`
  — gone when the tab closes, never sent anywhere but this origin.
- **A try-it request applies them by type**: `Authorization: Bearer <token>`
  (or the scheme's own word), `Authorization: Basic …`, the header or query
  key; a cookie key is the browser's to send. Only the schemes the operation
  lists in `security` are applied: all of them when it declares none, and
  none when it declares `security: []`, which marks it public. The
  `csrf` cookie is echoed as `x-csrf-token` like the UI runtime does, so a
  `csrf()`-protected POST works from the page.
- **The sign-in form** (`tryIt: { login: { path, fields } }`) POSTs
  `{ [identifier]: …, [password]: … }` as JSON to `path` and reads `token`
  from the reply, filling every bearer-shaped control. A `pactAuth` `login()`
  route answers exactly that shape and also sets the session cookie, so
  cookie-authenticated routes work too — see
  [Authentication & authorization](./Rapid-Auth.md).
- **`window.rapid.docs`** — `setCredential(name, value)` and `credentials()`
  — is the hook a custom box uses; every change fires a
  `rapid:docs:credentials` event on `document`.

Path parameters are filled from the form (`{id}` in the path), query and
header parameters go where they belong, a body is sent as JSON, and the
result panel shows status, headers and the (pretty-printed) body.

## Making it yours

### 1. Branding — the page is one of your pages

The rapid viewer renders inside whatever `ui.core` and `ui.layout` the app
configured, with the title passed to both tiers — the nav, fonts and footer
your other pages have, the reference has too, with no option set. A page
whose chrome should differ takes its own `layout`, or `layout: false` to
render straight into the core; with no core configured at all the page is
emitted as a complete document.

```ts
import { Application } from '@tundralibs/rapid';
import { docs } from '@tundralibs/rapid/endpoints';
import { html, htmlDocument, template } from '@tundralibs/rapid/ui';

const Core = template<{ body: unknown; title?: string }>((d) =>
  htmlDocument({
    title: d.title,
    head: html`<link rel="stylesheet" href="/brand.css">`,
    body: html`
      <header class="brand">Shop</header>
      <main>${d.body}</main>
    `,
  })
);

const app = await Application.initialize({
  name: 'shop',
  ui: { core: Core },
});
docs(app, { title: 'Shop API reference', layout: false, tryIt: true });
```

### 2. Composition — build the body from the parts

`render` replaces the page body and receives the assembled document, the
view bag and the part options (`tryIt`, `login`) so the parts you keep stay
wired. Everything the default page uses is exported:

| Part                                           | Renders                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------- |
| `DocsAuth(doc, opts)`                          | The credential box (+ sign-in form when `opts.login` is set).     |
| `DocsReference(doc, opts)`                     | The navigation and every operation, grouped by tag.               |
| `DocsOperation(path, method, operation, opts)` | One operation — for a hand-picked subset or a different grouping. |
| `DocsSchemas(doc)`                             | `components.schemas` with anchors.                                |

```ts
import { Application } from '@tundralibs/rapid';
import {
  docs,
  DocsAuth,
  DocsOperation,
  DocsReference,
  DocsSchemas,
} from '@tundralibs/rapid/endpoints';
import { html } from '@tundralibs/rapid/ui';

const app = await Application.initialize({ name: 'shop' });

docs(app, {
  tryIt: { login: { path: '/login', fields: ['email', 'password'] } },
  render: (doc, view, opts) =>
    html`
      <aside class="intro">
        <h1>${doc.info?.title}</h1>
        <p>Signed in as ${view.query.as ?? 'nobody'} — request ${view
          .requestId}</p>
        ${DocsAuth(doc, opts)}
        <!-- your own control, wired through the same store -->
        <label>Tenant <input id="tenant" placeholder="acme"></label>
      </aside>
      <h2>Start here</h2>
      ${DocsOperation('/orders', 'get', doc.paths['/orders']?.get ?? {}, opts)}
      ${DocsReference(doc, opts)}
      ${DocsSchemas(doc)}
      <script>
        document.getElementById('tenant').addEventListener('change', (e) =>
          rapid.docs.setCredential('tenantKey', e.target.value));
      </script>
    `,
});
```

The inline `<script>` above is your page's, so it needs whatever your CSP
allows (a `secureHeaders({ contentSecurityPolicy })` without
`'unsafe-inline'` blocks it — put the handler in a file under
`server.static` instead). A custom control that
stores under a declared scheme's name (`tenantKey` above, declared as an
`apiKey`) is applied to try-it requests exactly like the generated one.

### Third-party viewers

```ts
import { Application } from '@tundralibs/rapid';
import { docs, openapi } from '@tundralibs/rapid/endpoints';

const app = await Application.initialize({ name: 'shop' });
app.get('/openapi.json', openapi());
docs(app, { viewer: 'scalar', spec: '/openapi.json' });
docs(app, { path: '/redoc', viewer: 'redoc', spec: '/openapi.json' });
docs(app, { path: '/swagger', viewer: 'swagger', spec: '/openapi.json' });
```

Each named viewer is a pinned jsDelivr build with its SRI `integrity` hash
baked in, loaded with `crossorigin="anonymous"`; the shell is still rendered
inside your core/layout. `spec` is required (the viewer fetches the JSON
itself, so mount `openapi()` with the same `expose`). To pin a different
version or self-host, pass the object form —
`viewer: { kind: 'scalar', script: { src, integrity }, style? }` — an empty
`integrity` is refused. `render` and `tryIt` are the rapid viewer's; the
third-party viewers bring their own. Your CSP must allow the script host
(`script-src 'self' https://cdn.jsdelivr.net`, plus `style-src` for Swagger's
stylesheet) — with `secureHeaders()`, extend its `contentSecurityPolicy`.

## Pitfalls

- **Two documents, one set of options.** `openapi()` and `docs()` each
  assemble the document; give both the same `info` / `servers` /
  `securitySchemes` or the page and the JSON disagree.
- **`expose` is per mount.** A PRODUCTION reference needs `expose: 'ALL'` (or
  `'PRODUCTION'`) on `docs()` _and_ on the `openapi()` a third-party viewer
  fetches — and an `access` string if the inventory is not public:
  `docs(app, { access: 'signed-in' })`, and on the JSON route
  `app.get('/openapi.json', { access: 'signed-in' }, openapi())`. Unlike
  `guards`, an `access` string shows in the `rapid access` audit.
- **The document knows nothing about your middleware.** An
  `authorize()`-guarded route without `security` on its declaration documents
  no requirement. Declare it.
- **Try-it is same-origin.** The rapid viewer's forms call the page's own
  origin and never read `servers`. When the app has `server.api.prefix`,
  each form calls the prefix plus the documented path (`/api/guides`),
  which is the api surface. An api surface on another host or port, such
  as one reached only through `server.api.hosts`, is another origin, so
  try-it cannot call it. Scalar and Swagger UI send
  requests to the document's `servers` instead: give `openapi()`
  `servers: [{ url: '/api' }]` for them, which also becomes the default
  `baseURL` of a `rapid sdk` client.
- **Cookie API keys cannot be typed in.** The browser sends the cookie it
  has; the control exists to show what is expected. Sign in through the login
  form (or the app) to get it set.
- **A route registered after `docs()`** is still documented — the document is
  assembled on the first request per version and cached, not at mount. A
  route registered after the _first request_ is not (register everything
  before `start()`).

---

## A typed client (`rapid sdk`)

`rapid sdk ./main.ts --out ./sdk --name Shop` reads the same document and
writes a client built on [`@tundralibs/restler`](../../restler/README.md).
The entry exports the application as `default` or `app`, as for
`rapid access`; the app is read, never started.

A client speaks one api version: `--api-version v2`, else the app's
`server.versioning.default`. Its methods and schemas are the routes the
server picks for that version: its own, else the unversioned one. A route only
another version declares, the default included, has no method. With `--api-version`, every call asks
for the version the way the app reads it: its version header, `Accept`, or a
`/v2` path prefix. Without it nothing is sent. An app with versioned routes
and no default needs the flag.

| File         | Holds                                                                                |
| ------------ | ------------------------------------------------------------------------------------ |
| `Shop.ts`    | The client class: one method per operation, named from its `operationId`.            |
| `schemas.ts` | A type and a guardian schema for each request body, query, headers and reply.        |
| `errors.ts`  | `ShopError` and its codes: rapid's own (`RAPID_NOT_FOUND`, …) plus the client's six. |
| `mod.ts`     | The barrel.                                                                          |

A method takes the path parameters in path order, then `body`, then
`query`, then `headers`:

```ts ignore
import { Shop, ShopError } from './sdk/mod.ts';

const shop = new Shop({ baseURL: 'https://shop.example' });

const order = await shop.ordersFind('6f1c2f6e-8a57-4a39-9d1b-3f6a0c9a2b11');
const page = await shop.ordersList({ status: 'open', page: 2 });
try {
  await shop.ordersCreate({ sku: 'A-1', quantity: 0 });
} catch (error) {
  if (error instanceof ShopError && error.code === 'REQUEST_INVALID') {
    // rejected by the client's own schema; nothing was sent
  }
}
```

- **Arguments are validated before the request** with the schemas the
  routes declare; a failure throws `REQUEST_INVALID` and nothing is sent.
  A reply that breaks the route's declared `response` throws
  `RESPONSE_INVALID`.
- **An error reply throws `ShopError`** with the envelope's `code`; `status`,
  `details` and `requestId` are read with `getContextValue()`. A code the
  document does not list becomes `UNKNOWN_ERROR` and keeps the server's
  under `originalCode`. `TIMEOUT`, `NETWORK_ERROR` and `RATE_LIMITED` cover
  the transport; `transient` says whether a retry can help.
- **`auth` carries the schemes the routes require.** Each scheme a route
  names in `security` is looked up in the `securitySchemes` given to the
  app's mounted `openapi()` or `docs()`: an http bearer, `oauth2` or
  `openIdConnect` scheme accepts `{ type: 'BEARER', token }`, http basic
  accepts `{ type: 'BASIC', username, password }`, and each `apiKey` scheme
  adds a field of its own name to `{ type: 'CUSTOM', … }`, sent in the
  header, query parameter or cookie the scheme declares (a browser will not
  send the cookie). Getting and refreshing a token is yours. A scheme that
  is not declared, or another http scheme, is reported and left out. With no
  `security` on any route the option is RESTler's own `auth`. A route that
  declares `security: []` is public and is called without the credential; a
  route that declares nothing still gets it.
- **`baseURL` defaults to the first declared server.** The `servers` given
  to `openapi()` or `docs()` are exported as `SHOP_SERVERS`, and
  `new Shop()` calls the first; any other `baseURL` is still accepted. With
  `--strict-servers` the constructor throws restler's `RESTlerConfigError`
  for a `baseURL` outside the list. With no `servers`, `baseURL` is
  required, and the flag is refused.
- **A schema is declared once.** One that several routes use is declared
  under the first route's name and aliased for the others; one that carries
  a title, `User.describe({ title: 'User' })`, is declared as `User` and
  `UserSchema`. An object that is exactly another declared object with keys
  left out, made optional or added is written as guardian's `omit` / `pick`,
  `partial` or `extend` on it; anything short of exact is written out.
- **What a schema cannot say stays `unknown`.** A route with no `response`
  returns `unknown`; a `payload()` or `query()` bound to a plain function
  gives the generator nothing to read. Transforms and custom refinements are
  not carried over, so a generated schema can be looser than the server's,
  never stricter.
- **A `header()` bind is a key of the `headers` argument**, an optional
  string under the header's own name:
  `shop.ordersList({}, { 'x-tenant': 'acme' })`. The two paging request
  headers are left out; `page` and `limit` in `query` ask for the same.
- **A collection returns `{ items, paging }`.** A route marked
  `paging: true` answers with its array as `items` and
  `paging: { page, size, total? }` read from the paging reply headers;
  `paging` is `undefined` when the reply carries none, and `total` is
  absent when the handler did not count.
- **Not generated:** socket commands, and
  operations that answer HTML only (listed as skipped). The client imports
  `@tundralibs/restler`, `@tundralibs/guardian` and `@tundralibs/utils`; add
  them to the project that uses it. The output is unformatted: run your
  formatter over it.

---

[← Back to rAPId](../README.md)
