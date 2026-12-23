# TundraLibs

A suite of independent, cross-runtime TypeScript libraries — every
package works identically on **Deno**, **Bun** and **Node.js**, and most
also run on **Cloudflare Workers** and in the **browser** (see
[Runtime support](#runtime-support)). Published to
[JSR](https://jsr.io) under the `@tundralibs` scope.

They cover databases (an ORM, a query language, and connection drivers
for PostgreSQL, MariaDB, SQLite, MongoDB, Redis, and Memcached), schema
validation, structured logging, distributed tracing, Prometheus metrics,
authentication, caching, dependency injection, HTTP routing, an
application framework that binds them together, cryptography, and ID
generation — each independent and dependency-light.

[![Deno 2.0+](https://img.shields.io/badge/Deno-2.0+-000000?logo=deno)](#runtime-support)
[![Bun 1.0+](https://img.shields.io/badge/Bun-1.0+-f9f1e1?logo=bun)](#runtime-support)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22+-339933?logo=node.js&logoColor=white)](#runtime-support)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)](#runtime-support)
[![Browser](https://img.shields.io/badge/Browser-4285F4?logo=googlechrome&logoColor=white)](#runtime-support)

[![CI](https://github.com/TundraSoft/TundraLibs/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TundraSoft/TundraLibs/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/TundraSoft/TundraLibs/graph/badge.svg)](https://codecov.io/gh/TundraSoft/TundraLibs)
[![Quality Gate Status](https://sonarcloud.io/api/project_badges/measure?project=TundraSoft_TundraLibs&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=TundraSoft_TundraLibs)

## Packages

<!-- workspace:packages:start -->

- **[Ambient](packages/ambient/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/ambient)](https://jsr.io/@tundralibs/ambient) — Cross-runtime request-scoped context over AsyncLocalStorage — correlation/trace ids and custom fields that survive await, no threading
- **[Cacher](packages/cacher/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/cacher)](https://jsr.io/@tundralibs/cacher) — Cross-runtime caching with a unified API over Memory, Redis, Memcached and Cloudflare Workers KV engines
- **[compat](packages/compat/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/compat)](https://jsr.io/@tundralibs/compat) — Compatibility layer smoothing API differences across Deno, Bun, and Node.js
- **[Cronus](packages/cronus/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/cronus)](https://jsr.io/@tundralibs/cronus) — Cross-runtime minute-resolution cron scheduler — tick-and-match (impossible expressions never crash), per-job overlap prevention, cron/run-once/run-now triggers.
- **[crypt](packages/crypt/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/crypt)](https://jsr.io/@tundralibs/crypt) — Cross-runtime cryptography — hashing, AES/RSA encryption, HMAC/RSA/ECDSA/Ed25519 signing, JWT, OTP, key derivation, and secure random
- **[Doctor](packages/doctor/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/doctor)](https://jsr.io/@tundralibs/doctor) — Lightweight dependency injection with Singleton, Scoped, and Transient vial lifecycles — TC39 decorators, typed inject() tokens, no reflect-metadata
- **[drivers](packages/drivers/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/drivers)](https://jsr.io/@tundralibs/drivers) — Cross-runtime connection drivers for SQL (PostgreSQL, MariaDB/MySQL, SQLite), MongoDB, Redis, and Memcached — plus edge/serverless HTTP dialects (Neon, Turso, Cloudflare D1)
- **[Guardian](packages/guardian/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/guardian)](https://jsr.io/@tundralibs/guardian) — Schema validation for TypeScript — strict at compile time, forgiving at API boundaries
- **[ID](packages/id/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/id)](https://jsr.io/@tundralibs/id) — Cross-runtime ID generators — NanoID, CUID/CUID2, ULID, MongoDB ObjectID, and sequential/simple IDs
- **[Mail](packages/mail/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/mail)](https://jsr.io/@tundralibs/mail) — Cross-runtime IMAP client and MIME parser (RFC 9051, RFC 5322, RFC 2045-2049, RFC 2047, RFC 2231) for Deno, Bun, Node.js and Cloudflare Workers — read a mailbox over TLS, parse raw messages into headers, text, HTML and attachments
- **[MetroMan](packages/metro-man/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/metro-man)](https://jsr.io/@tundralibs/metro-man) — Prometheus-compatible in-process metrics: Counter, Gauge, Histogram, Summary, and a central registry (MetroMan).
- **[Modulator](packages/modulator/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/modulator)](https://jsr.io/@tundralibs/modulator) — Business code as modules for Deno, Bun, Node.js, Cloudflare Workers and browsers: published methods with permissions and guardian input schemas, typed events, cron jobs, units of work and a JSON spec, run from code, a command line or agent (MCP) tools.
- **[NORM](packages/norm/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/norm)](https://jsr.io/@tundralibs/norm) — Typed, cross-runtime ORM over OQL and drivers — one schema drives types, validation, relations, migrations, and at-rest column encryption
- **[OQL](packages/oql/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/oql)](https://jsr.io/@tundralibs/oql) — Object Query Language — type-safe, database-agnostic query definitions
- **[Pact](packages/pact/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/pact)](https://jsr.io/@tundralibs/pact) — Permissions, Authentication, Control & Tokens — a transport-agnostic authentication & authorization toolkit: RBAC BigInt-bitmask permissions, JWT & opaque sessions with refresh-token rotation, passkeys (WebAuthn/FIDO2), four credential schemes (password, bearer, API keys, HMAC), TOTP MFA, an OAuth2/OIDC client, and drop-in middleware for express/fastify/oak/hono — all over flat bring-your-own-storage hooks
- **[RadRouter](packages/radrouter/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/radrouter)](https://jsr.io/@tundralibs/radrouter) — Compressed radix-tree HTTP router — typed parameters, greedy patterns, versioned endpoints, generic middleware
- **[Rapid](packages/rapid/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/rapid)](https://jsr.io/@tundralibs/rapid) — rAPId — config-driven application framework: HTTP routes and WebSocket commands behind one middleware onion, a bridge to modulator's business modules, an HTML-over-the-wire UI layer, native observability (slogger, tracer, ambient correlation) and pact authentication.
- **[RESTler](packages/restler/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/restler)](https://jsr.io/@tundralibs/restler) — Cross-runtime REST API client base class for building typed per-vendor SDKs on Deno, Bun, and Node.js
- **[RPC](packages/rpc/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/rpc)](https://jsr.io/@tundralibs/rpc) — Remote Procedure Call + pub/sub framework over WebSocket — typed request/response, channels, middleware, and pluggable adapters
- **[Slogger](packages/slogger/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/slogger)](https://jsr.io/@tundralibs/slogger) — Cross-runtime structured logging that fans one record out to many formats in-process — console, JSON, syslog, file, HTTP, TCP, or any custom handler
- **[Tracer](packages/tracer/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/tracer)](https://jsr.io/@tundralibs/tracer) — Cross-runtime distributed tracing — W3C Trace Context propagation, automatic span nesting via ambient async context, pluggable samplers and exporters
- **[utils](packages/utils/README.md)** [![JSR](https://jsr.io/badges/@tundralibs/utils)](https://jsr.io/@tundralibs/utils) — Core TypeScript building blocks — the typed Options + Events base class, BaseError, Singleton, and shared helpers (config/env, memoize, IP/subnet, free-port)

<!-- workspace:packages:end -->

Each package's README is its main documentation; deeper guides live in
the [wiki](https://github.com/TundraSoft/TundraLibs/wiki).

## Looking for a familiar tool?

Coming from another ecosystem? Here's the TundraLibs equivalent of tools
you may already know — every one is cross-runtime (Deno, Bun, Node).

| If you want…                                                         | Reach for               |
| -------------------------------------------------------------------- | ----------------------- |
| A **Zod / Yup / Joi** alternative (schema validation)                | `@tundralibs/guardian`  |
| A **Prisma / Drizzle / TypeORM** alternative (ORM)                   | `@tundralibs/norm`      |
| A **Knex**-style query builder (SQL + MongoDB)                       | `@tundralibs/oql`       |
| Unified **pg / mysql2 / ioredis / mongodb** connection drivers       | `@tundralibs/drivers`   |
| An **InversifyJS / tsyringe** alternative (dependency injection)     | `@tundralibs/doctor`    |
| A **Winston / Pino** alternative (structured logging)                | `@tundralibs/slogger`   |
| An **OpenTelemetry**-style tracing SDK                               | `@tundralibs/tracer`    |
| A **prom-client** alternative (Prometheus metrics)                   | `@tundralibs/metro-man` |
| A **node-cron / croner** alternative (cron scheduler)                | `@tundralibs/cronus`    |
| **nanoid / uuid / cuid / ulid / ObjectID** in one library            | `@tundralibs/id`        |
| A **Keyv / node-cache** alternative (Memory/Redis/Memcached)         | `@tundralibs/cacher`    |
| A **jose / bcrypt / node:crypto** toolkit (JWT, OTP, AES, hashing)   | `@tundralibs/crypt`     |
| A **Passport / Lucia / Auth.js** alternative (auth)                  | `@tundralibs/pact`      |
| An **Axios / Ky**-style base for building typed API SDKs             | `@tundralibs/restler`   |
| A **socket.io**-style typed RPC + pub/sub over WebSocket             | `@tundralibs/rpc`       |
| A **find-my-way**-style radix-tree HTTP router                       | `@tundralibs/radrouter` |
| An **Express / Fastify / Hono / NestJS** alternative (app framework) | `@tundralibs/rapid`     |
| An **AsyncLocalStorage / cls-hooked** request context                | `@tundralibs/ambient`   |

## Runtime support

Every package runs on **Deno**, **Bun** and **Node.js**. Most also run on
**Cloudflare Workers** and in a **browser** — the exceptions are listed
below, along with exactly what is unavailable and why.

Verified by running each package's real operations on
`workerd 1.20260811.1` (`nodejs_compat`, compatibility date `2026-08-04`)
and in Chrome via Vite, not by inspecting imports.

| Package                                   | Deno | Bun | Node | Workers | Browser | Not available                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | :--: | :-: | :--: | :-----: | :-----: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ambient](packages/ambient/README.md)     |  ✅  | ✅  |  ✅  |   ✅    |   ❌    | **Browser:** no `AsyncLocalStorage`, so `createContext()` throws. `ambient.get()` outside a scope returns `undefined` rather than throwing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [cacher](packages/cacher/README.md)       |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | Memory engine works everywhere. **Workers:** Redis and Memcached connect directly on `cloudflare:sockets` via `compat/net` — no `nodejs_compat` flag needed. **Browser:** Memory only — Redis and Memcached need real TCP, which a browser does not have.                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| [compat](packages/compat/README.md)       |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | **Workers (since 2.6.0):** outbound TCP/TLS (`net.connect`/`upgradeTls`) runs directly on `cloudflare:sockets` — no `nodejs_compat` flag needed. File I/O under `/tmp` runs on `node:fs`, which does need `nodejs_compat` (`makeTempFile`/`makeTempDir` also need `{ allowEphemeral: true }`). `WebSocketServer.handleUpgrade()` works either way. Still unsupported: `net.listen()`, `./udp`, `./watch`, `WebServer.start()`/`.listen()`, `./cli`'s subprocess spawning, and `file`'s directory/copy/move/rename/`realPath`/`openFile` ops. **Browser:** all of the above throw, plus `./websocket` entirely; `./runtime`, `./fetch`, `./http`, `./path`, `./common` and `./permissions` work. |
| [cronus](packages/cronus/README.md)       |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [crypt](packages/crypt/README.md)         |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [doctor](packages/doctor/README.md)       |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [drivers](packages/drivers/README.md)     |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | Import engines by subpath. **Workers:** Postgres, Redis and Memcached connect directly on `cloudflare:sockets` via `compat/net` — no `nodejs_compat` flag needed. MariaDB also connects, but via a different path: `nodejs_compat` shims `node:net` for the third-party `mariadb` driver. The fetch-based `./d1`, `./neon` and `./turso` work unchanged. `./sqlite` needs a native binding (unavailable); `./mongo` is unverified — never tested on workerd. **Browser:** only `./d1`, `./neon` and `./turso` — the rest need real TCP or Node globals a browser doesn't have.                                                                                                                  |
| [guardian](packages/guardian/README.md)   |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [id](packages/id/README.md)               |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [metro-man](packages/metro-man/README.md) |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [norm](packages/norm/README.md)           |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | The root barrel registers six of the seven dialects — every one but `sqlite`, which needs its own `import '@tundralibs/norm/engines/sqlite'`. **Workers:** `./postgres` and `./maria` genuinely connect (same mechanisms as `drivers`, above), and so do the fetch-only `./d1`/`./neon`/`./turso`; `./mongo` is unverified, `./sqlite` never runs there. **Browser:** the barrel itself bundles fine (verified with a real esbuild build) — only the fetch-only trio can actually connect, since a browser has no raw sockets for `postgres`/`maria` to use.                                                                                                                                    |
| [oql](packages/oql/README.md)             |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [pact](packages/pact/README.md)           |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [radrouter](packages/radrouter/README.md) |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [rapid](packages/rapid/README.md)         |  ✅  | ✅  |  ✅  |   ⚠️    |   ❌    | **Workers:** serve through `app.fetch(request)` instead of `app.start()` — HTTP routes, middleware and the UI layer work; there is no listening socket, filesystem, so socket commands error if registered, file uploads are rejected with a typed 501, and the live bridge cannot connect. **Browser:** the target rapid serves pages _to_, not one it runs in — no server socket, so nothing to mount.                                                                                                                                                                                                                                                                                        |
| [restler](packages/restler/README.md)     |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| [rpc](packages/rpc/README.md)             |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | `Client` works everywhere. **Workers:** `Server` serves connections via `handleUpgrade(request)` from a `fetch` handler — commands, middleware and channels all work; cross-connection `publish()` fan-out does not (each connection is pinned to its own request's I/O context — the drop now surfaces via `onSendError` instead of vanishing silently), and real fan-out needs a Durable Object this package doesn't provide. `listen()`/`handlers()` still need a host runtime. **Browser:** `Server` cannot run at all — `Client` is what a browser uses. `./conformance` is test-only and never bundles.                                                                                   |
| [slogger](packages/slogger/README.md)     |  ✅  | ✅  |  ✅  |   ⚠️    |   ⚠️    | Console, Memory and HTTP handlers work everywhere. **Workers:** `TCPHandler` and `SyslogHandler`'s TCP transport connect via `compat/net`'s `cloudflare:sockets` — no `nodejs_compat` flag needed. `FileHandler` also works — reads/writes land in workerd's `/tmp` — but a record is gone by the very next request, not merely when the isolate eventually recycles; the handler detects this at open and warns once per instance. `SyslogHandler`'s UDP transport doesn't work (Workers has no UDP), and neither does its UNIX transport (`compat/net` disallows UNIX sockets on Workers). **Browser:** no filesystem or raw socket — File, TCP and Syslog all throw.                         |
| [tracer](packages/tracer/README.md)       |  ✅  | ✅  |  ✅  |   ✅    |   ⚠️    | **Browser:** manual `startSpan` + export and the read-only `active`/`get` degrade fine, but the ergonomic auto-nesting path — `startActiveSpan` / `run` and the `wrap` / `wrapClient` witnesses — throws, since a plain browser has no `AsyncLocalStorage`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| [utils](packages/utils/README.md)         |  ✅  | ✅  |  ✅  |   ✅    |   ✅    | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

✅ everything works · ⚠️ works with the limits noted · ❌ not supported

**Two things worth knowing.** Outbound TCP/TLS genuinely works on Cloudflare
Workers, confirmed two independent ways, with two different flag requirements:
`compat/net` connects directly on `cloudflare:sockets` (since 2.6.0) — no
`nodejs_compat` flag needed — which is what `postgres`/`redis`/`memcached` use;
a driver that manages its own sockets instead, like `drivers/maria`'s
third-party `mariadb` client, reaches the same result through Cloudflare's
`nodejs_compat` `node:net` shim, entirely independent of `compat`. Neither path
exists in a browser: no filesystem, no TCP and no UDP there — anything built on
those throws `UnsupportedRuntimeError` rather than failing silently.

## Installation

Packages are consumed from JSR in any runtime:

```bash
deno add @tundralibs/<package>      # Deno
bunx jsr add @tundralibs/<package>  # Bun
npx jsr add @tundralibs/<package>   # Node.js
```

## Development

```bash
git clone https://github.com/TundraSoft/TundraLibs.git
cd TundraLibs
bun install        # node_modules for the Bun/Node test runs

deno task test                                    # Deno test suite
bun test packages/                                # Bun
node --import tsx --test 'packages/**/*.test.ts'  # Node.js

deno task fmt && deno task lint && deno task check
```

Create or remove packages with the workspace tool (it also regenerates
every config that enumerates packages):

```bash
deno task workspace:add MyPkg
deno task workspace:remove mypkg
deno task workspace:sync
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the PR workflow (conventional
titles, one package per PR, squash merge) and
[SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Releases

Versioning, changelogs, tags, and JSR publishing are fully automated
from conventional commits (release-please maintains one release PR per
package). Contributors never bump versions by hand.

## License

[MIT](LICENSE)
