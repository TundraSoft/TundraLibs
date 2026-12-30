# Building Full-Stack Apps with Modulator, rAPId, and NORM

This guide covers how to structure a product where **one shared domain core**
(`@tundralibs/modulator` + `@tundralibs/norm`) serves multiple surfaces — HTTP
APIs, WebSockets, MCP tools, SSR UI apps, background workers (`@tundralibs/cronus`),
CLI scripts, and Cloudflare Workers — without duplicating business logic or
coupling the domain to any transport.

---

## 1. Workspace layout & one-way dependency graph

Keep the domain (`core/`), the shared design system (`ui/`), and the runnable
app shells (`apps/*`) cleanly separated:

```text
my-product/
├── deno.json                  # workspace: ["core", "ui", "apps/*"]
├── configs/                   # shared YAML config (e.g. Norm.yaml)
├── norm.design.json           # visual schema file (`norm design` / `norm generate`)
├── core/                      # DOMAIN ONLY — zero @tundralibs/rapid or UI imports
│   ├── config/schema.ts       # Guardian schema validated once at boot
│   ├── context/ambient.ts     # typed caller, requestId, tx over @tundralibs/ambient
│   ├── errors/AppError.ts     # one ModuleError subclass for the product
│   ├── models/                # @tundralibs/norm entities, schemas, migrations
│   ├── services/              # per-manager Doctor container + bootCore()
│   ├── modules/               # cohesive BaseModule folders (15–40 modules)
│   └── cli/                   # scripts running core/ directly (seed, backfill)
├── ui/                        # SHARED DESIGN SYSTEM (optional; zero core/ imports)
│   ├── styles/                # design tokens + base sheets
│   ├── layouts/               # shared document + page shells
│   ├── parts/                 # cross-app components
│   └── rules.test.ts          # enforces zero per-app CSS / inline styles / hex colors
├── apps/
│   ├── _shared/               # rapid <-> core bridge (ambient, mapError, createRapidApp)
│   ├── api/                   # headless REST / WebSocket / MCP API (rapid)
│   ├── web/                   # public or customer UI app (rapid + ui/)
│   ├── admin/                 # internal admin / HQ app (rapid + ui/)
│   └── worker/                # scheduled jobs / queue consumer (cronus, no rapid)
└── worker.ts                  # optional Cloudflare Workers entrypoint
```

**Golden dependency rules:**

- `core/` **never** imports `@tundralibs/rapid` or `@tundralibs/ui`. Enforce this
  with a small test that walks `core/` and fails if either specifier appears.
- `ui/` **never** imports `core/`. Apps in `apps/*` compose data from `core/`
  into views from `ui/`.
- Apps in `apps/*` **never** import other apps — anything shared between two
  rapid apps belongs in `apps/_shared/` (transport glue) or `ui/` (components).

---

## 2. Cohesive modules & preventing circular ESM imports

### How big should a module be?

**"One responsibility per module"** means one **cohesive domain capability**
(e.g. `Auth`, `Users`, `Memberships`, `Links`, `Folders`, `Billing`, `Reports`),
typically **15–40 `BaseModule` classes** for a full SaaS product.

Do **not** equate "one file" with "one `BaseModule` class":

- Turning every sub-workflow or screen helper into a registered `BaseModule`
  forces string lookups (`getModule('...')`), bloats the `ModuleManager` union
  type, and obscures real domain boundaries.
- Instead, give each domain module a **folder** with **one** `BaseModule` class
  that imports small, focused plain `.ts` files (150–400 lines each) beside it.

### Preventing circular ESM imports (`rules.ts` leaf DAG)

`@tundralibs/doctor` resolves runtime DI between service instances, **not**
JavaScript's static ESM `import` evaluation order. If `Billing.ts` imports
`Payments.ts` and `Payments.ts` imports a `const` from `Billing.ts`, JavaScript
hits the Temporal Dead Zone (`ReferenceError: Cannot access '...' before
initialization`) before Doctor ever runs.

Enforce a strict 3-level DAG inside every module folder:

```text
rules.ts          (leaf: module-local constants, shared types, row predicates — imports NO siblings)
   ▲
sub-files.ts      (Payments.ts, Checkout.ts — import rules.ts / lib / models, NEVER Billing.ts)
   ▲
Billing.ts        (root BaseModule — imports sub-files & rules.ts)
```

- **Generic helpers** (`formatMoney`, `parseSwitch`, `parseIds`) belong in a
  shared `lib/` helper, never duplicated across module `rules.ts` files.
- **Cross-module schema states** (e.g. live subscription statuses) belong next to
  the entity in `core/models/`.
- Use `import type` for TypeScript-only references — erased at compile time, so
  they never create runtime cycles.

---

## 3. Isolated DI per `ModuleManager` (multi-app & Workers safe)

Do **not** stock core singletons on Doctor's global container or rely on
`setContainerProvider(() => coreContainer)`. Every `Application.initialize()`
in `@tundralibs/rapid` sets Doctor's container provider to its own
`app.container`. In a multi-app process or Cloudflare Worker (`bootCore()`
followed by `Application.initialize()` for `api`, `admin`, and `web`), global
`setContainerProvider()` gets overwritten and lazy `getModule()` calls fail.

Instead, create a dedicated `Doctor.createContainer()` per `ModuleManager` and
bind it in a `WeakMap`:

```ts
// Needs a separate install: deno add @tundralibs/doctor
import {
  Doctor,
  type DoctorContainer,
  type Label,
  label,
} from '@tundralibs/doctor';
import { BaseModule, ModuleManager } from '@tundralibs/modulator';

const CONTAINERS = new WeakMap<object, DoctorContainer>();

export function bindCoreContainer(
  manager: object,
  container: DoctorContainer,
): void {
  CONTAINERS.set(manager, container);
}

export function dispenseFrom<T>(manager: object, token: Label<T>): T {
  const container = CONTAINERS.get(manager);
  if (!container) {
    throw new Error('ModuleManager was not initialized via bootCore()');
  }
  return container.dispense(token);
}

const ConfigToken = label<{ appName: string }>('CoreConfig');

abstract class ProductModule<
  E extends object = Record<never, never>,
> extends BaseModule<E> {
  protected readonly _config = dispenseFrom(this._app, ConfigToken);
}

class Health extends ProductModule {
  public static readonly module = 'app:Health';
  public appName(): string {
    return this._config.appName;
  }
}

const container = Doctor.createContainer();
container.stock(ConfigToken, { appName: 'demo' });
const modules = ModuleManager.from([Health]);
bindCoreContainer(modules, container);

modules.getModule('app:Health').appName(); // 'demo'
```

In `bootCore()`, wrap resource initialization (DB connect, cache, migrations)
in `try/catch` so any partial-boot failure closes everything opened so far, and
return `{ modules, db, config, close() }` where `close()` drains
`await modules.idle(5_000)` before disconnecting the database and cache.

---

## 4. Request context, transactions, and caller parity

A `BaseModule` instance lives for the lifetime of the `ModuleManager`. Never
store `caller`, `requestId`, or a DB transaction on `this` fields — read them
through getters backed by `@tundralibs/ambient`:

```ts
// Needs a separate install: deno add @tundralibs/ambient
import { ambient } from '@tundralibs/ambient';
import { BaseModule, ModuleError } from '@tundralibs/modulator';

type Caller = {
  readonly kind: 'user' | 'apikey' | 'system';
  readonly id: string;
  readonly permissions: readonly string[];
};

const CODES = {
  UNAUTHENTICATED: 'Authentication required',
  FORBIDDEN: 'Missing permission: ${permission}',
} as const;

class AppError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}

abstract class ProductModule<
  E extends object = Record<never, never>,
> extends BaseModule<E> {
  protected get _caller(): Caller | undefined {
    return ambient.get()?.caller as Caller | undefined;
  }

  protected _require(permission: string): Caller {
    const caller = this._caller;
    if (!caller) throw new AppError('UNAUTHENTICATED', { module: this.name });
    if (
      caller.kind !== 'system' && !caller.permissions.includes(permission)
    ) {
      throw new AppError('FORBIDDEN', { module: this.name, permission });
    }
    return caller;
  }
}
```

### One action = one module method across every app

Console, HQ, Partners, REST API, and MCP tools must call the **same** module
method for the same business action (e.g. `Links.create`, `Folders.create`).
Differences between apps or caller roles are enforced via **caller context and
permissions** (omitting or restricting options), never by creating parallel
app-specific modules (`createLinkHQ`, `OwnSpace.createFolder`) that drift apart.

For cross-module events (`static events` / `static hears`), remember that
`ModuleManager` delivers events **in-process**:

- Use `static hears` for in-process domain reactions (audit logs, counters,
  cache invalidation), wrapped with
  `modules.wrapHearers((run) => ambient.run({ caller: SYSTEM }, run))`.
- For async work handled by a separate worker process, write a job/outbox row
  to the database or push to a queue.

---

## 5. Wiring into apps, workers, and CLI scripts

- **rAPId apps (`apps/api`, `apps/web`, `apps/admin`):** Wire `ambient`,
  `app.mapError()`, and `app.onStop(() => core.close())` once in
  `apps/_shared/createApp.ts`. See
  [rAPId](../../rapid/README.md) and
  [rAPId Migration](../../rapid/docs/Rapid-Migration.md) for the transport
  bridge and built-in middleware checklist.
- **Background workers (`apps/worker`):** Boot `core/` with `bootCore()`,
  schedule jobs with `@tundralibs/cronus` inside
  `ambient.run({ caller: SYSTEM }, ...)`, and on `SIGINT`/`SIGTERM` stop the
  scheduler and `await core.close()`.
- **CLI scripts (`core/cli/`):** Run migrations, seeds, and one-off backfills
  directly against `bootCore()` without starting an HTTP server.
- **Cloudflare Workers (`worker.ts`):** Import `@tundralibs/norm/core` plus
  `@tundralibs/norm/engines/d1` (with `keyDerivation: 'HKDF'`), boot one shared
  `core`, mount `api`/`admin`/`web` `Application` instances with
  `server: { enabled: false }`, and dispatch by path to `app.fetch(request)`.

---

## 6. Shared UI design system parity (`ui/`)

When multiple apps render HTML (`apps/web`, `apps/admin`, `apps/partners`):

- Put shared design tokens (`tokens.css` / `theme.css`), document shells,
  layouts, and cross-app components in a sibling `ui/` package built on
  `@tundralibs/ui` and `@tundralibs/rapid/ui`.
- Apps compose pages from `ui/` and pass capability flags to hide unavailable
  controls per caller role — never duplicating forms, tables, or CSS per app.
- Add a small `ui/rules.test.ts` that scans `apps/*` and fails if an app adds
  its own `.css` file, inline `style=` attribute, or hardcoded hex color.

---

## 7. Testing

- **Domain unit tests (`core/modules/*.test.ts`):** Use `harness()` and `stub()`
  from `@tundralibs/modulator/testing`, bind a fresh per-test `DoctorContainer`,
  and wrap calls in `ambient.run({ caller }, ...)`.
- **App integration tests (`apps/*/*.test.ts`):** Use `client(app)` from
  `@tundralibs/rapid/testing` to verify status codes, auth/CSRF, `mapError()`,
  and response schemas.
- **Guardrail tests:** Keep one test asserting `core/` never imports
  `@tundralibs/rapid` or `@tundralibs/ui`, and one asserting `bootCore()` +
  `Application.initialize()` does not break lazy `getModule()` DI.

## Related guides

- [Handling access](./Modulator-Access.md)
- [Shared items and their lifetimes](./Modulator-Lifetimes.md)
- [rAPId](../../rapid/README.md)
- [NORM Guide](../../norm/docs/NORM-Guide.md)
