# Moving off rapid's module system

rapid no longer has modules, decorators, jobs or events. It serves routes and
socket commands; business code, scheduled work and events are the app's own.
There are no compatibility shims: an app that used any of these stops
compiling, and this page says what to write instead.

---

## A module class

A class that only answered HTTP becomes a function that registers routes:

```ts ignore
// before
@Module('Users', { prefix: '/users', middleware: [audit] })
class Users {
  @GET('/:id:', { bind: [param('id')], access: 'Users:READ' })
  find(id: string) {
    return { content: { id } };
  }
}
app.module(new Users());
```

```ts
import type { Application, RapidHTTPMiddleware } from '@tundralibs/rapid';
import { param } from '@tundralibs/rapid/binders';

declare const audit: RapidHTTPMiddleware;

export function users(app: Application): void {
  app.group('/users', audit).get(
    '/:id:',
    { bind: [param('id')], access: 'Users:READ' },
    (id) => ({ content: { id } }),
  );
}
```

A class whose code is also called from elsewhere stays a class, without the
decorators. Pass the instance to the function that registers its routes, and
return `{ content }` from the route, not from the class.

If you want named business modules, typed cross-module events (`static hears`),
a `ModuleError` base class, and a test `harness()`/`stub()` without transport
coupling, use `@tundralibs/modulator`. Wire it into rapid once at boot with
`app.mapError()` (for routes, sockets, composed parts, and MCP tools) and
`app.onStop()` (to drain in-flight event listeners):

```ts
import { BaseModule, ModuleError, ModuleManager } from '@tundralibs/modulator'; // deno add @tundralibs/modulator
import { Application, RapidError } from '@tundralibs/rapid';
import { param } from '@tundralibs/rapid/binders';

class Users extends BaseModule {
  public static readonly module = 'app:Users';
  public find(id: string): { id: string } {
    return { id };
  }
}

const modules = ModuleManager.from([Users]);
const app = await Application.initialize({ name: 'api' });

app.mapError((error) =>
  error instanceof ModuleError && error.code === 'NOT_FOUND'
    ? new RapidError('RAPID_NOT_FOUND', { message: error.message })
    : error
);
app.onStop(async () => {
  await modules.idle(5_000);
});

app.get(
  '/users/:id:',
  { bind: [param('id')] },
  (id) => ({ content: modules.getModule('app:Users').find(id) }),
);
```

## A scheduled job

Run it on a scheduler the app owns, such as `@tundralibs/cronus`, and stop
that with the app:

```ts
import { Cronus } from '@tundralibs/cronus'; // deno add @tundralibs/cronus
import { Application } from '@tundralibs/rapid';

declare function purgeExpired(): Promise<void>;

const app = await Application.initialize({ name: 'api' });
const cron = new Cronus();
cron.on(
  'error',
  (_runId, name, _at, _ms, error) =>
    app.log.error('job failed', { name, error: error.message }),
);
cron.add('purge', '0 3 * * *', purgeExpired);
app.onStop(() => void cron.stop());

await app.start();
cron.start();
```

`cron.stop()` does not wait for a run in progress.

## What replaces what

| Removed                                                                              | Use                                                                                                                     |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `@GET`, `@POST`, `@PUT`, `@PATCH`, `@DELETE`                                         | `app.get()` and its siblings, with the same options; middleware goes between them and the handler                       |
| `summary`, `description`, `tags`, `operationId`, `security`, `paging` on a decorator | the same keys under `openapi`                                                                                           |
| `@SOCKET`                                                                            | `app.socket(command, { bind, access }, ...middleware, handler)`; write the namespace into the command                   |
| `@Module({ prefix, version, layout, middleware, tags, … })`                          | `app.group(prefix, { version, layout, openapi }, ...middleware)`                                                        |
| `@Module({ namespace, description })`, for the API document                          | `openapi: { module: { name, namespace, description } }` on the group; `name` is the default tag                         |
| `app.module()`, `app.modules()`, `app.moduleRuntime`, `initModules`                  | call the function that registers the routes                                                                             |
| `RapidModule`, `emit`, `@On`, `event()`                                              | `@tundralibs/modulator` (`BaseModule`, `ModuleManager`, `static hears`), or a plain class / event emitter the app owns  |
| `invoke()`, `@Action`, `@Use`                                                        | a plain function call; it checks no `access`, so check it yourself where it matters                                     |
| `reply(status, content)` and the `Reply` type                                        | a plain `{ status, content }`                                                                                           |
| `RapidAccessContext`, the `ctx` of an auth binding's `authorize`                     | `RapidContext`                                                                                                          |
| `init()` / `dispose()`                                                               | code before `app.start()`, and `app.onStop(hook)`                                                                       |
| `@JOB`, `app.job()`, `app.triggerJob()`, `app.jobs`, `jobMetrics`                    | a scheduler the app owns: [A scheduled job](#a-scheduled-job)                                                           |
| the `jobs:` config group, `server.metrics.jobs`                                      | delete them: `server.metrics.jobs` stops the boot; `jobs:` stops it in DEVELOPMENT and is a warning in PRODUCTION       |
| `ctx.type === 'JOB'`, `ctx.detach()`, `onlyJOB`, `guardJOB`                          | delete them                                                                                                             |
| `harness()`, `allowAll`                                                              | `client(app)` for routes; `@tundralibs/modulator/testing` (`harness()`, `stub()`) or the class itself for business code |
| `@tundralibs/rapid/decorators` for the binders                                       | `@tundralibs/rapid/binders`                                                                                             |
| `@tundralibs/rapid/modules`                                                          | `@tundralibs/modulator` (standalone package, no transport coupling)                                                     |
| the `rapid modules` command, `modules/mod.ts`, `rapid-modules.agent.md`              | delete the generated files; `rapid upgrade` refreshes the rest of the guide                                             |

## What behaves differently

- **A composed page names routes.** `compose: { stats: 'org:Orgs:stats' }`
  becomes `{ stats: '/orgs/:code:/stats' }`, and the long form's `action`
  becomes `route`. A part that had no URL needs one; give it an `access`. Its
  route middleware now runs for the part as well. The error code is
  `RAPID_COMPOSE_UNKNOWN_ROUTE`.
- **A part whose template throws** is a 500 in its slot of a 200 page, as a
  part whose handler throws is. It used to fail the whole page.
- **A `uiOnly` part** is a 404 slot when the page is answered on the api
  surface, and its handler does not run. Its data used to be served there.
- **`app.invalidateCache()`** takes `'GET /orgs/:code:/stats'` for every
  route, never `'ns:Module:method'`.
- **A cached handler that reads state written as `ctx.state.user.id = …`, or by
  replacing `ctx.state`,** needs `state('user')` in `cache.key`, as for a key
  written on its own: without it the reply is served uncached with a warning,
  and is a 500 `RAPID_CONFIG` in DEVELOPMENT. It used to be served to the next
  caller.
- **A cached route whose handler sets a cookie** with `ctx.setCookie()` or a
  `set-cookie` header is never stored; the next caller used to get the reply
  without the cookie.
- **An `authenticate` that throws `undefined`** is an outage like any other
  throw: a guarded route is a 503 `RAPID_AUTH_UNAVAILABLE`. It used to go on to
  `authorize` as anonymous.
- **A cached route whose handler read the error in `ctx.authFailed`** is not
  stored; the reply made during the outage used to be served after auth was back.
- **`stateMode: 'PROTOTYPE'` no longer turns the cache off** for a handler
  that reads the app's default state: it was never cached in PRODUCTION and a
  500 `RAPID_CONFIG` in DEVELOPMENT.
- **A cached handler that takes a `ctx.memo()` value a middleware loaded** is
  served uncached, with one warning per route. Load the value in the handler.
- **Operation ids and tags are no longer derived** from a class and method
  name. A generated client changes its method names unless each route sets
  `openapi.operationId`: `Users_find` keeps the old one. `openapi.module.name`
  is the tag only where no `tags` are set; a route's own `tags` used to add to it.
- **A group's root route has no trailing slash.** `app.group('/orgs')` with
  `.get('/')` is the route `/orgs`; a module with that prefix and `@GET('/')`
  was `/orgs/`. The path in the API document and the name `invalidateCache`
  takes change with it.
- **A handler that takes the context and returns something that is not a
  reply**, such as a bare string, is a 500 `RAPID_RESPONSE_INVALID`. It used
  to be an empty 204 on a plain route. So is a reply whose `content` is not a
  string, object, array, bytes or stream, as for a handler with `bind`: a
  number, a function, or `null`.
- **A session destroyed or regenerated while a request runs stays gone.** That
  request's session writes are dropped and it sends no session cookie; the
  same holds for a record that expired meanwhile.
- **`rateLimit()`'s default key is an IPv6 client's /64 prefix**, not its whole
  address; an IPv4-mapped address is keyed as IPv4. With `server.trustProxy`
  off, private and loopback clients are keyed by their socket peer instead of
  sharing `'unknown'`.
- **A filtered API document** (`openapi`/`docs` with `filter`) also drops the
  tags, `x-tagGroups` entries and `x-compose` parts no visible operation uses.
- **`openapi.binds` is no longer a route option.** The document takes a route's
  inputs from `bind` alone.
- **`app.start()` and `app.stop()` take effect in the order they are called.**
  A `stop()` during the boot waits for it, and a `start()` during the drain
  waits for the stop; both used to act at once.
- **A failed `app.start()` no longer runs the `onStop` hooks**, so the app can
  be started again. Call `app.stop()` when you give up on it.
- **Every `Application.initialize()` sets doctor's container provider**, so
  `inject()` in a handler finds the app's container even where other code
  replaced the provider meanwhile. Only the first app used to set it.
- **`tracer` without an `exporter`** builds a tracer that exports nothing. It
  used to stop the boot with a `TracerConfigError`.
- **`app.start()` on Cloudflare Workers** rejects with compat's
  `UnsupportedRuntimeError`, not `RAPID_UNHANDLED`, and `app.fetch()` still
  serves after it.
- **A reply that cannot be serialised** goes through `app.onError`, is a 500
  `RAPID_RESPONSE_INVALID` instead of `RAPID_UNHANDLED`, and is counted as 5xx.
- **A header value with a CR, an LF or a non-Latin character** is a 500
  `RAPID_RESPONSE_INVALID`, where `app.fetch()` used to reject.
- **An `app.onError` reply** drops the failed reply's representation and cache
  headers, keeps the error's status when it names none, and is ignored when it
  is no redirect and has no sendable `content` or asks for 204, 205 or 304. It
  may be async.
- **A handler that returns `null`** returned no reply, in both modes. It was a
  500 in PRODUCTION.
- **Scheduled work gets no context, middleware, metrics or tracing from
  rapid.**
- **`server.versioning.default` is only for a request without a version.** A
  version that is sent and has no route at the path used to be answered by the
  default version; it is now a 404, or the unversioned route when there is one.
- **A socket reply that cannot be serialised**, such as one holding a BigInt, is
  answered with `RAPID_RESPONSE_INVALID`. The client used to wait out its timeout.
- **A `rapid` CLI switch takes no value.** `rapid init --norm shop` names the
  project `shop`, and `--fail-on-undeclared=true` fails the audit.
- **`rapid upgrade` runs only in a rapid project.** Where neither `deno.json`
  nor `package.json` depends on `@tundralibs/rapid` it exits 1 and writes
  nothing.
- **`rapid <command> --help` prints that command's usage** and does nothing
  else. `rapid init` exits 1 when stdin closes with a question unanswered.
- **`rapid health` asks the path in the URL.** `/healthz` is used only when the
  URL has no path; it used to replace one.
- **On Workers without `nodejs_compat`, `app.fetch()` throws a `RAPID_CONFIG`
  error** that names the flag, instead of a `TypeError`.
- **Default request ids are longer where there is no process id**, as on
  Workers: each isolate adds a random value to them.
- **On Workers, `Application.requestIdGenerator` and `tracer.idGenerator` are
  not called at global scope**, so `ulid` can be set there. The first id is
  checked when a request needs it: an unsafe request id makes `app.fetch()`
  throw `RAPID_CONFIG`, and a malformed trace or span id is a 500.
- **A Worker that traces must pass `waitUntil` to `app.fetch()`**, or the
  spans a batching exporter holds are lost; rapid warns once.
- **`rapid sdk` writes a client for one api version**: the app's
  `server.versioning.default`, or `--api-version`. It has no method for a
  route only another version declares. An app with versioned routes and
  neither is refused.
- **A `pactAuth` `login()` route documents its body**, so a regenerated
  client's `postLogin` takes the two fields.

---

[← Back to rAPId](../README.md)
