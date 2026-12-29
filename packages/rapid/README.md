# rAPId

A cross-runtime API framework for Deno, Bun, Node.js and Cloudflare Workers.
One application object registers HTTP routes and WebSocket (RPC) commands and
runs them through a single middleware/context cycle. It is the transport only:
where business code, scheduled work and events live is the app's own choice
(use `@tundralibs/modulator` for a standalone module and typed-event layer, and
`@tundralibs/cronus` for scheduled jobs).
Observability is built in: structured logging
(`@tundralibs/slogger`) is always on with per-request correlation,
distributed tracing (`@tundralibs/tracer`) and metrics (`@tundralibs/metro-man`)
are opt-in, and the transport layer is an adapter so the same app serves from a
listening server (`app.start()`) or a fetch handler (`app.fetch(request)`).

![Deno](https://img.shields.io/badge/Deno-000000?logo=deno)
![Bun](https://img.shields.io/badge/Bun-f9f1e1?logo=bun)
![Node.js](https://img.shields.io/badge/Node.js-339933?logo=node.js&logoColor=white)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)

> Pre-1.0. The API described here is real and verified against source; minor
> releases may still move it. An app that used rapid's own modules, decorators
> or jobs: see [the migration guide](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Migration).

## Installation

The fastest way in is the CLI — it scaffolds a whole runnable app (`main.ts`,
`configs/Application.yaml`, both `deno.json` and `package.json`, and the
project's AI guide) in one step, adding `@tundralibs/rapid` itself as part of
the scaffold:

```bash
deno run -A jsr:@tundralibs/rapid/cli init my-api --norm --ui
```

See [CLI](#cli) below for every command and flag. To add rapid to an
**existing** project instead:

**Deno:**

```bash
deno add @tundralibs/rapid
```

**Bun:**

```bash
bunx jsr add @tundralibs/rapid
```

**Node.js:**

```bash
npx jsr add @tundralibs/rapid
```

## CLI

| Command                                                                                                             | Does                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `init [name] [--norm] [--ui] [--with bootstrap\|pico] [--modulator] [--docker] [--runtime deno\|bun\|node] [--yes]` | Scaffold a project (interactive unless `--yes`).                                                                                                                             |
| `upgrade [--dir .]`                                                                                                 | In a rapid project, bump every `@tundralibs/*` dependency (on Deno, to the latest release that is a day old: Deno installs none younger) and refresh the generated AI guide. |
| `routes <entry.ts> [--json]`                                                                                        | List every route: verb, path, version, surface and access.                                                                                                                   |
| `health [url] [--path /healthz]`                                                                                    | Hit a running app's health path (the URL's own, else `/healthz`); exit 0 on 2xx.                                                                                             |
| `access <entry.ts> [--fail-on-undeclared] [--json]`                                                                 | List every route and socket command with its `access` string; undeclared = public. `--fail-on-undeclared` exits 1 for CI.                                                    |
| `sdk <entry.ts> [--out ./sdk] [--name ClientName] [--strict-servers] [--api-version v2]`                            | Write a typed client for the app's HTTP API ([guide](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-OpenAPI#a-typed-client-rapid-sdk)).                                 |

Every command prints its own usage for `--help` or `-h`. `init` exits 1 when
stdin closes before it has an answer it needs.

`init` has **no runtime prompt** — both `deno.json` and `package.json` are
always written (every package in this monorepo ships both), so the scaffold
runs on Deno, Bun, or Node unmodified. It has no CI workflow. Node must be 22.18 or later in the 22 line, or 24.2 or
later, because the entry file starts the app under `import.meta.main`. The `deno.json` sets `"nodeModulesDir": "none"`:
Deno resolves npm packages from its own cache and never writes
`node_modules`, which stays with `npm install` or `bun install`.
Every project gets `main.test.ts`, a test of its home route that the three
runtimes' test commands run.
`--ui` scaffolds the three-tier UI starter (core + layout + a templated page on
`server.static`), and `--with bootstrap|pico` adds a self-hosted CSS
framework under `public/vendor/`; `--yes` accepts every default
non-interactively. A `.gitignore` is written; `git init` is left to you.

`--norm` adds a schema design file, `norm.design.json`, the `norm` models that
`norm generate` writes from it (`models/`), and a dialect-agnostic `db.ts` —
the dialect itself is DATA, not code: it lives in `configs/Norm.yaml` (every dialect norm supports is shown there, one active
at a time) next to `configs/Application.yaml`, loaded the same way. `db.ts`
never changes when you switch dialects. The `db:design` task edits the design
file in a browser and `db:generate` writes the models again. It refuses to
replace a model you edited or reformatted.

`--modulator` adds a `@tundralibs/modulator` module (`modules/Items.ts`) and
the routes that serve it (`routes/items.ts`). `main.ts` maps its errors with
`app.mapError()` and waits for its events in `app.onStop()`. For several apps
over one `core/`, use `@tundralibs/modulator/cli` instead.

`--docker` writes a `Dockerfile` and a `.dockerignore`, for Deno unless
`--runtime` names `bun` or `node`. It builds on `tundrasoft/deno`,
`tundrasoft/bun` or `tundrasoft/node`, which run the app as the user `tundra`
and start it again if it crashes. It sets `APP_HOST` to `0.0.0.0`, which
`configs/Application.yaml` reads as `server.hostname`. Outside the image the
app listens on `localhost`.

Every scaffold also writes the project's AI guide: one entry point,
`AGENTS.md` (with a checklist of what rapid already provides, for agents
that read only that file), `.github/copilot-instructions.md` pointing at
it, and the generated reference files — `rapid.agent.md`
and `rapid-pact.agent.md` always, plus
`rapid-ui.agent.md` / `norm.agent.md` for the layers you chose.
`CLAUDE.md` `@`-imports `AGENTS.md` and every one of those files, so
Claude Code loads them all rather than a link it may not follow. The guide is rendered for _this_
project and _this_ rapid version: its layout, the context API, the middleware catalog and the error registry (generated
from the code), doc links pinned to the installed version, rapid's actual API
(the `:id:` route grammar, the `{ content }` reply, `validated()`,
`client()`), the org coding conventions fitted to an app, and the
verified shape of each `@tundralibs/*` package an agent may reach for
(guardian, norm, oql, pact, cacher, id, crypt, restler, utils, slogger, …). If
you chose `--norm`, that guide also carries a **real merge** of norm's own AI
guide (schema, hooks, querying, transactions, scoping, encryption, caching,
events, errors) — not a shorter summary.

## Quick start

`Application.initialize()` is the **only** way to make an app — the constructor
is private, so an app is always built the same way and can never silently skip
its config. It's async (config loading is), and takes either plain options or a
config directory. Register a couple of routes and start the listener:

```ts
import { Guardian } from '@tundralibs/guardian'; // also: deno add @tundralibs/guardian
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'hello' });

// A handler either RETURNS the response payload or sets `ctx.response`.
// `response` says what the route answers with.
app.get(
  '/',
  { response: Guardian.object({ message: Guardian.string() }) },
  () => ({ content: { message: 'hello world' } }),
);
app.get(
  '/users/:id:',
  { response: Guardian.object({ id: Guardian.string() }) },
  (ctx) => ({ content: { id: ctx.params.id ?? '' } }),
);

await app.start();
console.log(`listening on ${app.address}`);
```

> **Every route that answers data must declare its `response`.** A route
> without one stops the boot in DEVELOPMENT, with every such route named;
> PRODUCTION logs the same list once as a warning and serves. See
> [Declaring the response](#declaring-the-response).

Passing plain options is the **programmatic** shape (tests, scripts, Cloudflare
Workers) — nothing is read from disk. In production, hand `initialize` a
**config directory** instead: the set named `Application`
(`Application.yaml`/`.json`/…) becomes the application options, and every other
set (a database config, your own settings) stays readable via `app.config`.

Where there is no directory to read (Workers has no filesystem), pass those
other sets inline as `config`. They are used as given: set names are not
lowercased and `${VAR}` is not interpolated. A config directory refuses an
inline `config`.

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({
  name: 'edge-api',
  config: { database: { host: 'db.example.com', port: 5432 } },
});
app.config.get<string>('database.host'); // also ctx.app.config in a handler
```

A key that is not an application option, such as a misspelt
`server.maxBodysize`, stops the boot in DEVELOPMENT with every such key
named. PRODUCTION logs the same list once as a warning and serves.

Given `configs/Application.yaml`:

```yaml
name: my-api
mode: PRODUCTION
server:
  port: 8008
  hostname: 0.0.0.0
  # ${VAR} references are interpolated from the environment / .env
  tls: # file paths (certFile/keyFile) or inline PEM (cert/key) — always both
    certFile: ${TLS_CERT_FILE}
    keyFile: ${TLS_KEY_FILE}
shutdownTimeout: 10 # seconds
```

```ts
import { Application } from '@tundralibs/rapid';

// String form: load ./configs, with .env interpolation on by default.
const app = await Application.initialize('./configs');
app.config.get<string>('database.host'); // any other set, as loaded
await app.start();
```

The object form takes finer control — a different env source and a different
application file name:

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({
  path: './configs',
  env: './deploy/prod', // true | false | a directory holding .env, or a path ENDING in .env — omit for NO substitution (the string form implies true)
  applicationSet: 'Api', // read Api.yaml instead of Application.yaml
});
await app.start();
```

Either shape yields the same `Application`, so everything below applies whether
you passed options or loaded from config.

`name` is required (it is also the logging `appName`, max 30 chars). Common
options: `mode` (`'DEVELOPMENT'` | `'PRODUCTION'`, default `'PRODUCTION'` —
controls error disclosure and log level), `server`, `uploads`, `logger`,
`tracer`, `stateMode`, and `shutdownTimeout`.

## Routing

Paths are [`@tundralibs/radrouter`](https://jsr.io/@tundralibs/radrouter)-native:
route parameters are **colon-wrapped** (`/users/:id:`, not express-style
`:id`). The five verb helpers (`get`/`post`/`put`/`patch`/`delete`) and the
generic `route(method, path, ...)` all take an optional chain of route-scoped
middleware followed by the handler last.

### Declaring the response

**`response` is required on every route that answers data.** It is what
the OpenAPI document shows, what a generated client (`rapid sdk`) types
its methods from, and what DEVELOPMENT checks each success reply against
(`RAPID_RESPONSE_INVALID`, a 500, when the reply does not match). It
goes in the route's options.

A JSON reply declares a schema. A
[`@tundralibs/guardian`](https://jsr.io/@tundralibs/guardian) schema works
as it is; rapid itself does not depend on guardian. A reply that is not
JSON names its kind instead:

| `response`   | The route answers with               | Documented as                     |
| ------------ | ------------------------------------ | --------------------------------- |
| a schema     | JSON of that shape                   | `200`, `application/json`         |
| `'none'`     | no body (`status: 204`, or no reply) | `204`                             |
| `'text'`     | a string                             | `200`, `text/plain`               |
| `'bytes'`    | a `Uint8Array`                       | `200`, `application/octet-stream` |
| `'stream'`   | a stream body                        | the same, marked `x-stream`       |
| `'redirect'` | the `redirect` reply key             | `3XX` with a `location` header    |

`{ body, status?, type? }` names the success status and the media type as
well. `body` is a schema, `'text'`, `'bytes'` or `'stream'`; `status` is a
2xx that carries a body (a 204 is `'none'`); `type` is a `type/subtype`
that replaces the default media type. Both are documentation: the handler
still sends the status and the `content-type`. A non-2xx status or a
malformed media type is a `RAPID_CONFIG` at registration.

```ts
import { Guardian } from '@tundralibs/guardian'; // also: deno add @tundralibs/guardian
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'files' });
const Order = Guardian.object({ id: Guardian.string() });

app.post('/orders', { response: { status: 201, body: Order } }, () => ({
  status: 201,
  content: { id: 'o-1' },
}));
app.get(
  '/report.csv',
  { response: { type: 'text/csv', body: 'text' } },
  () => ({
    content: 'id,total\n1,40\n',
    headers: { 'content-type': 'text/csv' },
  }),
);
app.delete('/cache', { response: 'none' }, () => {});
// An escape hatch: JSON whose shape is not described. Nothing is checked
// and a generated client types it `unknown`.
app.get('/debug', { response: Guardian.unknown() }, () => ({
  content: { anything: true },
}));
```

`Guardian.object()` (any object) and `Guardian.unknown()` (anything)
satisfy the requirement without describing the reply. Use them sparingly:
only a real schema gives you the reply check and typed client methods.

Not asked of a `uiOnly` route, a page (`prefer: 'html'`) on an app with no
api surface, or rapid's own endpoints (`health()`, `ready()`, `metrics()`,
`openapi()`, `docs()`, the pact `login()` family). To turn the requirement
off for the whole app, set `server.requireResponse: false`. The shorter
samples in this README and the guides leave `response` out; in an app each
of those routes needs one.

### Versioning

API versioning is a dimension separate from the path. Configure how the inbound
version is resolved on `server.versioning`, then tag routes with a `version`:

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({
  name: 'api',
  server: {
    // mode: 'header' | 'accept' | 'path'
    versioning: { mode: 'header', identifier: 'x-api-version', default: 'v1' },
  },
});

// A request with no version header resolves to the `default` (v1).
app.route('GET', '/report', () => ({ content: { shape: 'v1' } }));
// Same path, explicit version slot — matched only for v2.
app.route('GET', '/report', { version: 'v2' }, () => ({
  content: { shape: 'v2', _new: true },
}));
```

`mode: 'header'` reads the `identifier` header; `'accept'` matches an
`application/vnd.<identifier>.<version>+…` media type; `'path'` treats
`identifier` as a capture regex over a leading path segment (stripped before
routing). `app.group(prefix, { version: 'v2' })` sets the
slot for several routes.

### Route cache

A GET route declares how long its **data reply** may be reused, and the app
binds the store once — rapid builds the keys, the store holds the values:

```ts
import { Application, memoryStore } from '@tundralibs/rapid';
import { query } from '@tundralibs/rapid/binders';

const app = await Application.initialize({ name: 'api' });
app.cache(memoryStore()); // one process; bind @tundralibs/cacher for a shared one

app.get(
  '/orgs/:code:/stats',
  { cache: { seconds: 30, key: [query()] } },
  (ctx) => ({ content: { code: ctx.params.code, total: 3 } }),
);
app.post('/orgs/:code:/people', async (ctx) => {
  await app.invalidateCache('GET /orgs/:code:/stats'); // every code, every key
  return { status: 201, content: { ok: true } };
});
```

`invalidateCache()` takes the method and the path as registered. A name no
route with `cache` has is a throw in DEVELOPMENT, one warning per name in
PRODUCTION. A run of the handler that started before the call is not stored
and later requests do not wait for it; that holds within one process.

The key is route · version · surface · every path param, extended (never
replaced) by the `key` binders — `query()`, `paging()`, `header()`,
`cookie()`, `auth()`, `config()`. The lookup runs **after** `access`, so a
denied caller never reaches the store and the policy's answer is not in the
key; only a 2xx data reply is stored, with its headers, and never one that
sets a cookie, whether through `cookies`, `ctx.setCookie()` or a `set-cookie`
header. A reply whose handler read the error in `ctx.authFailed` is not stored
either, so an auth outage is never replayed once auth is back; a handler that
does not read it is cached as usual. Each request still renders its own
representation. A route whose
binders read a channel the key does not carry fails at registration, and a
handler that does so at run time — through `ctx.url` and `ctx.request` too — is served uncached (a
warning; a throw in DEVELOPMENT). A header or a cookie is covered by name:
`header('accept-language')` in the key does not cover a read of
`authorization`. Reading the session reads its cookie, so put `cookie('sid')` in the key.
The same goes for a `ctx.state` key this
request's middleware set, such as a tenant or the rows it loaded: put
`state('key')` in the key. A value already in the app's default state is
shared, not per request, and needs no key. Writing inside one, as in
`ctx.state.user.id = …`, makes it per request like any other key, and a
request that changed what a stored reply was built from never gets that reply.
Under `SHARE` and `PROTOTYPE`, and for a value `CLONE` cannot copy, such a
write changes the default itself: there is no warning, and each lookup compares
the content instead, so keep large data out of what a cached route reads
there. A `ctx.memo()` value loaded before the
handler ran, by a middleware or the page around a tile, keeps the reply out of
the store, with one warning per route: load it in the handler. A composed tile
inherits its route's cache, keyed by the route, so the page and a direct visit
share one entry. Requests that miss the same key at the same moment, in one process,
share one run of the handler; a reply that is not stored is shared with no
one. With metrics on, `rapid_cache_total{action,result}`
counts each request through a cache as `hit`, `miss` or `uncached`. In
DEVELOPMENT only, a cached route's HTTP reply says the same in a `rapid-cache`
header; PRODUCTION never sends it, as it tells any client what is cached.
`rapid access` lists every cached route's policy; OpenAPI carries
`x-cache`. A store bound to nothing a route needs is fine; a route with
`cache` and no `app.cache()` is `RAPID_CACHE_UNBOUND` at boot.

```ts
import { Cacher } from '@tundralibs/cacher'; // deno add @tundralibs/cacher
import type { Application } from '@tundralibs/rapid';

declare const app: Application;

const cacher = Cacher.create('replies', 'redis://cache.internal:6379/0');
app.cache({
  read: (key) => cacher.get(key),
  write: (key, value, seconds) => cacher.set(key, value, { expiry: seconds }),
  // cacher cannot delete by prefix: dropping one route's entries drops them all.
  invalidate: (target) =>
    typeof target === 'string' ? cacher.delete(target) : cacher.clear(),
});
```

## Middleware

`app.use(...)` registers **universal** middleware — the outer onion, in order,
on every transport's invocation cycle (HTTP requests and socket frames
alike). Narrow to a transport inside the middleware via `ctx.type`, or
use the scope helpers. Route- and command-scoped middleware are passed inline
before the handler; `app.group(prefix, ...middleware)` puts them before every
route of a group.

```ts
import { Application } from '@tundralibs/rapid';
import { cors, secureHeaders } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'api' });

app.use(secureHeaders(), cors());
```

The correlation id, the response time and the access log are the core's,
not middleware: every HTTP response carries `x-request-id` (a validated
inbound value is adopted, else one is minted) and `x-response-time` —
rename or extend them under the `headers` option — and every invocation
(request, socket frame) writes one access line through the
app's slogger — `GET /users 200 12ms` on a console, with `status`, `ms`,
`matched`, `surface` and the error `code` as structured fields for
logfmt/JSON handlers — level by outcome. Tune or silence it under `logger.access`
(`enabled`, `skip` paths, a `slow` threshold in seconds, opt-in `client`
fields).

Shipped middleware factories (all exported from the root and from
`@tundralibs/rapid/middlewares`): `cors`, `secureHeaders`, `compress`, `etag`,
`csrf`, `session`, `rateLimit`, `idempotency`, and `timeout`;
`pactAuth` lives on its own subpath, `@tundralibs/rapid/middlewares/pact`.
Every option, default, unit and pitfall is in the
[middleware catalog](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Middleware). Static file serving is CONFIG, not a
middleware — `server.static` maps URL prefixes to directories, served
framework-side on route miss (routes always win; `secureHeaders`/`cors`/
logging always apply; traversal/symlink-guarded, weak-ETag 304s, byte
ranges, and `immutable` fingerprinted URLs included). A file response
carries no `csrf()` cookie, so a CDN can cache it; a catch-all route shadows
the mounts under its prefix, so keep mount prefixes out of it.
`idempotency({ scope })`
makes client retries safe: a request bearing an `idempotency-key` header
executes once — a retry replays the first attempt's stored reply
(`idempotency-replayed: true`), a concurrent duplicate is a 409, and
thrown/streamed attempts are never recorded, so those retries re-execute.
`scope` is required and keys replays per caller identity (session id, auth
subject); `scope: false` explicitly opts into a shared key space (e.g. a
webhook receiver keyed by the provider's event id). Note the stateful
middlewares (`session`, `rateLimit`, `idempotency`) default to a
per-process in-memory store — correct on one replica, invisible across
replicas: hand each factory its persistence `hooks` (pact-style, one
purpose per hook — `session`'s `getSession`/`saveSession`/`deleteSession`,
`rateLimit`'s atomic `increment`, `idempotency`'s set-if-absent `claim`)
over redis/cacher the moment you scale out, and bound that store yourself
(of the bundled defaults, `rateLimit` caps distinct keys at `maxKeys` and
`idempotency` at `maxRecords`; `session` caps live sessions at
`maxSessions`). All three over one cacher:
[docs/Rapid-Middleware.md](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Middleware#a-shared-store-with-cacher).

How the onion runs — `next()`'s contract, short-circuiting, post-processing,
which headers survive an error, and how to write your own factory — is the
first section of the [middleware catalog](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Middleware).
Scope helpers turn a transport-specific middleware into a universal one:
`onlyHTTP` / `onlySOCKET` run it only on that transport (a no-op
elsewhere), while `guardHTTP` / `guardSOCKET` run it there and
**block** the other transport (fail-closed — the right choice for auth):

```ts
import { Application } from '@tundralibs/rapid';
import { guardHTTP, timeout } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'api' });
app.use(guardHTTP(timeout(5))); // seconds
```

## Organising routes

A file of routes is a function that takes the app and what the routes need.
`app.group()` shares a prefix, options and middleware; `bind` hands the
handler its arguments, read and validated, in place of the context:

```ts
import { Application } from '@tundralibs/rapid';
import { param } from '@tundralibs/rapid/binders';

type Store = { find(id: string): { id: string } };

function users(app: Application, store: Store): void {
  app.group('/users', { openapi: { tags: ['Users'] } }).get(
    '/:id:',
    { bind: [param('id')], openapi: { operationId: 'findUser' } },
    (id) => ({ content: store.find(id) }),
  );
}

const app = await Application.initialize({ name: 'demo' });
users(app, { find: (id) => ({ id }) });
```

The binders are `param`, `query`, `payload`, `paging`, `header`, `cookie`,
`auth`, `session`, `connection`, `config`, `state`, `surface` and
`clientAddress`, from `@tundralibs/rapid/binders`; the root re-exports them too,
except `session`, which is the middleware there. A path and a group's prefix
both accept a LIST, and the two multiply: `app.group(['', '/:orgCode:'])`
serves every route both unscoped and tenant-scoped. See the
[routes guide](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Routes).

**OpenAPI comes from the same declarations.** A route's `openapi` option takes
`{ summary, description, tags, operationId, security, paging }`, and a group's
is what its routes start from. A schema **object** in a binder,
`payload(UserSchema)`, validates _and_ documents; `payload(Schema.parse)`
validates only. `response` documents the reply, and DEVELOPMENT checks it when
the schema can `parse` (see [Declaring the response](#declaring-the-response)).
`security: ['bearerAuth']` emits the requirement (the scheme is declared for
you); `[]` marks a route deliberately public.

## Dependency injection

Each `Application` owns `app.container` — a child of the global
[`@tundralibs/doctor`](https://jsr.io/@tundralibs/doctor) `Doctor`. It reads the
global's registrations but holds its own instances, so two apps in one process
never share an instance. An `inject()` inside a handler resolves against
**this** app's container — even after an `await`, because the container rides the
request's async context. `stock()` an override to scope a fake or a per-app
implementation to one app alone:

```ts
// also: deno add @tundralibs/doctor
import { Application } from '@tundralibs/rapid';
import { inject, label } from '@tundralibs/doctor';

const Clock = label<{ now(): string }>('Clock');

const app = await Application.initialize({ name: 'di-demo' });
app.container.stock(Clock, { now: () => new Date().toISOString() });

// Resolves against app.container, not the process-wide Doctor.
app.get('/time', () => ({ content: { at: inject(Clock).now() } }));
```

A class registered as `@Vial` is dispensed from the container too: one
instance per app, read-through to the global registration.

## Validation

A bound validator (`bind: [payload(schema.parse)]`) that **throws** turns the
request into a **400** — but only if rapid can tell the throw is a _validation_
failure, not a server bug. The rule, in order of precedence:

1. **You throw a `RapidError` yourself** → used verbatim (full control over code
   / status / detail). Disclosure is by `mode`: in PRODUCTION every 500
   collapses to `Internal server error` and any 5xx drops its `details`, but
   a **4xx keeps its `message` and `details`** — they describe the client's
   own request and are public by design, so write them as client-facing text.
2. **A `@tundralibs/guardian` failure** → **automatic 400** (`RAPID_VALIDATION_FAILED`,
   with a client-safe message per failing field). Guardian is this repo's
   validator, recognized structurally — no wrapper, no import needed.
3. **Any other throw** (zod, a hand-written `parse`, …) → an opaque **500** by
   default. Wrap the validator in **`validated()`** to opt its throws into a 400:

```ts ignore
import { validated } from '@tundralibs/rapid';
import { payload } from '@tundralibs/rapid/binders';
import { z } from 'zod'; // any validator with a .parse

const Body = z.object({ email: z.string().email() });

// guardian: no wrapper needed — a failure is already a 400.
// zod / custom: wrap in validated() or an unexpected throw is a 500.
app.post('/users', { bind: [payload(validated(Body))] }, (body) => ({
  content: body,
}));
```

> The asymmetry is deliberate: guardian is first-class, everything else is
> explicit. If you validate **server-side** data with guardian and a failure
> should _not_ be a client 400, catch it and throw your own error.

## Streaming responses

A handler's `content` can be a string, a plain object (serialized as JSON), a
`Uint8Array` — or a **stream**: a `ReadableStream<Uint8Array>` or any async
iterable of chunks (strings are UTF-8 encoded). A stream body is handed to the
client as-is, never buffered, so large files, server-sent events, and proxy
passthrough don't hold the body in memory. `ctx.serve()` and `server.static`
stream files this way (with a real `content-length` from the file's size), and
static serving honours a single-range `Range: bytes=…` header — `206` with
`Content-Range`, or `416` when the range lies outside the file — so clients
can resume downloads and seek media.

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({ name: 'stream' });

// Any async iterable streams — a generator, a DB cursor, another fetch's body.
app.get('/lines', () => ({
  content: (async function* () {
    for (let i = 0; i < 3; i++) yield `line ${i}\n`;
  })(),
  headers: { 'content-type': 'text/plain' },
}));

// Server-Sent Events: `ctx.sse()` frames each event and sets text/event-stream.
app.get('/events', (ctx) =>
  ctx.sse((async function* () {
    yield { event: 'tick', data: { n: 1 } };
    yield { event: 'tick', data: { n: 2 } };
  })()));
```

A client disconnect cancels the stream, which returns the source iterator — so
an `async function*`'s `finally` block runs and is the place to unsubscribe or
release a cursor. Stream bodies are HTTP-only (a socket reply rejects one) and opaque to body-inspecting middleware: `etag` skips them (a content
hash would need the whole body) and `compress` pipes them chunk-wise.

## UI (`./ui`)

A route can name an HTML **template**; the handler keeps returning
JSON-shaped data and never learns about HTML. Two deterministic signals pick
the representation — `Accept` is never consulted: a `rapid-swap` request
header (sent by the bundled client runtime) always gets the **fragment**;
otherwise the route's `prefer` decides between **JSON** (the default — an API
route that can also render) and the layout-wrapped **page**. Same route, same
handler, same data — two representations.

```ts
import { Application } from '@tundralibs/rapid';
import { html, template } from '@tundralibs/rapid/ui';

const UserList = template<{ items: string[] }>((data) =>
  html`<ul>${data.items.map((u) => html`<li>${u}</li>`)}</ul>`
);
const Shell = template<{ body: unknown }>((data) =>
  html`<main>${data.body}</main>`
);

const app = await Application.initialize({
  name: 'ui',
  ui: { layout: Shell }, // + serves /__rapid/ui.js (data half is YAML-able)
});
app.get(
  '/users',
  { template: { render: UserList, prefer: 'html' } },
  () => ({ content: { items: ['ada'] } }),
);
```

`` html`…` `` escapes **every** interpolated value (`raw()` is the single,
greppable opt-out — the framework uses it on constant markup only); templates are pure `(data, view) => Html` functions, so
they unit-test with `render(UserList.render(data, view))` and no server. The
frozen `view` bag carries `requestId`/`path`/`query`/`csrfToken` and
`view.asset()` (cache-busting URLs, lazily content-hashed under
`server.static`'s fingerprinted mounts — see [Rapid-UI](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-UI))
— **nothing from `ctx.auth`** unless the `ui.view` projection names the
fields that may cross. Pages compose from THREE tiers: an irreplaceable
app `core` (the document — head/css/scripts; `title`, `meta`, `head` and
`bodyEnd` are its per-page slots), the swappable group/route `layout` nesting inside it
(route → group → app default; `false` opts out), and the content
fragment built from plain view components. The small (~400-line) runtime
(`GET /__rapid/ui.js`, ETag-revalidated) swaps fragments via `data-action` /
`data-target` / `data-swap` attributes (`data-load` for lazy regions —
skeleton first, the slow-data answer) — no inline handlers
(`script-src 'self'` suffices) — echoes the `csrf` cookie as `x-csrf-token`,
follows the `rapid-redirect` header same-origin only, emits
`rapid:swapped` / `rapid:error` DOM events (and `rapid:notice` when the
reply carried a `notice: { text, kind? }` confirmation, which a page — or
the page a redirect lands on — gets as `view.notice`), and exposes a
two-function base
API — `window.rapid.swap(url, target)` and `window.rapid.refresh(target)`
— for app JS to drive multi-region updates from those events. The three
contract headers are configurable (YAML: `ui.swapHeader: hx-request` +
`swapUnless` + `redirectHeader: HX-Redirect`), so htmx can drive the same
routes. Error pages resolve through the `ui.errorTemplates` registry
(exact status → `'4xx'`/`'5xx'` → `default` → the built-in
`DefaultErrorPage`) under the same disclosure rules as the JSON envelope.
`ui.live: true` adds the live bridge — `rapid.live.connect()` turns
`app.publish()` broadcasts into `rapid:push` DOM events that app JS maps
to swaps — and `ui.history: true` the history module: opt-in push-state
per interaction (`data-push` / `rapid.history.push()`), no DOM cache
(back re-fetches), `document.title` synced from `rapid-title`.
`server.api` (`hosts` / `prefix`) splits an **api surface** off the same
routes — `api.example.com/users` or `/api/users` answer JSON only (pages
included; `uiOnly` routes are 404 there), `onlyApi()` / `onlyUi()` scope middleware per side;
`ui.enabled: false` makes every request that surface. A dashboard declares
its tiles — `compose: { stats: '/orgs/:code:/stats', people: { route:
'/orgs/:code:/people', defer: true } }` on the page route — and rapid runs them
in-process under the one request (each judged by its own `access` for the
caller, rendered by its own template, a denied tile its 403 fragment),
fetching every deferred one in a single `?parts=` follow-up. `htmlDocument()`, `withQuery()`, `when()` / `each()`
(value-truthiness branches and lists with an empty state — `0 && …` would
render the `0`), `ctx.isSwap`, typed view projections, and `testing`'s
`view()` / `swap: true` round out the layer. See
[docs/Rapid-UI.md](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-UI) for the full contract and
[`examples/dashboard/main.ts`](https://github.com/TundraSoft/TundraLibs/blob/main/packages/rapid/examples/dashboard/main.ts) for a runnable page.

## Endpoints

Ready-made handlers you mount where you like — nothing is auto-registered:

```ts
import { Application } from '@tundralibs/rapid';
import { docs, health, metrics, openapi } from '@tundralibs/rapid/endpoints';

const app = await Application.initialize({
  name: 'api',
  server: { metrics: true },
});

app.get('/healthz', health({ check: () => Promise.resolve() }));
app.get('/metrics', metrics()); // 503 unless server.metrics is on
app.get('/openapi.json', openapi());
docs(app, { spec: '/openapi.json', tryIt: true }); // GET /docs
```

- `health({ check })` — liveness; the `check` throws/rejects to report 503,
  else 200.
- `ready({ check })` — readiness: 503 `draining` the moment `stop()` begins
  (so the load balancer stops sending traffic during the drain window), 503
  when the `check` throws, else 200. Point the platform's readiness probe
  here and its liveness probe at `health()`.
- `metrics({ format })` — serves `app.meter` as Prometheus text (default) or
  JSON; returns 503 when `server.metrics` is off.
- `openapi({ info, servers, expose, securitySchemes })` — the assembled OpenAPI
  3.0.3 document built from the mounted routes (cached per version; every
  declared version is listed as `x-versions`). `bearerAuth` is declared
  once a route names it; declare any other scheme routes name in `security` here,
  with the exact OpenAPI shapes (`http` / `apiKey` / `oauth2` /
  `openIdConnect`, validated at mount).
- `docs(app, { path, viewer, spec, tryIt, render, layout, guards, expose })` —
  the API reference page, rendered server-side from rapid's own templates
  inside your core/layout (no CDN), with a credential box generated from the
  declared schemes and a try-it form per operation; or a pinned Scalar /
  Redoc / Swagger UI shell. See [OpenAPI and the API reference](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-OpenAPI).

Session endpoints (`login`, `logout`, `refresh`, `me`) come from the pact
adapter's factory, not from here, so they share one cookie name with
`authenticate` — see [Authentication & authorization](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Auth).
Every handler's replies, options and probe guidance are in the
[endpoints guide](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Endpoints).

## Auth

rAPId owns the auth bag and the `access` string, and interprets neither. An
app binds an auth platform once, `app.auth({ authenticate, authorize })`:
`authenticate` runs once per request or socket frame and its
answer is `ctx.auth` (`undefined` = anonymous); every `access` string a
route or socket command declares goes to `authorize`, as
written — `false` is 401 anonymous / 403 identified, and `onDenied` may send a
page's visitor to a sign-in page instead. **No `access` means
public**, and `rapid access <entry.ts>` lists every one so that stays a
decision. Declaring `access` with nothing bound fails boot
(`RAPID_AUTH_UNBOUND`); a binding whose `authenticate` breaks answers
declared actions 503, never anonymous. The `@tundralibs/pact` adapter at
`@tundralibs/rapid/middlewares/pact` ships a binding (grammar
`Module:PERMISSION`, `signed-in`, `|` any-of; unknown = denied) plus the
four session handlers, over pact's own middleware options — the same wire
contract as its express/fastify/oak/hono adapters:

```ts
import { Application } from '@tundralibs/rapid';
import { pactAuth } from '@tundralibs/rapid/middlewares/pact';
import type { Pact } from '@tundralibs/pact'; // also: deno add @tundralibs/pact

declare const pact: Pact<{ READ: 1n }, 'Admin'>;

const app = await Application.initialize({ name: 'api' });
const { binding, login, logout, me } = pactAuth(pact, {
  bearer: { cookie: 'session' },
});

app.auth(binding);
app.post('/login', login()); // { token, expiresAt, principal } + the cookie
app.post('/logout', logout()); // 204, cookie cleared
app.get('/me', me()); // { principal, via } or 401
app.get('/admin', { access: 'Admin:READ' }, () => ({ content: { ok: true } }));
```

Any other identity system is two functions over the same seam, and the
string is also `x-access` in the OpenAPI document — see
[Authentication & authorization](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Auth).

## Cookies, sessions & CSRF

One application `secret` (≥ 32 chars, HMAC via `@tundralibs/crypt`) backs
everything that signs a cookie. Source it from the environment — never commit
it — and set it once:

```yaml
# configs/Application.yaml
name: my-api
secret: ${APP_SECRET}
```

A **signed cookie** is tamper-evident: the client can read it but cannot alter
it without invalidating the signature. Set one with `{ signed: true }` (async —
`await` it) and read it back with `ctx.signedCookie()`, which returns the bare
value or `undefined` for a missing or forged cookie:

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({
  name: 'api',
  secret: 'replace-with-at-least-32-random-characters',
});

app.get('/prefs', async (ctx) => {
  ctx.setCookie('theme', 'dark', { signed: true, httpOnly: true }); // queued; signed at finalize
  return { content: { theme: (await ctx.signedCookie('theme')) ?? null } };
});

// A handler may also RETURN cookies — plain or signed — and a redirect on
// the reply itself: a string → 302, `{ url, permanent: true }` → 301.
app.get('/login', () => ({
  content: '',
  cookies: [{ name: 'sid', value: 'abc', options: { signed: true } }],
  redirect: '/dashboard',
}));
```

The reply `cookies` and `redirect` keys are **HTTP-only**: the HTTP context
consumes them, and a socket reply **silently ignores** them, so a function
shared by a route and a command can return them without branching.

`session()` — store-backed, per-client state across requests, keyed by a
signed id cookie with a rolling idle TTL and a hard absolute cap (both in
seconds, like every duration in rapid — the hooks' TTLs included); call
`regenerate()` on login (rotates the id, keeps the data) and `destroy()` on
logout. `csrf()` — a stateless signed double-submit token; state-changing
requests must echo the token cookie back in `x-csrf-token` (or a form field)
or get a 403. Both sign with the app `secret`, so neither takes one of its own.
A signing feature used without a configured `secret` fails loudly with
`RAPID_CONFIG` rather than silently emitting an unsigned cookie.

## Observability

- **Logging is always on.** `app.log` is a `@tundralibs/slogger` instance whose
  `appName` is your `name`; the framework owns the context provider so every log
  line carries the per-request correlation id (via `@tundralibs/ambient`).
  Default level is `INFO` in production, `DEBUG` in development.
- **The correlation id is yours to shape.** A validated inbound `x-request-id`
  is adopted; otherwise one is minted by the process-wide
  `Application.requestIdGenerator` — by default a monotonic `sequenceID` (no
  crypto per id: a correlation id never needed a CSPRNG, and this is ~10×
  cheaper than a ULID). Where there is no process id, as on Workers, each
  isolate adds one random value so two isolates do not mint the same ids. Set it
  once to choose a different scheme; the setter calls the
  generator and rejects it at assignment unless it returns a safe non-empty
  string. On Workers, which refuses random values at global scope, the first id
  minted for a request is checked instead, and `app.fetch()` throws
  `RAPID_CONFIG` when it fails:

  ```ts
  // also: deno add @tundralibs/id
  import { Application } from '@tundralibs/rapid';
  import { ulid } from '@tundralibs/id';

  Application.requestIdGenerator = ulid; // sortable ids instead of sequential
  ```
- **Tracing is opt-in.** Pass a `tracer` option and rAPId emits a SERVER span per
  request (honouring an inbound `traceparent`), propagates on outbound calls, and
  composes trace ids onto every log line. Read it via `app.tracer`.
- **Metrics are opt-in.** Set `server.metrics: true` and rapid records into a
  `@tundralibs/metro-man` meter (`app.meter`) plus server counters
  (`app.metrics`, `app.socketMetrics`); serve them with the `metrics()` endpoint.
  Seven switchable families cover the invocation cycle (counts, a latency
  histogram on the same clock as `x-response-time`, in-flight), every
  disclosed error code, socket upgrades and channel
  subscriptions, the decisions each shipped middleware takes, request bytes
  and uploads, UI representations and static hits, and the route cache — the object form
  (`server.metrics: { ui: false }`) turns a family off, and an off family
  declares nothing. Register your own metrics on `app.meter.registry`.
- **Your own numbers go in `app.onFinish(hook)`.** It runs after every request
  and socket command, with the status that was sent: a middleware unwinds
  before an unmatched URL or a thrown error becomes a reply, and reads 200 for
  both. The reply does not wait for a promise the hook returns; `app.stop()`
  and a Worker's `waitUntil` do
  ([details](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Context#when-a-request-has-finished)):

  ```ts
  import { Application } from '@tundralibs/rapid';

  const app = await Application.initialize({ name: 'api' });
  app.onFinish(({ ctx, status, durationMs, error }) => {
    console.log(ctx.action, status, durationMs, error?.code);
  });
  ```

## Graceful shutdown

`app.stop()` drains in-flight HTTP requests before closing. `shutdownTimeout`
(seconds, an integer from 1 to 30; default `25`) is the drain window: in-flight
requests get up to that long to finish. What happens to the rest depends on the
runtime:

- **Bun and Node.js** — the server force-closes the HTTP connections still
  open.
- **Deno** — nothing is force-closed. `stop()` moves on, but a handler or a
  stream still running carries on beside the `onStop` hooks, and its client
  still gets the reply. End the process after `await app.stop()` if that must
  not happen. WebSockets close when the drain begins, not when it ends.

What is left of the window then goes to work an `app.onFinish` hook still has
running; what outlasts it is given up with a warning.

The `app.onStop(hook)` hooks run after that, last registered first, and
share a full `shutdownTimeout` of their own, so a stop can take twice the
window. A process-exit backstop (`shutdownTimeout × 1.1`, unref'd) is armed for
the drain and again when the hooks begin; it fires only if one of them wedges.
A second `stop()` during the drain (two signal handlers) joins the first, and a
`stop()` during the boot waits for `start()` to settle, then stops the app. A
`start()` during the drain waits for the stop to finish, then boots again; an
app with `onStop` hooks refuses it, because what they closed is gone.

A `start()` that fails, on a busy port for instance, closes what it opened and
rejects. It runs no `onStop` hook, so the app can be started again; call
`app.stop()` to give it up.

```ts
import { Application } from '@tundralibs/rapid';

// Give in-flight requests up to 10s to finish on stop().
const app = await Application.initialize({
  name: 'api',
  shutdownTimeout: 10,
});
```

For zero-drop rolling deploys, name the termination signals and `start()`
binds them to `stop()`: `shutdownSignals: ['SIGTERM', 'SIGINT']`. It is off
by default, so an embedded app or a test installs no handler unasked; the
scaffold turns it on.

## Testing

`@tundralibs/rapid/testing` re-exports the `@tundralibs/compat/test` lifecycle
(`describe`/`it`/`beforeAll`/…) and adds `client()`, a JSON-in/out client that
drives routes through `app.fetch` with no port and keeps cookies with
`{ cookies: true }`; `socket()`, which drives socket commands and channels with
no port either; and `view()`, the bag a template test renders with.

```ts
import { Guardian } from '@tundralibs/guardian'; // also: deno add @tundralibs/guardian
import { Application } from '@tundralibs/rapid';
import { client } from '@tundralibs/rapid/testing';

const app = await Application.initialize({ name: 'test', mode: 'DEVELOPMENT' });
app.get(
  '/ping',
  { response: Guardian.object({ ok: Guardian.boolean() }) },
  () => ({ content: { ok: true } }),
);

const api = client(app);
const res = await api.get('/ping');
console.log(res.status, res.body);
```

## Runtime support

Every target **loads** the package cleanly. What runs depends on the target's
capabilities:

- **Deno / Bun / Node.js** — full support: `app.start()` opens a listening
  server (TCP or Unix socket), WebSocket commands and file uploads work.
  An app serving through its own compat `WebServer` mounts
  `await app.websocket()` beside `app.fetch()` to keep its socket commands
  and channels.
- **Cloudflare Workers** — no listening socket or filesystem.
  Serve requests through the fetch handler instead of `start()`:

  ```ts
  import { Application } from '@tundralibs/rapid';

  const app = await Application.initialize({ name: 'edge-api' });
  app.get('/hi', () => ({ content: 'hi' }));

  export default {
    fetch: (
      request: Request,
      _env: unknown,
      ctx: { waitUntil(promise: Promise<unknown>): void },
    ) => app.fetch(request, { waitUntil: ctx.waitUntil.bind(ctx) }),
  };
  ```

  Build the app at module scope as above; `app.instanceId` draws random
  values on first read, so read it inside a request. Pass `waitUntil`: a
  Worker's timers do not fire after the response, so rapid flushes a tracer
  exporter through it after each request and hands it the work of
  `app.onFinish` hooks. Without it, rapid warns once when either is at stake.

  `fetch()` serves HTTP only — socket commands need a listener (and error if
  registered), and file uploads degrade gracefully: with `uploads.path` unset
  they are rejected with a typed `RAPID_UPLOADS_UNAVAILABLE` (501) rather than
  crashing. `app.start()` and `app.websocket()` reject with compat's
  `UnsupportedRuntimeError`, and `app.fetch()` serves all the same.
  The app needs the `nodejs_compat` flag with a compatibility date of
  2024-09-23 or later, because request correlation needs `AsyncLocalStorage`;
  without it `app.fetch()` refuses with a `RAPID_CONFIG` error.

  ```toml
  compatibility_date = "2024-09-23"
  compatibility_flags = ["nodejs_compat"]
  ```
- **The browser** — the package loads, but a browser has no
  `AsyncLocalStorage` for `@tundralibs/ambient`'s correlation, so
  `app.fetch()` refuses with a typed `RAPID_CONFIG` error rather than
  serving. It is the target rapid serves pages _to_, not one it runs in.

## Examples & docs

A blog API (posts + nested comments over `@tundralibs/norm`, versioning, a
WebSocket command, and the endpoint + auth catalog) lives in
[`examples/`](https://github.com/TundraSoft/TundraLibs/tree/main/packages/rapid/examples) — run it with
`deno run -A packages/rapid/examples/blog/main.ts`. The
[examples walkthrough](https://github.com/TundraSoft/TundraLibs/blob/main/packages/rapid/examples/README.md) maps all four (blog, kanban,
dashboard, htmx) to what each one shows and where to start
reading.

Guides:

- [The context and the application object](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Context) — what
  `ctx` carries on each transport, reading input, shaping output, reaching
  services, and every `app.*` member.
- [Routes](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Routes) — registering, route
  options, path lists and groups, binders, socket commands.
- [Migration](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Migration) — moving off the
  removed module system, decorators and jobs.
- [Full-stack architecture](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-FullStack) — wiring
  thin rAPId app shells over `@tundralibs/modulator` and `@tundralibs/norm`, and
  using rAPId's built-in middleware and observability.
- [Testing](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Testing) — `client()`, `view()`,
  running on Deno, Bun and Node, and what each kind of test should cover.
- [Configuration reference](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Configuration) — every
  `Application.yaml` key: type, default, unit, what validates it at boot, and
  which part of the framework reads it.
- [Middleware catalog](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Middleware) — registration order and
  every shipped middleware's options, hooks and pitfalls.
- [Errors](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Errors) — how a throw becomes a response, what
  PRODUCTION discloses, and every `RAPID_*` code.
- [Database access & connection pooling](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Database) — sharing one
  pool across handlers and middleware (with or without Norm), and staying safe
  under concurrency and pool limits.
- [Authentication & authorization](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Auth) — the generic
  `ctx.auth` seam for bring-your-own auth, and the opt-in `@tundralibs/pact`
  adapter (six credential schemes, permission checks, response signing).
- [Endpoints](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-Endpoints) — `health()`, `ready()`,
  `metrics()`, `openapi()`, `docs()`: what each answers, its options, and
  wiring the platform's probes and scrape target.
- [Serving AI clients over MCP](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-MCP) — `mcp()`: tools
  and prompts as actions of the app, public and guarded side by side, and how
  a client signs in.
- [OpenAPI and the API reference](https://github.com/TundraSoft/TundraLibs/wiki/Rapid-OpenAPI) — where the
  document comes from, declaring security schemes, the `docs()` page with its
  credential box and try-it forms, and the two ways to customize it.

Every public symbol carries JSDoc; the subpath exports are `.` (root),
`./binders`, `./cli`, `./context`, `./endpoints`, `./errors`, `./mcp`,
`./middlewares`, `./middlewares/pact`, `./testing`, `./types`, and `./ui`.

## License

MIT
