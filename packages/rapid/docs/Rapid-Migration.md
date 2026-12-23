# Moving off rapid's module system

rapid no longer has modules, decorators, jobs or events of its own. It
declares routes; business code, jobs and events live in
`@tundralibs/modulator`. There are no compatibility shims: an app that used
any of these stops compiling, and this page says what to write instead.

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

A class whose code is called from elsewhere, runs on a schedule or raises
events becomes a modulator class, served through the
[bridge](./Rapid-Bridge.md).

## What replaces what

| Removed                                                                              | Use                                                                                                                                     |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `@GET`, `@POST`, `@PUT`, `@PATCH`, `@DELETE`                                         | `app.get()` and its siblings, or a [route table](./Rapid-Bridge.md#the-route-table) row. The options are the same; middleware is inline |
| `summary`, `description`, `tags`, `operationId`, `security`, `paging` on a decorator | the same keys under `openapi`                                                                                                           |
| `@SOCKET`                                                                            | `app.socket(command, { bind, access }, ...middleware, handler)`; write the namespace into the command                                   |
| `@Module({ prefix, version, layout, middleware, tags, … })`                          | `app.group(prefix, { version, layout, openapi }, ...middleware)`                                                                        |
| `@Module({ namespace, description })`, for the API document                          | `openapi: { module: { name, namespace, description } }` on the group                                                                    |
| `app.module()`, `app.modules()`, `app.moduleRuntime`, `initModules`                  | call the function that registers the routes; for modulator classes, `createHost()` and `routes()` or `modules()`                        |
| `RapidModule`, `emit`, `@On`, `event()`                                              | modulator's modules and events                                                                                                          |
| `invoke()`, `@Action`, `@Use`                                                        | a plain function call, or a modulator operation, which checks its own permission                                                        |
| `init()` / `dispose()`                                                               | code before `app.start()`, and `app.onStop(hook)`                                                                                       |
| `@JOB`, `app.job()`, `app.triggerJob()`, `app.jobs`, `jobMetrics`                    | modulator's `@Job` and its host                                                                                                         |
| the `jobs:` config group, `server.metrics.jobs`                                      | delete them: an unknown key stops the boot in DEVELOPMENT                                                                               |
| `ctx.type === 'JOB'`, `ctx.detach()`, `onlyJOB`, `guardJOB`                          | delete them                                                                                                                             |
| `harness()`, `allowAll`                                                              | `client(app)` for routes; a modulator host, or the class itself, for modules                                                            |
| `@tundralibs/rapid/decorators` for the binders                                       | `@tundralibs/rapid/binders`                                                                                                             |
| `@tundralibs/rapid/modules`                                                          | nothing                                                                                                                                 |
| the `rapid modules` command, `modules/mod.ts`, `rapid-modules.agent.md`              | delete the generated files; `rapid upgrade` refreshes the rest of the guide                                                             |

## What behaves differently

- **A composed page names routes.** `compose: { stats: 'org:Orgs:stats' }`
  becomes `{ stats: '/orgs/:code:/stats' }`, and the long form's `action`
  becomes `route`. A part that had no URL needs one; give it an `access`. Its
  route middleware now runs for the part as well. The error code is
  `RAPID_COMPOSE_UNKNOWN_ROUTE`.
- **`app.invalidateCache()`** takes `'GET /orgs/:code:/stats'` for every
  route, never `'ns:Module:method'`.
- **Operation ids and tags are no longer derived** from a class and method
  name. A generated client changes its method names unless each route sets
  `openapi.operationId`: `Users_find` keeps the old one.
- **A handler that takes the context and returns something that is not a
  reply**, such as a bare string, is a 500 `RAPID_RESPONSE_INVALID`. It used
  to be an empty 204 on a plain route.
- **Jobs no longer pass through rapid's middleware, metrics or tracing.**

---

[← Back to rAPId](../README.md)
