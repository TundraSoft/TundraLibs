/**
 * @fileoverview Project templates for `rapid init`, kept as plain,
 * EDITABLE string constants — one per file. `{{token}}` placeholders are
 * filled by {@link render}. {@link scaffold} assembles the file map for a
 * given set of answers (norm / ui toggles). No runtime prompt:
 * both `deno.json` and `package.json` are always written (every package in
 * this monorepo ships both), so nothing here branches on runtime. Edit the
 * strings below to change what a new project looks like.
 *
 * @module
 */

/** The choices `rapid init` gathers. */
import { RAPID_ERROR_CODES } from '../errors/mod.ts';
// norm's own AI guide content, imported rather than hand-copied, so a
// rapid+norm app's norm.agent.md can never drift from a standalone norm
// project's guide (unlike latestVersion.ts, this is CONTENT, not a CLI
// tool — the two CLIs otherwise stay independent).
import { AI_GUIDE_LINK, AI_GUIDE_SECTION } from '@tundralibs/norm/cli';

export type ScaffoldAnswers = {
  name: string;
  norm: boolean;
  /**
   * The UI layer: three-tier views (core + page layout + components),
   * a starter stylesheet under `public/`, `server.static` + `ui:` in the
   * config, and a templated home page.
   */
  ui?: boolean;
  /**
   * Add a `@tundralibs/modulator` domain module (`modules/`), the routes that
   * serve it, `app.mapError()` and `app.onStop()`.
   */
  modulator?: boolean;
  /** Generate a `Dockerfile` and `.dockerignore`. */
  docker?: boolean;
  /** Target runtime for the generated `Dockerfile` (default `'deno'`). */
  runtime?: 'deno' | 'bun' | 'node';
  /**
   * A vendor stylesheet filename under `public/vendor/` the core should
   * link BEFORE site.css — set by `init --with <css>` after a successful
   * self-host download (never a CDN link at runtime).
   */
  vendorCss?: string;
};

/** Replace every `{{key}}` in `tpl` from `vars`. */
export const render = (tpl: string, vars: Record<string, string>): string =>
  tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');

// ── templates ───────────────────────────────────────────────────────────

const GITIGNORE = `node_modules/
.env
*.log
/dist/
/coverage/
.rapid-uploads/
data/
`;

const APPLICATION_YAML =
  `# {{name}} — the \`Application\` config set. Every key except \`name\` is
# optional; the values below ARE rapid's defaults unless a comment says
# otherwise. Each comment says which part of rapid reads the key. Durations
# are SECONDS, sizes are BYTES. \`\${VAR}\` placeholders are filled from .env
# at load; an UNSET placeholder FAILS the boot — never commit secrets.
# Reference: docs/Rapid-Configuration.md in the @tundralibs/rapid package.
name: {{name}}
# DEVELOPMENT | PRODUCTION — error disclosure and the default log level
# (rapid defaults to PRODUCTION; a new project starts in DEVELOPMENT)
mode: DEVELOPMENT
# Signing key for signed cookies, session() and csrf() — at least 32 chars,
# from the environment. Uncomment once APP_SECRET is set: an unset
# placeholder is NOT a valid secret and fails validation at boot.
# secret: \${APP_SECRET}
# CLONE | PROTOTYPE | SHARE — how each invocation's ctx.state is built from app.state
stateMode: CLONE
# Graceful-shutdown drain window in SECONDS (1-30) — app.stop()
shutdownTimeout: 25
# Signals that stop the app, draining in-flight requests for shutdownTimeout
shutdownSignals: [SIGTERM, SIGINT]

headers: # header NAMES the core reads and stamps — one place, shared by custom middleware too
  requestId: x-request-id # inbound correlation id adopted per request (ctx.requestId), echoed on every response
  requestIdEcho: [] # extra response headers carrying the same id, e.g. [x-correlation-id]
  responseTime: x-response-time # "<ms>ms" on every response; false to omit

server:
  enabled: true # run the HTTP listener on this replica
  port: 3000 # 0 = OS-assigned (rapid's own default is 8008)
  hostname: localhost
  # unixSocketPath: /tmp/{{name}}.sock # replaces TCP — also REMOVE port/hostname above (mutually exclusive)
  # tls: # see @tundralibs/compat TLSOptions — inline PEM or file paths
  trustProxy: false # false | true | <reverse-proxy hop count> — ctx.remoteAddress, rateLimit() keys, x-forwarded-host
  maxBodySize: 1048576 # bytes, non-file bodies (0 disables) — ctx.payload / ctx.rawPayload (413 past it)
  metrics: false # app.meter + the metrics() endpoint; true = every family on, or pick families:
  # metrics: { requests: true, errors: true, sockets: true, middleware: true, bodies: true, ui: true, cache: true }
  autoHead: true # a HEAD route for every GET
  methodNotAllowed: false # 405 + Allow instead of 404 on a wrong method
  ignoreTrailingSlash: true # /users and /users/ are the same route
  requireResponse: true # every data route declares what it answers with (a schema or a reply kind); false turns the requirement off
  socketPath: /ws # websocket upgrade path for app.socket() commands and channels
  socketOrigins: [] # browser origins (https://spa.example) allowed to open the socket besides this host
  # static: # framework-served files on route miss (ui surface only); routes always win
  #   /public:
  #     root: ../public # relative to this config directory
  #     index: index.html # or false
  #     maxAge: 3600 # seconds → cache-control: public, max-age
  #     fingerprint: true # immutable ?v= URLs via view.asset()
  # api: # the API SURFACE — these requests get JSON only, pages are 404 there
  #   hosts: [api.example.com] # by hostname
  #   prefix: /api # by path — stripped before routing (/api/users → /users)
  #   trustForwardedHost: false # match hosts on x-forwarded-host (needs trustProxy too)
  paging: # ctx.args.paging — query (page, pagelimit|limit) wins over the headers; clamped, never throws
    pageHeader: x-page-number # read in; echoed out on a reply that sets paging
    sizeHeader: x-page-size # read in; echoed out likewise
    totalHeader: x-total-rows # response only — written when the handler counted
    defaultSize: 10
    maxSize: 1000 # larger requests are clamped
    maxPage: 1000
  query: # structural caps for the query-string parser (ctx.args.query → 400 RAPID_QUERY_INVALID)
    maxFilters: 50
    maxSorts: 5
    maxValueLength: 2048
    maxArrayItems: 100
  versioning: # how a route version is picked (a route's { version })
    mode: header # header | accept | path
# identifier: x-api-version # per mode: header name (default x-api-version) | accept vendor token | path regex (default '^/(v[0-9]+)(?=/|$)') — leave unset for the mode's default
# default: v1 # the version a request without one resolves to (rapid has no default)

uploads: # multipart file parts (ctx.payload / ctx.files)
  # path: ./uploads # default: a temp dir created at boot, removed at stop()
  maxSize: 10485760 # bytes per file (413 past it)
  maxFiles: 20 # file parts per request
  allowedExtensions: [] # FAIL-SAFE: nothing accepted until listed, e.g. [.png, .pdf] (415 otherwise)

logger: # @tundralibs/slogger options behind app.log (appName is the app name)
  access: # one access line per request / socket frame, level by outcome
    enabled: true # the access line only — error disclosure logging stays on
    skip: [
      /healthz,
      /metrics,
    ] # routed HTTP paths, exact or '<prefix>/*' (rapid's default is [])
    # slow: 2 # seconds — past it the line is a warn carrying slow: true
    client: false # remoteAddress/userAgent/referer — personal data, opt in
  # Syslog severity NUMBER: 0 EMERGENCY · 1 ALERT · 2 CRITICAL · 3 ERROR
  # · 4 WARNING · 5 NOTICE · 6 INFO · 7 DEBUG (names are not accepted)
  # (default: 7 DEBUG in DEVELOPMENT, 6 INFO in PRODUCTION — this project pins 7)
  level: 7
  # handlers: # default: one ConsoleHandler — 'logfmt' in DEVELOPMENT, 'standard' in PRODUCTION
  #   - { name: console, type: ConsoleHandler, level: 7, formatter: json } # level 0-7; standard | logfmt | json | compact
  # interpolateMessage: true # slogger message templating, passed through
  # sampling: { sampleRate: 1 } # slogger sampling, passed through

# Tracing is opt-in — uncomment to enable (spans per invocation, trace ids on log lines).
# tracer:
#   exporter:
#     type: CONSOLE # CONSOLE | OTLP (OTLP also takes baseURL + headers)
#   resource: { deployment.environment: production } # extra resource attributes

# The UI layer's DATA half — the code half (core, layout, view, errorTemplates,
# assets) is passed to Application.initialize({ ui }). See docs/Rapid-UI.md.
# ui:
#   enabled: true # false = never emit HTML (pages 404, every request is the api surface)
#   prefer: json # json | html — a templated route's default representation
#   runtimePath: /__rapid/ui.js # the swap runtime script
#   live: false # serve /__rapid/live.js (channels over the websocket)
#   history: false # serve /__rapid/history.js (push-state navigation)
#   csrfCookie: csrf # the cookie the runtime echoes as x-csrf-token
#   swapHeader: rapid-swap # a request carrying it gets the fragment
#   swapUnless: [] # header names whose presence cancels the swap (htmx: HX-Boosted)
#   redirectHeader: rapid-redirect # a swap reply's redirect target
#   noticeHeader: rapid-notice # a swap reply's notice, as JSON
#   noticeCookie: rapid-notice # carries a notice across a redirect (signed: needs secret)
#   compose: # caps for composed pages (routes declaring \`compose\`)
#     maxParts: 5 # a page declaring more parts fails the boot
#     concurrency: 4 # parts run at once
#     timeout: 2 # seconds a part may take before it answers a 504 envelope
`;

const PLAIN_ROUTE = `app.get('/', { response: Home }, () => ({
  content: { app: '{{name}}', ok: true },
}));`;

const GUARDIAN_IMPORT = `import { Guardian } from '@tundralibs/guardian';`;

const MAIN_PLAIN = `import { fileURLToPath } from 'node:url';
${GUARDIAN_IMPORT}
import { Application } from '@tundralibs/rapid';
import { health } from '@tundralibs/rapid/endpoints';

const configDir = fileURLToPath(new URL('./configs', import.meta.url));
// Exported for \`rapid access\` and \`rapid sdk\`, which read the app.
export const app = await Application.initialize(configDir);

// What the route answers with: checked in DEVELOPMENT, shown in the docs.
const Home = Guardian.object({
  app: Guardian.string(),
  ok: Guardian.boolean(),
});

${PLAIN_ROUTE}
app.get('/healthz', health()); // liveness — what \`rapid health\` probes

// Listen only when run directly: importing this file never starts a server.
if (import.meta.main) {
  await app.start();
  app.log.info(\`{{name}} listening on \${app.address}\`);
}
`;

// One test of the app's own route. `node:assert` needs no dependency.
const MAIN_TEST = `import assert from 'node:assert/strict';
import { client, describe, it } from '@tundralibs/rapid/testing';
import { app } from './main.ts';

const NAME = '{{name}}';

describe('app', () => {
  it('answers on /', async () => {
    const res = await client(app).get('/');
    assert.equal(res.status, 200);
    {{homeAssert}}
    await app.stop();
  });
});
`;

// Same shape as `norm init`'s own db.ts/Norm.yaml (duplicated, not
// imported — the two CLIs stay independent, same as latestVersion.ts
// already being duplicated between them). Dialect-agnostic on purpose:
// the dialect is DATA (configs/Norm.yaml), never code here — switching
// databases never touches this file.
const DB =
  `// sqlite registers via its own import (the other dialects come from the
// barrel norm's root import already pulls in).
import '@tundralibs/norm/engines/sqlite';
import { fileURLToPath } from 'node:url';
import { Norm } from '@tundralibs/norm';
import { loadConfig } from '@tundralibs/utils';
import { AppSchema } from './models/mod.ts';

const configDir = fileURLToPath(new URL('./configs', import.meta.url));
const config = await loadConfig({ path: configDir, env: true });

/** One connected Norm instance for the app. */
export const norm = new Norm({ database: config.get('norm.NORM_DB') });
await norm.connect();
export const db = norm.use(AppSchema);
`;

/** Same content as `norm init`'s own NORM_YAML — see that file for the
 * per-dialect field verification notes. */
const NORM_YAML =
  `# Read by db.ts via @tundralibs/utils' loadConfig() — this file becomes
# config set 'norm' (basename, lowercased); \${VAR} placeholders resolve
# from a sibling .env when present. To switch dialects: set \`dialect:\`
# below and add that dialect's fields (shared network fields are listed
# once further down, then each dialect's own on top of those) — db.ts
# never changes either way.

NORM_DB:
  dialect: sqlite # postgres | maria | mongo | neon | turso | d1
  path: ./data
  # readonly: false
  # create: true

# --- postgres / maria / mongo / neon share these network fields ---
#   host: \${DB_HOST}
#   username: \${DB_USERNAME}
#   password: \${DB_PASSWORD}
#   database: \${DB_NAME}

# -- postgres --
#   port: 5432
#   # also: applicationName, statementTimeoutMs, allowCleartextPassword
#   # the driver asks for a UTC session at connect; to keep the server's
#   # zone: allowNonUtcTimeZone: true

# -- maria (MySQL / MariaDB) --
#   port: 3306

# -- mongo --
#   port: 27017
#   # or, instead of host/username/password/database above:
#   # uri: \${MONGO_URI}

# -- neon (Postgres over HTTP — edge/Workers-safe) --
#   # host is required, port is unused
#   # or, instead of username/password/database above:
#   # connectionString: \${NEON_CONNECTION_STRING}

# --- sqlite (in-memory, e.g. for tests) — no network fields at all ---
#   path: ':memory:'

# --- turso (libSQL over HTTP — edge/Workers-safe) — its own shape ---
#   url: \${TURSO_URL}
#   authToken: \${TURSO_AUTH_TOKEN}

# --- d1 (Cloudflare D1 over HTTP — edge/Workers-safe) — its own shape ---
#   accountId: \${D1_ACCOUNT_ID}
#   databaseId: \${D1_DATABASE_ID}
#   apiToken: \${D1_API_TOKEN}
`;

// What `norm generate` writes for DESIGN, to the byte: it replaces only files
// whose hash still matches. `cli.test.ts` runs it to compare.
const GENERATED =
  `// Generated by \`norm generate\` from a design file. Change the design file
// and run \`norm generate\` again instead of editing this file.
`;

const MODEL_SAMPLE = `${GENERATED}// norm-generate-hash: 66dfb1156e8e54f5
import { Column, Entity } from '@tundralibs/norm/definition';

export const Users = Entity('users', {
  id: Column.uuid().default({ $$_expression: 'UUID' }),
  email: Column.varchar(255),
  createdAt: Column.timestamp(),
}, { pk: ['id'] });
`;

const MODELS_BARREL = `${GENERATED}// norm-generate-hash: 83a6141248018121
import { Schema } from '@tundralibs/norm/definition';
import { Users } from './Users.ts';

export const AppSchema = Schema('App', { Users });
`;

const DESIGN = {
  format: 1,
  name: 'App',
  entities: [
    {
      key: 'Users',
      name: 'users',
      columns: [
        { name: 'id', use: 'uuid', default: { expression: 'UUID' } },
        { name: 'email', use: 'varchar', length: 255 },
        { name: 'createdAt', use: 'timestamp' },
      ],
      pk: ['id'],
    },
  ],
};

// No runtime prompt — both manifests are always written (every package in
// this monorepo ships both), so nothing here branches on runtime.
// {{normDenoImports}}/{{normPackageDeps}}/{{checkTargets}} are '' unless
// --norm (computed once in scaffold(), same mechanism as
// {{aiUi}} — no post-hoc regex patch).
// "nodeModulesDir": "none" keeps Deno on its global cache. Unset, the
// package.json makes Deno expect npm to have filled node_modules; "auto"
// writes Deno's own layout there, which `npm install` then fails on.
// No "name": without "exports", Deno warns about it on every task.
const DENO_JSON = `{
  "nodeModulesDir": "none",
  "tasks": {
    "dev": "deno run -A --watch main.ts",
    "start": "deno run -A main.ts",
    "routes": "deno run -A jsr:@tundralibs/rapid/cli routes main.ts",
    "upgrade": "deno run -A jsr:@tundralibs/rapid/cli upgrade",
    "test": "deno test -A",
    "fmt": "deno fmt",
    "lint": "deno lint",
    "check": "deno check {{checkTargets}}"{{normDenoTasks}}
  },
  "imports": {
    "@tundralibs/guardian": "jsr:@tundralibs/guardian@^1",
    "@tundralibs/rapid": "jsr:@tundralibs/rapid{{rapidSpec}}"{{normDenoImports}}{{modulatorDenoImports}}
  },
  "fmt": {
    "singleQuote": true,
    "proseWrap": "preserve",
    "exclude": [{{normFmtExclude}}"public/vendor/"]
  }
}
`;

// Bun users bypass this file entirely (`bun --watch main.ts`, `bun test` —
// bun runs .ts natively, no loader needed) — these scripts target Node.
const PACKAGE_JSON = `{
  "name": "{{name}}",
  "type": "module",
  "engines": { "node": "^22.18.0 || >=24.2.0" },
  "scripts": {
    "dev": "node --import tsx --watch main.ts",
    "start": "node --import tsx main.ts",
    "routes": "node --import tsx node_modules/@tundralibs/rapid/cli/mod.ts routes main.ts",
    "upgrade": "node --import tsx node_modules/@tundralibs/rapid/cli/mod.ts upgrade",
    "test": "node --import tsx --test \\"**/*.test.ts\\""{{normPackageScripts}}
  },
  "dependencies": {
    "@tundralibs/guardian": "npm:@jsr/tundralibs__guardian@^1",
    "@tundralibs/rapid": "npm:@jsr/tundralibs__rapid{{rapidSpec}}",
    "tsx": "^4"{{normPackageDeps}}{{modulatorPackageDeps}}
  }
}
`;

const README = `# {{name}}

A [rAPId](https://jsr.io/@tundralibs/rapid) application.

## Run

- Deno: \`deno task dev\`
- Node: \`npm run dev\`
- Bun: \`bun --watch main.ts\`

Node must be 22.18 or later in the 22 line, or 24.2 or later: \`main.ts\`
starts the app under \`import.meta.main\`, which other versions do not have.

## Tasks

- \`dev\` / \`start\` — run the app (Deno/Node; Bun runs \`main.ts\` directly,
  see above)
- \`test\` — Deno: \`deno task test\`; Node: \`npm test\`; Bun: \`bun test\`
- \`routes\` — list every route: verb, path, surface and access
- \`upgrade\` — bump \`@tundralibs/*\` to the latest release{{readmeExtras}}
`;

const RAPID_AGENT_MD = `# rapid — AI guide

The full reference for \`@tundralibs/rapid\` — generated by \`rapid init\`/
\`upgrade\`. Regenerated in full every time; never hand-edit this file.
Project-specific notes go in \`AGENTS.md\` instead.

## Already built — check here before writing it yourself

Agents most often re-implement these: request ids, response-time headers
and access logs (core config — \`headers\`, \`logger.access\`); CORS, rate
limiting, CSRF, sessions, security headers, compression, ETag,
idempotency and timeouts (the middleware catalog below); authentication
and per-route \`access\` strings (\`app.auth\`); paging headers (return
\`paging\` beside \`content\`) and list filtering/sorting (the query grammar
already parsed into \`ctx.args.query\`); route caching (\`cache\`); health,
readiness, metrics, OpenAPI and an API docs page (\`endpoints\`); uploads;
websockets with pub/sub channels; DI (\`app.container\`, \`inject\`); and
the test client (\`@tundralibs/rapid/testing\`).

## Package layout (subpaths)

\`@tundralibs/rapid\` is the root (\`Application\`, \`RapidError\`, the middleware
factories, binders, \`validated\`). The rest by concern:
\`@tundralibs/rapid/context\` (\`HTTPContext\` / \`SOCKETContext\`
and their init types), \`@tundralibs/rapid/binders\` (\`param\`, \`payload\`, … for
\`bind\`), \`@tundralibs/rapid/middlewares\` (+ \`/pact\`), \`@tundralibs/rapid/endpoints\`,
\`@tundralibs/rapid/mcp\` (\`mcp(app, { path })\`: tools and prompts for AI
clients, each an action with its own \`access\`), \`@tundralibs/rapid/errors\`
(\`RapidError\`, \`RAPID_ERROR_CODES\`, \`asValidationError\`),
\`@tundralibs/rapid/testing\`, \`@tundralibs/rapid/types\` (every public type),
\`@tundralibs/rapid/ui\` (\`html\`, \`raw\`, \`template\`, \`when\`, \`each\`, the form
helpers) and \`@tundralibs/rapid/cli\`.

## How this app is built

- **One entry point.** \`Application.initialize(source)\` is the ONLY way to make
  an app (the constructor is private). \`main.ts\` passes the \`configs/\`
  directory, so \`configs/Application.yaml\` supplies the options and every other
  config file in that directory stays readable via \`app.config\` / \`ctx.config\`
  (set name = lowercased file name, keys case-sensitive). On Cloudflare Workers
  a Worker entry you write yourself passes the options inline instead. Never construct
  \`new Application()\`; register everything before \`app.start()\` (or the first
  \`app.fetch()\`).
- **Only rapid's own options go in \`configs/Application.yaml\`.** A key that is
  not an option stops the boot in DEVELOPMENT, naming it; put your own
  settings in another file in \`configs/\` and read them through \`app.config\`.
- **\`configs/Application.yaml\` is annotated** — every key carries a comment
  saying what reads it. A wrong value fails the boot with \`RAPID_CONFIG\` naming
  the key; nothing fails on the first request. Durations are SECONDS, sizes
  are BYTES. \`\${VAR}\` placeholders come from \`.env\`; an UNSET placeholder
  FAILS the boot naming the file and the variable (the factory option
  \`placeholders: 'literal' | 'empty'\` opts out), so keep \`secret:
  \${APP_SECRET}\` commented until the variable exists. \`mode\` defaults to \`PRODUCTION\` (opaque 500s); a new project starts
  in \`DEVELOPMENT\`.
- **Routes are radrouter-native.** Path params are COLON-WRAPPED: \`/users/:id:\`,
  never express-style \`:id\`. \`app.get/post/put/patch/delete(path, [options],
  ...middleware, handler)\` — the handler is always last; \`path\` may be a
  list; \`app.group(prefix, options?, ...middleware)\` gives several routes one
  prefix, options and middleware; \`options\` is
  \`{ response, version?, access?, cache?, apiOnly?, uiOnly?, template?,
  layout?, compose?, openapi?, bind? }\`. \`app.route(method, path, …)\` for other methods.
  **Every route that answers data declares \`response\`** — a guardian schema
  for JSON, or \`'none'\` / \`'text'\` / \`'bytes'\` / \`'stream'\` / \`'redirect'\`
  for a reply that is not JSON; \`{ body, status?, type? }\` documents a \`201\`
  or a \`text/csv\` reply (the handler still sends both). A route without one stops the boot in
  DEVELOPMENT (\`server.requireResponse: false\` turns that off). Not asked
  of a \`uiOnly\` route or a \`prefer: 'html'\` page with no \`server.api\`.
  With \`server.api\` configured, every route answers on BOTH surfaces
  unless it says \`apiOnly: true\` / \`uiOnly: true\` (\`onlyApi()\` only scopes
  where middleware runs — it is not access control). A \`HEAD\` route is synthesised for every \`GET\`; a trailing
  slash is ignored; \`405 + Allow\` needs \`server.methodNotAllowed: true\`.
- **Binders name what a handler needs.** With \`bind: [...]\` in the options the
  handler gets those values, in order, instead of \`ctx\`:
  \`app.put('/users/:id:', { bind: [param('id'), payload(User)], response: User },
  (id, user) => …)\`. From \`@tundralibs/rapid/binders\` (also the root unless
  noted): \`param(name, schemaOrValidate?)\`, \`payload(schemaOrValidate?)\` (a
  schema OBJECT also documents the body; \`{ unknown: 'drop' | 'reject' }\`
  handles keys it does not list; \`{ parse: { api: true, ui: false } }\` hands a
  page its raw body for formState), \`query(validate?)\` (the \`$op\` grammar,
  for lists) or \`query(Schema)\` (flattened by \`flatQuery\`, for a page's plain
  parameters), \`paging()\`, \`header(name)\`, \`cookie(name)\`,
  \`auth(validate?)\`, \`session()\` (binders subpath only — the root exports the
  middleware), \`connection()\` (socket only), \`config('set.key')\`,
  \`state(key, validate?)\`, \`surface()\` (\`'api'\` | \`'ui'\`),
  \`clientAddress()\` (the trusted address). Without a validator \`param\` is
  \`string\` and \`payload\` is \`unknown\`.
- **A handler returns the reply.** Return \`{ content, status?, headers? }\`
  (\`content\` is a string, a plain object → JSON, a \`Uint8Array\`, or a
  \`ReadableStream\` / async iterable to stream). HTTP replies may also carry
  \`cookies: [...]\` and \`redirect: '/path'\` (302; \`{ url, permanent }\` for
  301); both are ignored on SOCKET. A redirect written as a path may not
  resolve to another origin (\`//host\` is refused) — write the full URL to
  leave the site on purpose. Set a status without a body via \`ctx.response\`.
- **Lists: return \`paging\` beside the content.** \`return { content: rows,
  paging: { total } }\` — HTTP sets the \`x-page-number\` / \`x-page-size\` /
  \`x-total-rows\` headers (\`server.paging\`), a template gets \`view.paging\`,
  a socket frame carries it; never wrap rows in your own envelope. The
  request window is already parsed into \`ctx.args.paging\` (\`page\`,
  \`size\`, defaulted and clamped), and \`?status=eq:active&sort=createdAt:desc\` into
  \`ctx.args.query\` (\`filters: { status: { $eq: 'active' } }\`, \`sorting\`;
  ops \`eq/ne/gt/gte/lt/lte/like/ilike/null/in/nin\`, \`field=[a,b]\` = \`$in\`)
  — map it onto your query instead of parsing the URL.
- **Shutdown, DI, uploads.** \`shutdownSignals\` in Application.yaml (set
  to SIGTERM and SIGINT here) makes a signal call \`app.stop()\`, which
  drains for \`shutdownTimeout\`; without the key rapid binds no signal.
  Scope implementations per app with \`app.container.stock(Token, impl)\` and
  resolve them with \`inject(Token)\` (\`@tundralibs/doctor\`) inside handlers.
  Uploads are refused (415) until \`uploads.allowedExtensions\` lists the
  types; \`ctx.files\` are TEMP paths deleted after the response — persist
  them yourself. \`app.on('start' | 'stop' | 'error', fn)\` for lifecycle;
  \`Application.initialize(source, defaultState)\` seeds typed \`ctx.state\`.
- **Middleware is universal.** \`app.use(mw)\` runs on HTTP requests, socket
  frames, as an onion in registration order; per-route
  middleware sits between the path and the handler. Narrow with \`ctx.type\`
  (\`'HTTP' | 'SOCKET'\`), \`onlyHTTP\` / \`onlySOCKET\` (skip elsewhere) or
  \`guardHTTP\` / \`guardSOCKET\` (reject elsewhere — use these for auth), and by HTTP surface with \`onlyApi\` / \`onlyUi\`. Set
  headers BEFORE \`next()\` if they must survive an error; read the reply after
  \`next()\` via \`ctx.response\` / \`ctx.status\` / \`ctx.responseHeaders\`.
  Short-circuit by assigning \`ctx.response\` and not calling \`next()\`:
  \`ctx.response = ctx.redirect('/login')\`. A middleware's return value is
  ignored.
- **Errors:** throw \`new RapidError(code, { message?, details?, debug? })\` for
  a known condition — the code maps to the status and a client-safe message. An
  unknown throw is an opaque 500 by design, and so is a domain error whose
  code is not a \`RAPID_*\` code: map them all in ONE place, before start:
  \`app.mapError((error) => error instanceof ShopError ? new RapidError(
  'RAPID_NOT_FOUND', { message: error.message, cause: error }) : undefined)\`.
  It covers routes, socket commands, composed parts and \`mcp()\` tools; apps
  cannot register new codes. A \`@tundralibs/guardian\` failure is
  automatically a 400; wrap any OTHER validator in \`validated()\` for the same.
  \`redirect: '/path'\` on the error sends a browser there on a GET or HEAD.
  4xx \`message\`/\`details\` are PUBLIC in PRODUCTION; put internals in \`debug\`.
- **Secrets:** the app \`secret\` option (≥ 32 chars, from the environment —
  never committed) is the one HMAC key for signed cookies, \`session()\` and
  \`csrf()\`. It is read when first used, so a missing secret is a 500 on that
  request, not a boot error.
- **Identity and access:** bind auth ONCE with \`app.auth({ authenticate,
  authorize })\` (\`pactAuth(pact).binding\`, or two functions over a JWT).
  \`authenticate(ctx)\` runs first on every invocation — after any
  \`app.preAuth(...)\` middleware (address-keyed limits, body caps) and before
  \`app.use(...)\` — and its answer IS \`ctx.auth\` (read-only; there is no
  \`ctx.setAuth\`). A route or a socket command
  declares \`access: '<string>'\` in the binding's grammar
  (\`'Posts:READ'\`, \`'a|b'\`); rapid passes it as written to \`authorize(ctx,
  access)\` on a request and on a composed part alike — 401 anonymous / 403 identified when it answers false.
  \`onDenied(ctx, access)\` may return \`{ redirect: '/login' }\`: a page's
  visitor goes there, every other request keeps its 401 or 403.
  Absent \`access\` = PUBLIC. The one boot failure: an \`access\` with no
  binding (\`RAPID_AUTH_UNBOUND\`). \`authenticate\` throwing a 4xx RapidError
  is a refusal (answered as thrown); any other throw marks \`ctx.authFailed\`:
  a guarded action is 503, an unguarded one serves anonymous.
  \`app.accessReport()\` / \`rapid access <entry>\` list every action and its
  string — the audit that keeps "public" a decision; \`rapid routes <entry>\`
  lists the routes only.
- **Route cache:** \`app.cache(store)\` binds ONE \`{ read, write, invalidate }\`
  store (\`memoryStore()\` for one process, \`@tundralibs/cacher\` shared); a GET
  route declares \`cache: { seconds, key?: [query(), paging(), header(),
  cookie(), auth(), config()] }\`. The key is route · surface · path params +
  the key binders, never replaced; the lookup runs AFTER \`access\`; only a 2xx
  data reply without cookies is stored. A route's own binders must
  be covered by the key (RAPID_CONFIG at registration); a handler reading
  \`ctx.auth\`/query/paging/headers/cookies without a matching key binder is
  served uncached (warning; a throw in DEVELOPMENT). Composed parts inherit
  their route's cache. \`app.invalidateCache('GET /x/:id:')\` drops every
  entry of a route. \`cache\` with no store = RAPID_CACHE_UNBOUND at boot.

## The context (\`ctx\`)

Every handler and middleware receives the transport's context. Shared members:
\`type\`, \`requestId\` (correlation id; adopted from \`headers.requestId\` when
safe, else minted), \`action\` (route pattern / command — the RAW
pathname on an unmatched HTTP request), \`args\` (\`params\`, \`query\`, \`paging\`),
\`state\` (per-invocation bag, built per \`stateMode\`), \`auth\` (the binding's
answer) / \`authFailed\`, \`memo(key, load)\` (one load per key per invocation,
concurrent callers share it), \`status\` (the interpreted outcome), \`config\`,
\`meter\` (when \`server.metrics\`),
\`publish(channel, data)\` (push to socket subscribers from any transport),
\`response\` (set/override until \`respond()\`), \`app\`.

- **HTTP** adds \`request\`, \`headers\`, \`method\`, \`url\`, \`path\` (what the router
  saw: prefix/version stripped), \`params\`, \`matched\`, \`surface\` (\`'api' |
  'ui'\`), \`basePath\`, \`remoteAddress\` (honours \`server.trustProxy\`),
  \`cookies\`, \`payload\` (parsed body, once, cached), \`rawPayload\` (the bytes;
  order-independent of \`payload\`), \`files\` (upload temp paths), \`isSwap\`,
  \`accepts(...types)\`, \`href(path)\` (prefix-aware), \`setHeader\` /
  \`appendHeader\` / \`deleteHeader\`, \`setCookie\` (\`{ signed: true }\` uses the
  app secret) / \`signedCookie\` / \`deleteCookie\`, \`redirect(url, permanent?)\`,
  \`serve(filePath, { download? })\` (trusted paths only — no traversal guard),
  \`sse(asyncIterable)\`, \`html(string, status?)\`.
- **SOCKET** adds \`connection\` (\`id\`, upgrade \`query\`, upgrade \`headers\`),
  \`connectionId\`, \`command\`, \`frameId\`; \`payload\` is the frame's value,
  synchronous; \`args.params\` IS the frame payload (must be a plain object).

## Sockets and channels

- \`app.socket('name', handler)\` registers a websocket command; frames arrive on
  \`server.socketPath\` (\`/ws\`) over the same listener, dispatched through the
  same middleware onion. \`app.channel('name', { authorize? })\` declares a
  pub/sub channel clients may subscribe to; \`ctx.publish('name', data)\` pushes.
  Browser upgrades from another origin are refused unless listed in
  \`server.socketOrigins\`. \`app.fetch()\` (Workers, tests) serves HTTP only;
  an app serving through its own compat \`WebServer\` mounts
  \`await app.websocket()\` beside it. \`app.pubsub(adapter)\` carries
  broadcasts across replicas, and lets a replica with no socket publish.

## Middleware catalog

All factories are exported from \`@tundralibs/rapid\` and
\`@tundralibs/rapid/middlewares\`; the pact adapter from
\`@tundralibs/rapid/middlewares/pact\`. Options are validated when the factory
is called. Durations are seconds; every non-standard header name is an
option; stateful ones take pact-style \`hooks\` with bounded in-memory defaults
(per process — inject redis/cacher-backed hooks before scaling out).

{{aiMiddleware}}

Register in this order: \`secureHeaders()\`, \`cors()\`, \`timeout(s)\`,
\`rateLimit()\`, \`compress()\`, \`etag()\`, \`csrf()\`, \`session()\`,
\`idempotency({ scope })\`; \`access\` per route (the auth binding runs before
\`app.use()\`). The correlation id,
response-time header and access log are core config (\`headers\`,
\`logger.access\`), not middleware.

## Errors

Registry (\`RAPID_ERROR_CODES\`): code → status → PRODUCTION message. In
PRODUCTION every 500 reads \`Internal server error\` and \`debug\` never leaves
the process; other 5xx keep their default message; 4xx send \`message\` and
\`details\` verbatim. Every error body carries \`requestId\`. \`app.onError(fn)\`
may replace the envelope (sync or async, one per app).

{{aiErrors}}

## Observability

- \`headers.requestId\` (\`x-request-id\`) is adopted or minted per request and
  stamped on every response (plus \`headers.requestIdEcho\` names);
  \`headers.responseTime\` (\`x-response-time\`, \`<ms>ms\`) is stamped last.
- \`logger.access\` writes one line per request / frame after the
  response is final (\`GET /users 200 12ms\` + fields); 5xx at \`error\`, 4xx at
  \`warn\`, unmatched 404 and success at \`info\`. \`app.log\` is a
  slogger logger that carries the request id; \`logger.level\` is a syslog
  NUMBER (7 DEBUG … 0 EMERGENCY).
- \`tracer\` (opt-in) wraps every invocation in a span and composes trace ids
  onto log lines; \`server.metrics: true\` creates \`app.meter\` (a metro-man
  registry) for the \`metrics()\` endpoint with seven switchable families —
  requests, error codes, sockets, middleware decisions, bodies, ui, cache —
  \`server.metrics: { ui: false }\` turns one off; register app metrics on
  \`app.meter.registry\`.
- \`app.onFinish(({ ctx, status, durationMs, error }) => …)\` runs after every
  request and socket command with the status that was SENT. Record latency and
  error rates there, never in a middleware's \`finally\`: that runs before a
  404 or a thrown error becomes a reply and reads 200. Several hooks run in
  order, and a failing one is logged. RETURN the promise of async work: the
  reply does not wait for it, but \`app.stop()\` and a Worker's \`waitUntil\`
  do. \`ctx.response\` is read-only there; never cast that away, a socket
  sends that very object. An unmatched URL has \`ctx.matched === false\` and
  its raw path as \`ctx.action\`: group those.

## Endpoints (\`@tundralibs/rapid/endpoints\`)

Mount where you like: \`app.get('/healthz', health({ check? }))\` (liveness;
503 when \`check\` throws; the cause is logged, never sent),
\`app.get('/readyz', ready({ check? }))\` (readiness: 503 \`draining\` once
\`stop()\` began, 503 on a failing check), \`app.get('/metrics',
metrics({ format: 'prometheus' | 'json' }))\` (503 until \`server.metrics\`),
\`app.get('/openapi.json', openapi({ info, servers, securitySchemes, expose,
filter }))\` (built from the routes; \`expose\` defaults to
DEVELOPMENT only; \`securitySchemes\` takes the exact OpenAPI shapes — http /
apiKey / oauth2 / openIdConnect — validated at mount, and \`bearerAuth\` is
declared once a route names it; \`filter: 'access'\` cuts the document PER VIEWER through the
auth binding — each operation's \`x-access\` judged for the caller, public ones
kept — or \`(operation, ctx) => boolean\`; pair with \`expose: 'ALL'\` for a
signed-in production reference; never cut the document by hand).
\`docs(app, { path, viewer, spec, tryIt, render, layout, guards, access,
expose, filter, info, servers, securitySchemes })\` mounts the API reference PAGE
itself (\`access\` guards it through the binding and shows in the audit):
rendered server-side from rapid's templates inside the app's core/layout (no
CDN; \`layout: false\` opts out), a credential box generated from the declared
schemes plus an optional sign-in form (\`tryIt: { login: { path, fields } }\`),
try-it forms served by \`/__rapid/docs.js\`; compose a custom body with
\`render: (doc, view, opts) => html\` from the parts \`DocsAuth(doc, opts)\`,
\`DocsReference(doc, opts)\`, \`DocsOperation(path, method, op, opts)\`,
\`DocsSchemas(doc)\`; or \`viewer: 'scalar' | 'redoc' | 'swagger'\` for a
pinned SRI shell (\`spec\` required). Give \`docs()\` the SAME info / servers /
securitySchemes as \`openapi()\`.

## Testing

Use \`@tundralibs/rapid/testing\` — it also re-exports \`describe\` / \`it\` /
\`beforeAll\` / … that run unchanged on Deno, Bun and Node. Build the app with
\`Application.initialize({ name, mode: 'DEVELOPMENT', logger: { handlers: []
} })\` and \`await app.stop()\` after. \`client(app)\` drives routes through
\`app.fetch\` with no port: \`await api.get<Body>('/path', { query, headers,
body, swap, host })\` → \`{ status, headers, body, text }\` (\`body\` is parsed
JSON typed by the generic, \`text\` the raw body — the page for an HTML
route). \`client(app, { cookies: true })\` keeps cookies between calls, so
a login test carries none by hand. \`await socket(app, { headers, query,
cookies })\` opens a socket with no port: \`send(command, payload)\`,
\`subscribe(channel)\`, \`messages\`, \`close()\`.
\`view(overrides)\` builds a frozen view bag for
template unit tests. A test must be able to FAIL — never assert something
the type-checker already proves.

## CLI (\`deno run -A jsr:@tundralibs/rapid/cli\`; on bun/node the \`routes\` / \`upgrade\` package scripts, or \`node --import tsx node_modules/@tundralibs/rapid/cli/mod.ts\` — there is NO \`npx rapid\`)

\`init [name] [--norm] [--ui] [--with bootstrap|pico] [--modulator] [--docker]
[--runtime deno|bun|node] [--yes]\`
scaffolds a project (this file included, both \`deno.json\` and
\`package.json\` always written — no runtime prompt); \`upgrade [--dir .]\`
bumps \`@tundralibs/*\` to their latest release AND regenerates these guides;
\`routes <entry.ts> [--json]\` lists every route: verb, path, surface, access;
\`health [url] [--path /healthz]\` probes a running
app; \`access <entry.ts> [--fail-on-undeclared] [--json]\`
prints the access audit — every route and socket command with its
\`access\` string, \`public\` where none is declared (the entry exports the
\`Application\` or a factory as \`default\`/\`app\`; \`--fail-on-undeclared\` is the
CI gate for an app that wants no accidental public action).

## Reference docs (rapid {{rapidVersionLabel}})

{{aiDocs}}

## Coding conventions (the org standard, fitted to an app)

- **Naming.** Classes are \`PascalCase\`; a file exporting one class/error/type
  is named after it (\`Greeter.ts\`); helper/utility files are \`camelCase\`;
  folders are lowercase or \`kebab-case\`. A test mirrors its subject:
  \`Greeter.test.ts\`. Module-level constants are \`UPPER_SNAKE_CASE\`.
- **Privacy by prefix, not \`#\`.** \`__name\` = private to the class, \`_name\` =
  protected / internal. Never use JS \`#\` private fields (they break
  subclassing).
- **Errors.** Put app errors under \`errors/\`, one class per scenario. Only
  a \`RapidError\` (or an error whose \`context.code\` is a \`RAPID_*\` code)
  reaches the client as anything but an opaque 500 — throw one directly,
  or map your domain error to one at the handler. A helper that DETECTS a
  condition throws the typed error; a helper that merely RUNS caller code
  lets errors propagate unwrapped.
- **Imports.** Cross-folder imports go through the folder's \`mod.ts\` barrel;
  same-folder siblings import directly. One import statement per module
  (merge value and type imports).
- **JSDoc.** Every exported symbol gets a brief first line. \`{@link}\` any
  non-built-in type in prose; \`@throws {@link ErrorType}\` on every method that
  can throw — document only real throws. No marketing sections, no restating
  what the type already says.

## Which TundraLibs package for which job

The package names are not self-describing — look the NEED up here first.
All publish to JSR under \`@tundralibs/*\` and run on every runtime. Verify a
signature in the package README (or https://jsr.io/@tundralibs/<pkg>) before
using it — do not guess.

| Need                                                      | Package                                                              |
| --------------------------------------------------------- | -------------------------------------------------------------------- |
| Validate input / define a schema                          | \`@tundralibs/guardian\`                                               |
| Authentication (JWT, API keys, HMAC signing), permissions | \`@tundralibs/pact\`                                                   |
| Database models / ORM                                     | \`@tundralibs/norm\` (it builds its engine from its \`database\` config) |
| Hand-built typed query → SQL                              | \`@tundralibs/oql\`                                                    |
| Cache (memory / Redis / Memcached / Workers KV)           | \`@tundralibs/cacher\`                                                 |
| Generate ids (nanoid / ulid / sequence)                   | \`@tundralibs/id\`                                                     |
| Hash, encrypt, sign, password hashing                     | \`@tundralibs/crypt\`                                                  |
| Call an upstream REST API                                 | \`@tundralibs/restler\`                                                |
| Logging                                                   | \`@tundralibs/slogger\` (via \`app.log\`)                                |
| Cron / scheduled jobs                                     | \`@tundralibs/cronus\`                                                 |
| Dependency injection                                      | \`@tundralibs/doctor\` (\`inject()\`, \`app.container\`)                   |
| Distributed tracing                                       | \`@tundralibs/tracer\` (the \`tracer\` option)                           |
| A runtime-only global (fs, env, process, fetch)           | \`@tundralibs/compat\` — never the global                              |
| Error base class, config loading, memoize, IP helpers     | \`@tundralibs/utils\`                                                  |
| HTTP router                                               | \`@tundralibs/radrouter\` (rapid already uses it)                      |

### The shapes

- **Validation — \`@tundralibs/guardian\`.** Build a schema, \`parse\` it:
  \`Guardian.object({ id: Guardian.number().integer().positive(), email:
  Guardian.string().email(), role: Guardian.enum(['admin','user']) })\`;
  \`type User = Guardian.infer<typeof UserSchema>\`; \`UserSchema.parse(input)\`
  throws, \`safeParse\` returns \`[err, value]\`. In rapid a guardian failure is
  automatically a 400 — bind the schema OBJECT, \`payload(UserSchema)\`, so
  it validates AND documents the request body.
- **Auth — \`@tundralibs/pact\`.** Bitmask authorization + credential schemes
  (BASIC/BEARER/APIKEY/HMAC) + OAuth + passkeys, storage through HOOKS you
  supply. \`Pact.create({ bits: { READ: 1n, EDIT: 2n }, modulePermissions:
  { Post: ['READ','EDIT'] }, hooks: { getUser, getApiKey, saveApiKey, … } })\`.
  \`await pact.authenticate(credential)\` → \`{ principal, via }\` (throws on a
  bad credential); \`await principal.assert(module, permission)\`. API keys:
  \`pact.issueApiKey({ userId })\` → \`{ key, secret }\` (show the secret once;
  your \`saveApiKey\` hook stores it encrypted, never hashed — HMAC needs the
  raw secret). HMAC over any content: \`pact.sign(content, key?)\` /
  \`pact.verifySignature(content, sig, key?)\`.
- **ORM — \`@tundralibs/norm\`.** \`Entity('users', { id: Column.uuid(), email:
  Column.varchar(255).encrypt().hash() }, { pk: ['id'] })\` → \`Schema('Identity',
  { Users })\` → \`new Norm({ database: { dialect: 'sqlite', path }, secret })\`
  → \`norm.use(Identity)\` → \`db.repo('Users').insert({...})\` / \`.find(...)\`.
  norm owns the engine (you never construct one); \`sqlite\` needs its own
  \`import '@tundralibs/norm/engines/sqlite'\`, the other dialects register
  from the barrel. Pick \`--norm\` on init to get a wired \`db.ts\`.
- **Typed queries — \`@tundralibs/oql\`.** The query object norm translates to
  SQL; use it directly only for hand-built queries: \`const q: Query<'SELECT',
  User> = { type: 'SELECT', table: 'users', columns: [...], projection: {...}
  }\`, then a translator (\`PostgresTranslator\`) renders it. Reach for \`norm\`
  first.
- **Caching — \`@tundralibs/cacher\`.** Swappable backends: \`const cache =
  Cacher.create('my-cache', 'memory:///', { defaultExpiry: 300 })\` (or
  \`redis://host:6379/0\`, \`memcached://host:11211\`, or \`kv:///\` with
  \`{ binding: env.KV }\` in a Cloudflare Worker; \`defaultExpiry\` in seconds);
  \`await cache.set(key, value)\`, \`await cache.get<T>(key)\`,
  \`has\`, \`delete\`, \`clear\`. Same API across backends, so start in-memory and
  switch by config. rapid's \`session()\`/\`rateLimit()\`/\`idempotency()\` take
  persistence \`hooks\` (\`getSession\`/\`saveSession\`/\`deleteSession\`/
  \`touchSession\`, an atomic \`increment\`, a set-if-absent \`claim\`) — a cacher
  instance implements them in a few lines (same seconds unit). Not on
  \`WORKERS_KV\`: it is eventually consistent, has no atomic increment or
  set-if-absent, and takes one write per key per second.
- **Ids — \`@tundralibs/id\`.** \`nanoID()\` (21-char URL-safe; \`nanoID(10,
  NUMBERS)\` for length/alphabet), \`ulid()\` (sortable), \`sequenceID()\` (a
  FACTORY: \`const seq = sequenceID(); seq()\` → a bigint, counter-based,
  crypto-free), \`ObjectID()\` (also a factory). rapid mints request ids with
  \`sequenceID\` by default — set \`Application.requestIdGenerator\` to change.
- **Crypto — \`@tundralibs/crypt\`.** Primitives, by subpath. Hashing: \`await
  sha256(data)\` / \`digest(data, { algorithm: 'SHA-384' })\` from
  \`@tundralibs/crypt/digest\`. Encryption: \`encryptAES(text, key, { mode:
  'GCM', keyLength: 256 })\` / \`decryptAES\` from \`@tundralibs/crypt/encrypt\`;
  \`pbkdf2Hash\`/\`pbkdf2Verify\` (passwords) from \`@tundralibs/crypt/digest\`,
  \`hkdf\` from \`@tundralibs/crypt/generators\`. Signing:
  \`signHMAC\`/\`verifyHMAC\` (\`@tundralibs/crypt/sign\`), \`issueJWT\`/\`verifyJWT\`
  (\`@tundralibs/crypt/JWT\`). Passwords: hash with pbkdf2,
  never store plaintext.
- **REST client — \`@tundralibs/restler\`.** A typed client base. Subclass it,
  set \`vendor\`, pass \`{ baseURL }\` to \`super\`, and expose methods built on
  \`this._makeRequest<T>({ path, method, contentType: 'JSON', payload })\`.
  Put each upstream API in its own class under e.g. \`clients/\`.
- **Foundation — \`@tundralibs/utils\`.** \`BaseError<Meta>\` (the base for
  library-style errors — context-carrying, chainable; in a rapid handler
  map it to a \`RapidError\`, or it is an opaque 500); \`loadConfig({ path })\` →
  \`config.get<T>('a.b')\` (what rapid's \`Application.initialize('./configs')\`
  uses); \`memoize(fn, ttlSeconds)\` (SECONDS, default 30 min), \`throttle(fn, ms)\`, \`once(fn)\`; \`@Singleton\`;
  \`Options\` (the options+events base class); network helpers (\`isPublicIP\`,
  \`isInSubnet\`, \`getFreePort\`); \`envArgs\` (.env + Docker secrets).
- **Logging — \`@tundralibs/slogger\`.** The logger behind \`app.log\`; reach
  for it directly only outside the app. \`new Slogger({ appName, level:
  SyslogSeverities.INFO, handlers: [{ name: 'console', type:
  'ConsoleHandler', level, formatter: 'logfmt' }] })\` (a preset name or a
  function); \`logger.info('msg', { ...context })\`. Inside a handler
  use \`app.log\` — it carries the request id for you.
- **Router — \`@tundralibs/radrouter\`.** Already inside rapid; you normally
  don't touch it. Its grammar is why params are \`/users/:id:\`. The one
  constructor option rapid passes through is \`ignoreTrailingSlash\`
  (\`server.ignoreTrailingSlash\`); radrouter's \`caseSensitive\` is not exposed.

## Rules

- Verify, don't assert: check a symbol or behaviour in source / the rapid docs
  before relying on it.
- Minimal diffs. No speculative abstractions, no filler comments, no restating
  what the types already say.
- Keep every runtime working: use \`@tundralibs/compat\` for filesystem /
  process / runtime access rather than a runtime-only global.
- Docs and config examples must be true — a wrong example is a bug.
`;

const RAPID_UI_AGENT_MD = `# rapid — UI layer

Generated by \`rapid init --ui\`/\`upgrade\`. Regenerated in full every time; never hand-edit this file.

# UI layer (\`@tundralibs/rapid/ui\`)

A route may name an HTML template — \`app.get('/x', { template: MyView },
handler)\` — while the handler keeps returning JSON-shaped data. A request
carrying the swap header (\`rapid-swap\`) gets the fragment; otherwise the
route's \`prefer\` (\`'json'\` default, \`'html'\` for pages) picks JSON or the
layout-wrapped page — \`Accept\` is never consulted; the api surface
(\`server.api\`) never renders HTML. \`html\` escapes every interpolation
(\`raw()\` is the only opt-out); \`template(fn, name)\` builds a view; the frozen
\`view\` bag exposes \`requestId\`, \`path\`, \`query\`, \`asset()\`, \`csrfToken\` and
nothing from \`ctx.auth\` unless the app's \`view\` projection names it. The
object form of \`template\` adds \`title\` (both tiers), \`meta\`, \`head\` and
\`bodyEnd\` (the core only; \`head\`/\`bodyEnd\` are \`Html\` or
\`(data, view) => Html\`) and \`layoutData\` (a record or a function of the
content, handed to the page layout as \`page\` — a breadcrumb, a back link); a
layout is a \`RapidTemplate<RapidLayoutData>\` (\`{ body, title?, page? }\`). The
factory's \`ui\` option (\`core\`, \`layout\`, \`errorTemplates\`, \`view\`, \`assets\`)
is code; the YAML \`ui:\` block (\`enabled\`, \`prefer\`, \`live\`, \`history\`,
header/cookie names, \`compose\` caps) is data. The runtime script (\`/__rapid/ui.js\`) handles
\`data-action\` / \`data-target\` / \`data-swap\` / \`data-load\` elements and
\`rapid.swap()\` / \`rapid.refresh()\`, same-origin only, echoing the CSRF
cookie; \`/__rapid/live.js\` (channels over \`/ws\`) and \`/__rapid/history.js\`
(push-state) are opt-in. Static assets: \`server.static\` (fingerprinted
\`?v=\` URLs via \`view.asset()\`).

Already built — use these instead of writing your own:

- **Forms:** \`const f = await formState(Schema, body, { omit: ['password']
  }); if (!f.ok) return { content: f.error };\` — per-field messages and
  re-fill values from a guardian failure (\`omit\` keeps credentials out).
- **Pagers:** \`view.paging\` (from the \`paging\` reply key) plus
  \`withQuery(view.path, view.query, { page: n })\` for the links.
- **Confirmations ("Saved"):** return \`notice: { text, kind? }\` beside
  the content — a swap fires \`rapid:notice\` (\`{ text, kind }\`) for the
  page's toast script (set \`textContent\`), a page gets \`view.notice\`.
  No custom header or hidden element. Beside \`redirect\` it rides a signed
  cookie (needs \`secret\`) to the next page's \`view.notice\`.
- **Several regions after one action:** there is no declarative
  attribute; listen for \`rapid:swapped\` and call \`rapid.refresh('#stats')\`.
  \`rapid:request\` / \`rapid:progress\` / \`rapid:error\` events, \`aria-busy\`
  and a double-submit guard are built in; \`data-push\` + \`ui.history\` for
  push-state.
- **Pages that are not an API contract** (sign-in, settings) take \`uiOnly:
  true\` — with \`server.api\` the api surface otherwise serves every
  templated route as JSON.
- \`errorTemplates\` keys: an exact status, \`'4xx'\` / \`'5xx'\`, or
  \`'default'\`. Use \`when(cond, …)\` / \`each(list, …)\` in templates — a
  \`0\` or \`''\` with \`&&\` leaks into the HTML.
- \`ui.live\` needs a socket listener, so it never connects on a fetch-only
  (Workers) deployment unless \`app.websocket()\` is mounted.
- An open live socket keeps a server instance busy; on a host billed per
  open request (Cloud Run), pass \`{ pauseHidden: seconds }\` to
  \`rapid.live.connect\` so a background tab lets go, and refetch on the
  next \`rapid:live\` \`{ connected: true }\`.

**Composed pages.** A dashboard declares its tiles instead of fetching
them. A part is any other GET route, named by its path: \`app.get('/orgs/:code:',
{ template: DASH, compose: { stats: '/orgs/:code:/stats', people: { route:
'/orgs/:code:/people', defer: true } } }, handler)\`. rapid runs each part
IN-PROCESS under the page's request (one authentication; the part's own
\`access\`, middleware and cache), renders it through the part's OWN route
template, and hands the template \`d.parts.<slot>\` = \`{ status, html }\`
(\`{ status, content }\` on the api surface / for an untemplated part). Place
\`\${d.parts.stats.html}\`; a denied or failed part is its 403/5xx error
fragment, never its content — the template decides what to show. \`defer:
true\` parts render a placeholder and the runtime fetches ALL of them in ONE
\`GET <page>?parts=a,b\` (the \`data-compose\` loader; a 504 part retries once).
Parts are found at boot (\`RAPID_COMPOSE_UNKNOWN_ROUTE\`; a mutating or itself
composed route, unsatisfiable params and more parts than
\`ui.compose.maxParts\` are \`RAPID_CONFIG\`); a part's path params come from
the page's by name, or via \`params: { partParam: 'pageParam' }\`. \`?parts=\`
outside the declared set is 400 \`RAPID_COMPOSE_PARTS\`. A handler narrows the
parts for this request with \`return { content, compose: ['stats'] }\`
(declared names only; parts left out get no slot; each chosen part still runs
its own \`access\` — choosing is never permission). Composed replies are
\`private, no-store\`; OpenAPI carries \`x-compose\`. Caps: \`ui.compose: {
maxParts: 5, concurrency: 4, timeout: 2 }\`.{{aiUi}}
`;

const RAPID_PACT_AGENT_MD = `# rapid — authentication (pact)

Generated by \`rapid init\`/\`upgrade\`. Regenerated in full every time; never hand-edit this file.

# Authentication

\`import { pactAuth } from '@tundralibs/rapid/middlewares/pact'\`;
\`const { binding, authorize, login, logout, refresh, me } = pactAuth(pact,
options)\`; \`app.auth(binding)\`. The binding's \`authenticate\`
fills \`ctx.auth\` with a \`PactAuthContext\` (\`principal\`, \`via\`) from Bearer
(header or \`bearer.cookie\`), Basic, ApiKey or HMAC carriers; absent →
anonymous (\`optional: false\` → 401); present-but-invalid → 401, never
anonymous. Its \`authorize\` judges \`access\` strings: \`'Module:PERMISSION'\`
→ the bound principal's grant (an unknown module or permission is DENIED),
\`'signed-in'\` → any identity, \`'a|b'\` → any of them; HMAC/JWE responses are
sealed by \`finish\`. \`authorize('Module', 'PERMISSION')\` is the per-route
middleware for an extra check, typed by the pact instance
and checked against its catalog when called. Tenant-scoped grants use
\`tenant::Module\` keys (a bare \`Module\` grant applies in every tenant):
the \`tenant: (ctx) => code | null\` option makes \`access\` and
\`authorize\` check \`<code>::Module\` (read the code from \`ctx.params\` or
\`ctx.state\`), then use that same
code for every query. \`surfaces: { api: { cookie: false, schemes } }\`
narrows what one surface accepts. Options are pact's own
middleware options: carriers per scheme, \`hmac: {}\` (RFC 9421 template
signing, requests AND responses), \`encryption: {}\` (JWE payloads),
\`oauth: { resources, scopesFor? }\` (access tokens at the addresses listed,
where sessions are then refused; principal kind \`'TOKEN'\`). Sockets
authenticate from the upgrade request's headers/cookies. A stale bearer
COOKIE is cleared and treated as anonymous (a browser keeps sending it; a 401
would lock the user out of /login). The session handlers wrap the instance:
\`app.post('/login', login())\` → \`{ token, expiresAt, refreshToken?, principal }\`
plus the \`bearer.cookie\`; \`logout()\` → 204 and the cookie cleared;
\`refresh()\` rotates a JWT session (body \`refreshToken\` or
\`session.refreshCookie\`); \`me()\` → \`{ principal, via }\` or 401. Options
under \`session\`: \`fields\`, \`cookie\` attributes, \`refreshCookie\`,
\`principal\` projection (default \`{ id }\`). Every failure is ONE 401.
Bring-your-own auth is the same seam: \`app.auth({ authenticate: (ctx) =>
identity | undefined, authorize: (ctx, access) => boolean })\`; there is no
\`ctx.setAuth\`.

A pact error thrown inside YOUR handler (from \`pact.authenticate\`,
\`principal.assert\`, MFA) is NOT mapped for you — uncaught it is a 500. Map
it to a \`RapidError\` (\`RAPID_ACCESS_DENIED\`, \`RAPID_RATE_LIMITED\` for a
lockout, …); for a check \`access\` cannot express, read \`ctx.auth as
PactAuthContext<'Posts'>\` and use \`principal.hasPermission(...)\`. On
Cloudflare Workers PBKDF2 is capped at 100 000 iterations: pass
\`options: { password: { iterations: 100_000 } }\` to \`Pact.create\` plus a
\`pepper\` secret.
`;

/**
 * The \`## Reference\` block AGENTS.md carries between \`<!-- rapid:start -->\`
 * markers — built by both {@link scaffold} (a fresh project) and \`upgrade\`
 * (refreshing an existing one), so the two never drift. Only lists the
 * \`.agent.md\` files this project actually has.
 */
function referenceSection(
  opts: { ui: boolean; aiNorm: string },
): string {
  const lines = [
    '## Reference',
    '',
    'Read the guides below before writing app code. rapid already provides ' +
    '— never hand-roll: request ids, response-time and access logging ' +
    '(core config), CORS / rate limit / CSRF / sessions / security headers ' +
    '/ compression / ETag / idempotency / timeouts (middleware), auth + ' +
    '`access` strings (`app.auth`), paging headers (the `paging` reply ' +
    'key) and the `?field=op:value&sort=` query grammar, route caching, ' +
    'health / readiness / metrics / OpenAPI / API docs endpoints, uploads, ' +
    'websockets + pub/sub channels, DI (`app.container`, `inject`), the ' +
    'test client (`@tundralibs/rapid/testing`).',
    '',
    "See [rapid.agent.md](./rapid.agent.md) for rapid's full AI guide — " +
    'package layout, app architecture, binders, context, sockets, ' +
    'middleware catalog, errors, observability, endpoints, testing, CLI, ' +
    'coding conventions, which-TundraLibs-package-for-which-job, rules.',
  ];
  if (opts.ui) {
    lines.push(
      'See [rapid-ui.agent.md](./rapid-ui.agent.md) for the UI layer ' +
        '(templates, layouts, swaps, forms).',
    );
  }
  lines.push(
    'See [rapid-pact.agent.md](./rapid-pact.agent.md) for the auth ' +
      'adapter (pact bearer/basic/apikey/hmac, sessions, authorize).',
  );
  if (opts.aiNorm !== '') lines.push(opts.aiNorm);
  return lines.join('\n');
}

/**
 * The rapid-authored \`.agent.md\` files + the \`## Reference\` body for the
 * marker section in AGENTS.md/CLAUDE.md/the copilot file. Shared by
 * {@link scaffold} (a fresh project) and \`upgrade\` (refreshing an existing
 * one, detecting \`opts\` from what's already on disk) so the two can never
 * drift apart.
 */
export function agentDocs(
  rapidVersion: string | null,
  opts: { ui: boolean; norm: boolean },
): { files: Record<string, string>; reference: string; claude: string } {
  const vars: Record<string, string> = {
    rapidVersionLabel: rapidVersion ?? 'latest',
    aiCommands: AI_COMMANDS,
    aiErrors: errorTable(),
    aiMiddleware: middlewareTable(),
    aiDocs: docLinks(rapidVersion),
    aiUi: opts.ui
      ? `

This project was scaffolded with \`--ui\`: \`views/core.ts\` is the document
shell (\`CoreShell\`), \`views/layout.ts\` the page frame (\`PageShape\`),
\`views/components.ts\` the shared pieces; \`public/\` is mounted under
\`server.static\` with fingerprinting on; \`configs/Application.yaml\`'s
\`ui:\` block sets \`prefer: html\`.`
      : '',
  };
  const put = (tpl: string) => render(tpl, vars);
  const files: Record<string, string> = {
    'rapid.agent.md': put(RAPID_AGENT_MD),
    'rapid-pact.agent.md': RAPID_PACT_AGENT_MD,
  };
  if (opts.ui) files['rapid-ui.agent.md'] = put(RAPID_UI_AGENT_MD);
  // Imported, not copied — a rapid+norm app's norm.agent.md is byte-for-byte
  // what a standalone `norm init` would write.
  if (opts.norm) files['norm.agent.md'] = AI_GUIDE_SECTION;
  const reference = referenceSection({
    ui: opts.ui,
    aiNorm: opts.norm ? AI_GUIDE_LINK : '',
  });
  return { files, reference, claude: claudeBody(Object.keys(files)) };
}

const AGENTS_MD = `# {{name}} — agent guide

A [rAPId](https://jsr.io/@tundralibs/rapid) application — cross-runtime,
runs on Deno, Node or Bun unmodified.
This file is the always-on baseline for any AI working in this repo. It is read
by Claude Code (via \`CLAUDE.md\`), Cursor and Codex (via \`AGENTS.md\`), and GitHub
Copilot (via \`.github/copilot-instructions.md\`) — all three resolve here. It
was generated by \`rapid init\` for rapid {{rapidVersionLabel}}; the package
docs it links are the same version, so prefer them over memory.

## Commands

\`\`\`bash
{{aiCommands}}
\`\`\`

Run the relevant ones before you consider a change done.

<!-- rapid:start -->

{{aiReference}}

<!-- rapid:end -->
`;

/**
 * The MARKED body of CLAUDE.md — `@` imports of AGENTS.md AND every
 * generated guide, so Claude Code loads them into context (it does not
 * follow the markdown links AGENTS.md carries). `upgrade` refreshes just
 * this block via `ensureSection`, leaving the title (and anything a user
 * added outside it) alone.
 */
function claudeBody(guides: readonly string[]): string {
  return [
    '@AGENTS.md',
    ...guides.map((g) => `@${g}`),
    '',
    'The lines above import [`AGENTS.md`](./AGENTS.md) — the project guide ' +
    '(commands, how rapid is used here) — and the generated `.agent.md` ' +
    'guides. Edit AGENTS.md, never this block: `rapid upgrade` regenerates ' +
    'it and the guides.',
  ].join('\n');
}

export const COPILOT_BODY =
  `The project guide for any AI working in this codebase lives in
[\`/AGENTS.md\`](../AGENTS.md) — commands, how the app is built, testing, and
the rules. Read it first. Do not duplicate content here: this file is a
pointer so every tool (Copilot, Claude Code, Cursor, Codex) resolves to the
same single source.`;

const CLAUDE_MD = `# {{name}}

<!-- rapid:start -->

{{aiClaude}}

<!-- rapid:end -->
`;

const COPILOT_MD = `# GitHub Copilot instructions

<!-- rapid:start -->

${COPILOT_BODY}

<!-- rapid:end -->
`;

// ── assembly ────────────────────────────────────────────────────────────

/** No runtime prompt, so this is fixed rather than a per-runtime table. */
const AI_COMMANDS = `Deno:
  deno task dev        # run with reload
  deno task test       # deno test -A
  deno fmt && deno lint && deno task check
  deno task routes     # list every route with its access
Node:
  npm install && npm run dev   # run with reload (tsx --watch)
  npm test
  npm run routes
Bun:
  bun install && bun --watch main.ts   # run with reload
  bun test
  bun run routes`;

/**
 * Build the `{ relativePath: contents }` map for a scaffold. `rapidVersion`
 * is the version `rapid init` resolved for the new project's dependency.
 * Both `deno.json` and `package.json` are always written.
 */

// ── the UI scaffold (init --ui): three tiers + a starter page ─────────

const VIEWS_CORE =
  `import { html, htmlDocument, template } from '@tundralibs/rapid/ui';
import type { RapidCoreData } from '@tundralibs/rapid';

/**
 * The CORE — the document tier: <head> (meta/css), body, the swap
 * runtime. App-level and irreplaceable; route layouts nest
 * inside it. \`title\`/\`meta\`/\`head\`/\`bodyEnd\` arrive from the route's
 * template options.
 */
export const CoreShell = template<RapidCoreData>((d, view) =>
  htmlDocument({
    title: d.title ?? '{{name}}',
    meta: d.meta,
{{vendorFmt}}    head: html\`{{vendorLink}}<link rel="stylesheet" href="\${
      view.asset('/public/site.css')
    }">\${d.head}\`,
    body: html\`\${d.body}<script src="\${view.runtimePath}"></script>\`,
    bodyEnd: d.bodyEnd,
  }), 'CoreShell');
`;

const VIEWS_LAYOUT =
  `import { html, type RapidLayoutData, template } from '@tundralibs/rapid/ui';

/**
 * The default layout — the page shape (header + content slot) nesting
 * inside the core. A route or a group brings its own with \`layout\`;
 * \`layout: false\` goes straight into the core. \`d.page\` is the route's \`layoutData\`.
 */
export const PageShape = template<RapidLayoutData>((d) =>
  html\`
    <header class="site"><a href="/">{{name}}</a></header>
    <main>\${d.title ? html\`<h1>\${d.title}</h1>\` : ''}\${d.body}</main>
  \`, 'PageShape');
`;

const VIEWS_COMPONENTS =
  `import { type Html, html } from '@tundralibs/rapid/ui';

/** A view component — a plain typed function; change it, every consumer follows. */
export const Card = (p: { title: string; body: Html; footer?: Html }): Html =>
  html\`<article class="card"><h3>\${p.title}</h3>
    <div>\${p.body}</div>\${
    p.footer ? html\`<footer>\${p.footer}</footer>\` : ''
  }</article>\`;
`;

const VIEWS_BARREL = `export { Card } from './components.ts';
export { CoreShell } from './core.ts';
export { PageShape } from './layout.ts';
`;

const SITE_CSS =
  `/* {{name}} — served via server.static; view.asset() fingerprints it. */
:root {
  color-scheme: light dark;
}
body {
  margin: 0;
  font: 16px/1.5 system-ui, sans-serif;
}
header.site {
  padding: 1rem 1.5rem;
  border-bottom: 1px solid color-mix(in srgb, currentColor 15%, transparent);
}
header.site a {
  font-weight: 600;
  text-decoration: none;
  color: inherit;
}
main {
  max-width: 46rem;
  margin: 0 auto;
  padding: 1.5rem;
}
.card {
  border: 1px solid color-mix(in srgb, currentColor 15%, transparent);
  border-radius: 10px;
  padding: 1rem 1.2rem;
  margin: 1rem 0;
}
.card h3 {
  margin: 0 0 .5rem;
}
`;

/** `answers.norm`'s vars: the manifest deps/check-target deltas + the
 * merged AI section — split out so `scaffold()` stays under the
 * complexity budget. */
function normScaffoldVars(
  answers: ScaffoldAnswers,
  normVersions?: { norm: string | null; utils: string | null },
): Pick<
  Record<string, string>,
  | 'checkTargets'
  | 'normDenoImports'
  | 'normDenoTasks'
  | 'normPackageDeps'
  | 'normPackageScripts'
  | 'normFmtExclude'
  | 'aiNorm'
> {
  if (!answers.norm) {
    return {
      checkTargets: 'main.ts',
      normDenoImports: '',
      normDenoTasks: '',
      normPackageDeps: '',
      normPackageScripts: '',
      normFmtExclude: '',
      aiNorm: '',
    };
  }
  const spec = (v: string | null | undefined) => v == null ? '' : `@^${v}`;
  return {
    checkTargets: 'main.ts db.ts',
    normDenoImports: `,\n    "@tundralibs/norm": "jsr:@tundralibs/norm${
      spec(normVersions?.norm)
    }",\n    "@tundralibs/utils": "jsr:@tundralibs/utils${
      spec(normVersions?.utils)
    }",\n    "$sqlite_deno": "jsr:@db/sqlite@^0.13.0"`,
    normDenoTasks:
      `,\n    "db:design": "deno run -A jsr:@tundralibs/norm/cli design norm.design.json",\n    "db:generate": "deno run -A jsr:@tundralibs/norm/cli generate norm.design.json --out models"`,
    normPackageDeps: `,\n    "@tundralibs/norm": "npm:@jsr/tundralibs__norm${
      spec(normVersions?.norm)
    }",\n    "@tundralibs/utils": "npm:@jsr/tundralibs__utils${
      spec(normVersions?.utils)
    }"`,
    normPackageScripts:
      `,\n    "db:design": "node --import tsx node_modules/@tundralibs/norm/cli/mod.ts design norm.design.json",\n    "db:generate": "node --import tsx node_modules/@tundralibs/norm/cli/mod.ts generate norm.design.json --out models"`,
    // norm's text, copied as it is, and the models: `norm generate` takes a
    // reformatted one for an edited one, and refuses to replace it.
    normFmtExclude: '"norm.agent.md", "models/", ',
    aiNorm: AI_GUIDE_LINK,
  };
}

function modulatorScaffoldVars(
  answers: ScaffoldAnswers,
  modulatorVersion?: string | null,
): Pick<
  Record<string, string>,
  'modulatorDenoImports' | 'modulatorPackageDeps'
> {
  if (answers.modulator !== true) {
    return { modulatorDenoImports: '', modulatorPackageDeps: '' };
  }
  const spec = modulatorVersion == null ? '' : `@^${modulatorVersion}`;
  return {
    modulatorDenoImports:
      `,\n    "@tundralibs/modulator": "jsr:@tundralibs/modulator${spec}"`,
    modulatorPackageDeps:
      `,\n    "@tundralibs/modulator": "npm:@jsr/tundralibs__modulator${spec}"`,
  };
}

function addModulatorFiles(files: Record<string, string>): void {
  files['modules/AppError.ts'] =
    `import { ModuleError } from '@tundralibs/modulator';

const CODES = {
  NOT_FOUND: '\${resource} not found',
  FORBIDDEN: 'Missing permission: \${permission}',
  CONFLICT: '\${resource} already exists',
} as const;

export class AppError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}
`;
  files['modules/Items.ts'] =
    `import { BaseModule } from '@tundralibs/modulator';
import { AppError } from './AppError.ts';

export type Item = {
  readonly id: string;
  readonly title: string;
};

export class Items extends BaseModule<{ created: Item }> {
  public static readonly module = 'app:Items';
  public static readonly events = {
    created: 'Emitted when an item is created',
  } as const;

  private readonly __items = new Map<string, Item>();

  public list(): Item[] {
    return [...this.__items.values()];
  }

  public get(id: string): Item {
    const item = this.__items.get(id);
    if (!item) {
      throw new AppError('NOT_FOUND', { module: this.name, resource: id });
    }
    return item;
  }

  public async create(title: string): Promise<Item> {
    const item: Item = { id: crypto.randomUUID(), title };
    this.__items.set(item.id, item);
    await this._emit('created', item);
    return item;
  }
}
`;
  files['modules/mod.ts'] =
    `import { ModuleManager } from '@tundralibs/modulator';
import { Items } from './Items.ts';

export const MODULES = [Items] as const;

export const modules = ModuleManager.from(MODULES);
`;
  files['routes/items.ts'] = `import { Guardian } from '@tundralibs/guardian';
import type { Application } from '@tundralibs/rapid';
import { param, payload } from '@tundralibs/rapid/binders';
import { modules } from '../modules/mod.ts';

const Item = Guardian.object({
  id: Guardian.string(),
  title: Guardian.string(),
});
const NewItem = Guardian.object({ title: Guardian.string().minLength(1) });

export function itemRoutes(app: Application): void {
  const items = modules.getModule('app:Items');

  app.get('/items', { response: Guardian.array(Item) }, () => ({
    content: items.list(),
  }));
  app.get('/items/:id:', { bind: [param('id')], response: Item }, (id) => ({
    content: items.get(id),
  }));
  app.post(
    '/items',
    { bind: [payload(NewItem)], response: Item },
    async ({ title }) => ({ status: 201, content: await items.create(title) }),
  );
}
`;
  const main = files['main.ts'];
  if (main !== undefined) {
    files['main.ts'] = main
      .replace(
        "import { Application } from '@tundralibs/rapid';",
        "import { Application, RapidError } from '@tundralibs/rapid';\n" +
          "import { AppError } from './modules/AppError.ts';\n" +
          "import { modules } from './modules/mod.ts';\n" +
          "import { itemRoutes } from './routes/items.ts';",
      )
      .replace(
        "app.get('/healthz', health());",
        'app.mapError((error) => {\n' +
          '  if (!(error instanceof AppError)) return error;\n' +
          "  if (error.code === 'NOT_FOUND') {\n" +
          "    return new RapidError('RAPID_NOT_FOUND', { message: error.message });\n" +
          '  }\n' +
          "  if (error.code === 'FORBIDDEN') {\n" +
          "    return new RapidError('RAPID_ACCESS_DENIED', { message: error.message });\n" +
          '  }\n' +
          "  return new RapidError('RAPID_CONFLICT', { message: error.message });\n" +
          '});\n' +
          'app.onStop(async () => {\n' +
          '  await modules.idle(5_000);\n' +
          '});\n\n' +
          'itemRoutes(app);\n' +
          "app.get('/healthz', health());",
      );
  }
}

/**
 * The base image of each runtime. It starts as root and runs `FILE` as its
 * user `tundra`, so the packages are installed as that user.
 */
const DOCKER: Readonly<
  Record<
    'deno' | 'bun' | 'node',
    { image: string; copy: string; install: string; env: string }
  >
> = {
  deno: {
    image: 'tundrasoft/deno:2',
    copy: 'deno.json deno.lock*',
    install: 'deno install',
    env: 'ALLOW_ALL=1 ',
  },
  bun: {
    image: 'tundrasoft/bun:1',
    copy: 'package.json bun.lock* .npmrc',
    install: 'bun install',
    env: '',
  },
  node: {
    image: 'tundrasoft/node:24',
    copy: 'package.json package-lock.json* .npmrc',
    install: 'npm install',
    env: 'NODE_OPTIONS="--import tsx" ',
  },
};

function addDockerFiles(
  files: Record<string, string>,
  { norm, runtime = 'deno' }: ScaffoldAnswers,
): void {
  const { image, copy, install, env } = DOCKER[runtime];
  const own = '--chown=tundra:tundra';
  files['Dockerfile'] = `FROM ${image}
RUN chown tundra:tundra /app
USER tundra
COPY ${own} ${copy} ./
RUN ${install}
COPY ${own} . .
${runtime === 'deno' ? 'RUN deno cache main.ts\n' : ''}${
    // Deno fetches SQLite's library on first use, which may have no network.
    runtime === 'deno' && norm
      ? `RUN deno eval 'await import("$sqlite_deno")'\n`
      : ''}${
    norm ? 'RUN mkdir -p data\n' : ''
  }# The image starts as root, and runs FILE as tundra.
USER root
ENV ${env}FILE=main.ts APP_HOST=0.0.0.0
EXPOSE 3000
`;
  files['.dockerignore'] = `.git
**/.env
**/node_modules
**/*.log
data
`;
  files['configs/Application.yaml'] = files['configs/Application.yaml']!
    .replace(
      'hostname: localhost',
      'hostname: ${APP_HOST:-localhost} # the Docker image sets 0.0.0.0',
    );
}

/** The UI scaffold (`init --ui`): three view tiers + a starter page, the
 * Application.yaml `static`/`ui` blocks uncommented, and main.ts rewired
 * to a templated route — split out so `scaffold()` stays under the
 * complexity budget. Mutates `files` in place. */
function addUiFiles(
  files: Record<string, string>,
  vars: Record<string, string>,
  answers: ScaffoldAnswers,
): void {
  const uiVars = {
    ...vars,
    vendorLink: answers.vendorCss !== undefined
      ? `<link rel="stylesheet" href="\${
          view.asset('/public/vendor/${answers.vendorCss}')
        }">`
      : '',
    // Two links overflow the line, and `deno fmt` would rewrite the markup.
    vendorFmt: answers.vendorCss !== undefined
      ? '    // deno-fmt-ignore\n'
      : '',
  };
  files['views/core.ts'] = render(VIEWS_CORE, uiVars);
  files['views/layout.ts'] = render(VIEWS_LAYOUT, vars);
  files['views/components.ts'] = VIEWS_COMPONENTS;
  files['views/mod.ts'] = VIEWS_BARREL;
  files['public/site.css'] = render(SITE_CSS, vars);
  // The DATA half in YAML (per replica): uncomment the static mount and
  // the ui block the base template carries, pages-first.
  files['configs/Application.yaml'] = files['configs/Application.yaml']!
    .replace(
      / {2}# static:[^\n]*\n(?: {2}# {3}[^\n]*\n)+/,
      (block) => block.replace(/^ {2}# /gm, '  '),
    )
    .replace(
      /# ui:\n(?:# {3}[^\n]*\n)+/,
      (block) =>
        block.replace(/^# /gm, '').replace(
          'prefer: json # json | html',
          'prefer: html # json | html',
        ),
    );
  // …the CODE half at initialize. Always 'main.ts' — no scaffold branch
  // names it differently.
  const main = 'main.ts';
  if (files[main] !== undefined) {
    files[main] = files[main]!
      .replace(
        "import { Application } from '@tundralibs/rapid';",
        "import { Application } from '@tundralibs/rapid';\n" +
          "import { CoreShell, PageShape } from './views/mod.ts';",
      )
      .replace(
        'await Application.initialize(configDir);',
        'await Application.initialize({\n' +
          '  path: configDir,\n' +
          '  env: true, // fill the placeholders of Application.yaml\n' +
          '  ui: { core: CoreShell, layout: PageShape }, // the CODE half\n' +
          '});',
      );
  }
  // Swap the JSON sample for a templated page route.
  files[main] = files[main]!
    .replace(
      "import { CoreShell, PageShape } from './views/mod.ts';",
      "import { Card, CoreShell, PageShape } from './views/mod.ts';\n" +
        "import { html, template } from '@tundralibs/rapid/ui';",
    )
    .replace(
      PLAIN_ROUTE.replace('{{name}}', answers.name),
      `const HomePage = template<{ app: string; ok: boolean }>(
  (d) =>
    html\`\${
      Card({
        title: d.app,
        body: html\`<p>Same handler, two representations: this page and
        the bare fragment
        (<code>curl -H 'rapid-swap: 1' localhost:3000/</code>). Routes
        declared <code>prefer: 'json'</code> serve JSON too; under
        <code>server.api</code> (a host or a prefix) pages like this one
        are simply not there.</p>\`,
      })
    }\`,
  'HomePage',
);

app.get(
  '/',
  {
    template: { render: HomePage, prefer: 'html', title: 'Welcome' },
    response: Home,
  },
  () => ({ content: { app: '${answers.name}', ok: true } }),
);`,
    );
}

export function scaffold(
  answers: ScaffoldAnswers,
  rapidVersion: string | null,
  // Only resolved by init.ts when answers.norm / answers.modulator — a network
  // fetch neither caller needs otherwise; scaffold() itself stays pure.
  extraVersions?: {
    norm?: string | null;
    utils?: string | null;
    modulator?: string | null;
  },
): Record<string, string> {
  const vars: Record<string, string> = {
    name: answers.name,
    rapidVersion: rapidVersion ?? '',
    // Unknown (offline, or before the first publish) → no constraint, which
    // both registries read as "latest"; never a made-up floor.
    rapidSpec: rapidVersion === null ? '' : `@^${rapidVersion}`,
    ...normScaffoldVars(answers, {
      norm: extraVersions?.norm ?? null,
      utils: extraVersions?.utils ?? null,
    }),
    ...modulatorScaffoldVars(answers, extraVersions?.modulator ?? null),
    readmeExtras: [
      answers.norm
        ? '\n- `db:design` — edit the schema, `norm.design.json`, in a browser' +
          '\n- `db:generate` — write `models/` from it; do not edit or reformat those files'
        : '',
      answers.modulator === true
        ? '\n\n## Modules\n\n' +
          'The domain is in `modules/`, on `@tundralibs/modulator`, and\n' +
          '`routes/items.ts` serves it. `main.ts` turns the errors it throws into\n' +
          'HTTP ones.'
        : '',
      answers.docker === true
        ? '\n\n## Docker\n\n```bash\n' +
          // An image name has no capitals.
          `docker build -t ${answers.name.toLowerCase()} .\n` +
          `docker run -p 3000:3000 ${answers.name.toLowerCase()}\n\`\`\`` +
          (answers.norm
            ? '\n\nAdd `-v data:/app/data` to keep the SQLite file.'
            : '')
        : '',
    ].join(''),
    aiCommands: AI_COMMANDS,
  };
  vars.rapidVersionLabel = rapidVersion ?? 'latest';
  const { files: agentFiles, reference, claude } = agentDocs(rapidVersion, {
    ui: answers.ui === true,
    norm: answers.norm,
  });
  vars.aiReference = reference;
  vars.aiClaude = claude;
  const put = (tpl: string) => render(tpl, vars);
  const files: Record<string, string> = {
    '.gitignore': GITIGNORE,
    'README.md': put(README),
    'configs/Application.yaml': put(APPLICATION_YAML),
    // Both manifests, always — every package in this monorepo ships both,
    // and there's no runtime prompt to pick just one. An npm-shaped project
    // needs the @jsr scope pointed at npm.jsr.io or `npm install` 404s.
    'deno.json': put(DENO_JSON),
    'package.json': put(PACKAGE_JSON),
    '.npmrc': '@jsr:registry=https://npm.jsr.io\n',
    'main.ts': put(MAIN_PLAIN),
    'main.test.ts': render(MAIN_TEST, {
      ...vars,
      // With --ui the route is a page, so its answer is HTML.
      homeAssert: answers.ui === true
        ? 'assert.ok(res.text.includes(NAME));'
        : 'assert.deepEqual(res.body, { app: NAME, ok: true });',
    }),
  };
  if (answers.ui === true) {
    addUiFiles(files, vars, answers);
  }
  if (answers.norm) {
    files['models/Users.ts'] = MODEL_SAMPLE;
    files['models/mod.ts'] = MODELS_BARREL;
    files['norm.design.json'] = `${JSON.stringify(DESIGN, null, 2)}\n`;
    files['db.ts'] = DB;
    files['configs/Norm.yaml'] = NORM_YAML;
  }
  if (answers.modulator === true) {
    addModulatorFiles(files);
  }
  if (answers.docker === true) {
    addDockerFiles(files, answers);
  }
  Object.assign(files, agentFiles);
  // ONE source (AGENTS.md) + two pointers — always written, mirroring how
  // the tools resolve them; CLAUDE.md `@`-imports AGENTS.md and the guides.
  files['AGENTS.md'] = put(AGENTS_MD);
  files['CLAUDE.md'] = put(CLAUDE_MD);
  files['.github/copilot-instructions.md'] = put(COPILOT_MD);
  return files;
}

/**
 * The middleware catalog the generated guide carries — one row per shipped
 * factory. `cli.test.ts` asserts every factory the barrel exports is here.
 */
export const MIDDLEWARE_CATALOG: readonly (readonly [
  factory: string,
  purpose: string,
])[] = [
  [
    'secureHeaders()',
    'helmet set: nosniff, frame-options, referrer, HSTS (opt-in), CSP, COOP/COEP/OAC (ui surface), permissions-policy',
  ],
  [
    'cors({ origin, methods, allowedHeaders, exposedHeaders, credentials, maxAge })',
    'CORS + preflight; a disallowed origin gets no headers (the browser blocks)',
  ],
  [
    'timeout(seconds)',
    '504 past the deadline; the work keeps running',
  ],
  [
    'rateLimit({ max, window, key, headers, hooks, maxKeys })',
    'fixed window per address/connection; max is a number or (ctx) => number, with a key for the same caller; x-ratelimit-* + retry-after; hooks.increment is atomic',
  ],
  [
    'compress({ threshold })',
    'gzip/deflate for compressible types; Vary: Accept-Encoding; weakens an inner ETag',
  ],
  [
    'etag()',
    'strong content ETag + 304 for GET/HEAD 200s; register INSIDE compress()',
  ],
  [
    'csrf({ cookie, header, field, session, sameSite, secure, path })',
    'signed, session-bound double-submit token; register OUTSIDE session()',
  ],
  [
    'session({ hooks, cookie, idleTtl, absoluteTtl, rolling, sameSite, secure, path })',
    'lazy, hook-backed session — getSession(ctx) → get/set/delete/regenerate/destroy',
  ],
  [
    'idempotency({ scope, ttl, pendingTtl, header, replayedHeader, hooks, maxRecords })',
    'Idempotency-Key replays (fingerprinted): 409 in flight, 422 mismatch; scope is REQUIRED',
  ],
  [
    'pactAuth(pact, options) → { binding, authorize, login, logout, refresh, me }',
    'the @tundralibs/pact adapter (subpath ./middlewares/pact): the app.auth() binding, a per-route guard, the session handlers',
  ],
  [
    'onlyHTTP / onlySOCKET · guardHTTP / guardSOCKET · onlyApi / onlyUi',
    'scope helpers: skip, fail-closed reject, or HTTP-surface gate',
  ],
  [
    'markStateKeyUser(mw) · middlewareUsesStateKey · middlewareScope · getSession · memorySessionHooks / memoryRateLimitHooks / memoryIdempotencyHooks',
    'the helpers around them',
  ],
];

/** The docs shipped in the package — every `docs/*.md` (asserted by `cli.test.ts`). */
export const PACKAGE_DOCS: readonly (readonly [file: string, title: string])[] =
  [
    [
      'README.md',
      'README — the tour: installation, routing, binders, middleware, DI, validation, streaming, UI, endpoints, auth, observability, testing, CLI',
    ],
    [
      'docs/Rapid-Configuration.md',
      'Configuration — every Application.yaml key: type, default, unit, validation, consumer',
    ],
    [
      'docs/Rapid-Middleware.md',
      'Middleware — order and every option, hook and pitfall',
    ],
    [
      'docs/Rapid-Context.md',
      'Context & application object — what ctx carries per transport, input, output, services, every app.* member',
    ],
    [
      'docs/Rapid-Routes.md',
      'Routes — registering, options, path lists, groups, binders, socket commands',
    ],
    [
      'docs/Rapid-Migration.md',
      'Migration — moving off the removed module system, decorators and jobs',
    ],
    [
      'docs/Rapid-Testing.md',
      'Testing — client(), view(), the three lanes',
    ],
    [
      'docs/Rapid-Errors.md',
      'Errors — the throw→response pipeline, disclosure by mode, every RAPID_* code',
    ],
    [
      'docs/Rapid-Auth.md',
      'Authentication & authorization — bring-your-own auth and the pact adapter (HMAC, JWE)',
    ],
    [
      'docs/Rapid-UI.md',
      'UI — templates, layouts, swaps, forms, lazy regions, live channels, history',
    ],
    [
      'docs/Rapid-Endpoints.md',
      'Endpoints — health(), ready(), metrics(), openapi(), docs(): replies, options, probes and scrape target',
    ],
    [
      'docs/Rapid-MCP.md',
      'MCP — mcp(): tools and prompts for AI clients, access per tool, filtered lists, errors',
    ],
    [
      'docs/Rapid-OpenAPI.md',
      'OpenAPI — the document, security schemes, the docs() reference page, credential box, customization, third-party viewers',
    ],
    ['docs/Rapid-Database.md', 'Database access & connection pooling'],
    [
      'docs/Rapid-FullStack.md',
      'Full-stack architecture — wiring thin rAPId apps over modulator and norm, and using rAPId built-ins',
    ],
    [
      'examples/README.md',
      'Examples — four runnable apps (blog, kanban, dashboard, htmx) and where to start',
    ],
  ];

/**
 * Render a markdown table with every column padded to its widest cell —
 * `deno fmt`'s markdown formatter enforces this, so an unpadded table
 * (the naive `join('|')`) fails a fresh scaffold's OWN `deno fmt --check`.
 */
function markdownTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i]!.length))
  );
  const pad = (cells: string[]) =>
    `| ${cells.map((c, i) => c.padEnd(widths[i]!)).join(' | ')} |`;
  return [
    pad(headers),
    pad(widths.map((w) => '-'.repeat(w))),
    ...rows.map(pad),
  ].join('\n');
}

function errorTable(): string {
  const rows = Object.entries(RAPID_ERROR_CODES).map((
    [code, meta],
  ) => [`\`${code}\``, String(meta.status), meta.message]);
  return markdownTable(['Code', 'Status', 'PRODUCTION message'], rows);
}

function middlewareTable(): string {
  const rows = MIDDLEWARE_CATALOG.map(([f, p]) => [`\`${f}\``, p]);
  return markdownTable(['Factory', 'Purpose'], rows);
}

function docLinks(version: string | null): string {
  const base = version === null
    ? 'https://jsr.io/@tundralibs/rapid'
    : `https://jsr.io/@tundralibs/rapid/${version}`;
  return [
    'Pinned to the installed version (Node/Bun: also under `node_modules/@tundralibs/rapid/`):',
    '',
    ...PACKAGE_DOCS.map(([file, title]) =>
      // The examples are not in the published package — link the repo.
      `- [${title}](${
        file.startsWith('examples/')
          ? `https://github.com/TundraSoft/TundraLibs/blob/main/packages/rapid/${file}`
          : `${base}/${file}`
      })`
    ),
  ].join('\n');
}
