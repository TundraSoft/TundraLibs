# Building Full-Stack Apps with rAPId, Modulator, and NORM

rAPId is a transport framework (HTTP, WebSockets, SSR UI, and MCP). When your
product has multiple apps (public web, admin/HQ, REST API, background worker),
keep business logic in a shared `@tundralibs/modulator` + `@tundralibs/norm`
core and keep every rAPId app a thin transport shell around it.

---

## 1. The shared bridge (`apps/_shared/`)

Avoid copy-pasting the same setup across `apps/api`, `apps/web`, and
`apps/admin` — put a tiny shared bootstrap helper in `apps/_shared/` that wires
ambient context, domain error mapping, graceful shutdown, and health probes
directly onto `Application`:

```ts
// also: deno add @tundralibs/ambient @tundralibs/modulator
import { ambient } from '@tundralibs/ambient';
import { ModuleError } from '@tundralibs/modulator';
import {
  Application,
  RapidError,
  type RapidMiddleware,
  secureHeaders,
} from '@tundralibs/rapid';
import { health } from '@tundralibs/rapid/endpoints';

interface BootedCore {
  close(): Promise<void>;
}

const seedAmbient: RapidMiddleware = (ctx, next) =>
  ambient.run({ requestId: ctx.requestId, auth: ctx.auth }, next);

export async function createRapidApp(
  name: string,
  core: BootedCore,
): Promise<Application> {
  const app = await Application.initialize({ name });

  app.preAuth(secureHeaders());
  app.use(seedAmbient);
  app.mapError((error) => {
    if (!(error instanceof ModuleError)) return error;
    if (error.code === 'NOT_FOUND') {
      return new RapidError('RAPID_NOT_FOUND', { message: error.message });
    }
    if (error.code === 'FORBIDDEN') {
      return new RapidError('RAPID_ACCESS_DENIED', { message: error.message });
    }
    return new RapidError('RAPID_UNHANDLED', { message: error.message });
  });
  app.onStop(async () => {
    await core.close();
  });
  app.get('/healthz', health());

  return app;
}
```

> **Multi-app & Cloudflare Workers note:** Every `Application.initialize()`
> updates Doctor's global container provider to point at that app's container.
> In `core/`, bind your `Doctor.createContainer()` to each `ModuleManager` via
> a `WeakMap` instead of relying on global `setContainerProvider()`, so lazy
> `getModule()` calls never collide with `Application.initialize()`.

---

## 2. Use rAPId's built-ins instead of hand-rolling

Before writing custom middleware or server wrappers, check what rAPId already
ships:

| Need                                                       | Built-in rAPId feature                                                                                                                |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP server + graceful `SIGTERM`/`SIGINT` drain            | `await app.start()` + `app.onStop(...)` (do not wrap `app.fetch()` in a second `WebServer`)                                           |
| Post-disclosure latency & status metrics                   | `server.metrics: true` (`app.meter.registry.collect('JSON' \| 'PROMETHEUS')`) or `app.onFinish(({ status, durationMs, ctx }) => ...)` |
| `Idempotency-Key` write deduplication (409 / 422 / replay) | `idempotency({ scope, hooks, ttl, pendingTtl })` from `@tundralibs/rapid`                                                             |
| Per-caller / per-IP rate limiting (fixed or dynamic cap)   | `rateLimit({ max, window, key, hooks })` (supports async `max(ctx)`)                                                                  |
| Security headers & CSP                                     | `app.preAuth(secureHeaders({ ... }))`                                                                                                 |
| Form CSRF protection                                       | `csrf({ session, secure, cookie })` on UI apps                                                                                        |
| Liveness & readiness probes                                | `health()` and `ready(...)` from `@tundralibs/rapid/endpoints`                                                                        |
| Domain error translation across HTTP, WS, UI, MCP          | `app.mapError(...)`                                                                                                                   |
| OpenAPI 3.1 + interactive docs + typed SDK                 | `openapi()`, `docs()`, and `rapid sdk`                                                                                                |
| AI tool / prompt server                                    | `mcp(app, { path })` from `@tundralibs/rapid/mcp`                                                                                     |

### Post-response telemetry with `app.onFinish()` or `app.meter`

Middleware unwinds _before_ rAPId turns thrown errors and unmatched routes into
final 404/500 responses. For accurate latency and status reporting, use either
`server.metrics` (`app.meter`) or `app.onFinish(...)`, both of which run after
error disclosure and finalization:

```ts
import { Application } from '@tundralibs/rapid';

const app = await Application.initialize({
  name: 'api',
  server: { metrics: { requests: true } },
});

app.onFinish(({ ctx, status, durationMs }) => {
  if (status >= 500) {
    app.log.warn('server error', {
      action: ctx.action,
      status,
      durationMs,
    });
  }
});
```

---

## 3. Keep routes thin and consistent across apps

- Routes parse input with `@tundralibs/rapid/binders` (`param`, `query`,
  `payload`, `paging`), declare `{ access }` and `{ response }`, call **one**
  domain module method, and return `{ content }` or `ctx.redirect(...)`.
- Never query `db.repo(...)` directly inside a route when a domain module owns
  that table — keep business rules, scoping, and validation in `core/modules/`.
- For MCP tools (`mcp(app, ...)`), invoke the same domain module or in-process
  API route under the caller's scoped token so permissions, limits, and output
  shapes never diverge between REST and AI tools.

## Related guides

- [Migration — moving off rapid's module system](./Rapid-Migration.md)
- [Middleware catalog](./Rapid-Middleware.md)
- [Endpoints](./Rapid-Endpoints.md)
- [Context & application object](./Rapid-Context.md)
- [Modulator](../../modulator/README.md)
- [NORM](../../norm/README.md)
