/**
 * @fileoverview Pure template generators for `modulator init`, `modulator add`,
 * and `modulator upgrade`. Returns `{ [relativePath]: content }` maps so
 * commands stay pure and testable without touching real network or global state.
 * @module
 */
import { AI_GUIDE_LINK, AI_GUIDE_SECTION } from '@tundralibs/norm/cli';

/** Runtime target for the generated multi-stage Dockerfile. */
export type DockerRuntime = 'deno' | 'bun' | 'node';

/** App shell kind supported by `modulator init` and `modulator add`. */
export type AppKind = 'api' | 'ui' | 'worker';

/** Options resolved by `modulator init`. */
export interface ScaffoldOptions {
  readonly name: string;
  readonly norm: boolean;
  readonly rapid: boolean;
  readonly ui: boolean;
  readonly worker: boolean;
  readonly docker: boolean;
  readonly runtime: DockerRuntime;
  readonly versions: Readonly<Record<string, string>>;
}

/** Package names whose latest versions `init` resolves from JSR. */
export const CORE_PACKAGES: readonly string[] = [
  'modulator',
  'ambient',
  'doctor',
  'guardian',
  'utils',
];

/** Optional packages resolved when their layer is enabled. */
export const OPTIONAL_PACKAGES: Readonly<Record<string, readonly string[]>> = {
  norm: ['norm'],
  rapid: ['rapid'],
  worker: ['cronus'],
};

const FALLBACK_VERSIONS: Readonly<Record<string, string>> = {
  modulator: '0.1.0',
  ambient: '0.2.0',
  doctor: '1.0.0',
  guardian: '1.0.0',
  utils: '1.0.0',
  norm: '1.19.0',
  rapid: '0.21.0',
  cronus: '1.0.0',
};

const ver = (versions: Readonly<Record<string, string>>, pkg: string): string =>
  versions[pkg] ?? FALLBACK_VERSIONS[pkg] ?? '0.1.0';

const jsrDep = (
  versions: Readonly<Record<string, string>>,
  pkg: string,
): string => `jsr:@tundralibs/${pkg}@^${ver(versions, pkg)}`;

const npmDep = (
  versions: Readonly<Record<string, string>>,
  pkg: string,
): string => `npm:@jsr/tundralibs__${pkg}@^${ver(versions, pkg)}`;

const toPascal = (value: string): string =>
  value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('') || 'App';

/** Pointer written to `.github/copilot-instructions.md`. */
export const COPILOT_BODY =
  `Read [AGENTS.md](../AGENTS.md) before editing this repository. It links the
generated TundraLibs guides (\`modulator.agent.md\`) and states the workspace
boundary rules between \`core/\` and \`apps/*\`.`;

/** Generated AI agent docs for `init` and `upgrade`. */
export function agentDocs(
  modulatorVersion: string | null,
  layers: {
    readonly norm: boolean;
    readonly rapid: boolean;
    readonly worker: boolean;
  },
): {
  readonly files: Readonly<Record<string, string>>;
  readonly agents: string;
  readonly claude: string;
} {
  const versionTag = modulatorVersion ? `v${modulatorVersion}` : 'latest';
  const guide = `# Modulator Workspace Guide (${versionTag})

This workspace separates the **shared domain core** (\`core/\`, powered by
\`@tundralibs/modulator\`) from **thin app shells** (\`apps/*\`).

## Golden rules

1. **\`core/\` never imports \`@tundralibs/rapid\`** or any HTTP/transport types.
   Apps in \`apps/*\` import from \`core/\`, never the other way around.
2. **Modules are singletons; requests are ephemeral.** \`ModuleManager\` builds
   each \`BaseModule\` lazily once. Never store \`caller\`, \`requestId\`, or
   request-scoped DB transactions on \`this\` fields — read them via getters
   backed by \`@tundralibs/ambient\`.
3. **Config is validated once at boot.** Declare schemas in
   \`core/config/schema.ts\` (\`@tundralibs/guardian\`) and pass loaded config
   into \`bootCore(rawConfig)\`. Modules read config via \`inject(CoreConfigToken)\`.
4. **Domain errors map once at the transport boundary.** Modules throw
   \`AppError\` (a \`ModuleError\` subclass). Rapid apps map \`AppError\` to
   \`RapidError\` once in \`apps/_shared/errorMap.ts\` via \`app.mapError()\`.
5. **In-process events vs cross-process work.** \`static events\` / \`static hears\`
   run in-process inside one \`ModuleManager\`. For work handled by a separate
   worker process, persist a job/outbox record instead of relying on in-memory emits.

## Commands

- \`deno task test\` / \`bun test\` — run core and app test suites
- \`deno task check\` — type-check workspace entrypoints
${
    layers.norm
      ? `- \`deno task db:design\` — open NORM's visual schema designer on \`core/norm.design.json\`
- \`deno task db:generate\` — regenerate \`core/models/\` from \`core/norm.design.json\`
`
      : ''
  }- \`deno run -A core/cli/seed.ts\` — run domain modules directly without any app
- \`deno run -A jsr:@tundralibs/modulator/cli add <name> --type api|ui|worker\` — add a new app shell

## Testing

- **Domain tests (\`core/modules/*.test.ts\`):** use \`harness()\` and \`stub()\`
  from \`@tundralibs/modulator/testing\`, wrapped in \`ambient.run({ caller }, ...)\`.
${
    layers.rapid
      ? '- **App tests (`apps/*/main.test.ts`):** use `client(app)` from `@tundralibs/rapid/testing`.\n'
      : ''
  }`;

  const files: Record<string, string> = { 'modulator.agent.md': guide };

  if (layers.norm) {
    files['norm.agent.md'] = AI_GUIDE_SECTION;
  }
  if (layers.rapid) {
    files['rapid.agent.md'] = `# rAPId App Shell Guide

Each HTTP/UI/WS/MCP app under \`apps/*\` is a thin \`@tundralibs/rapid\` shell
over \`core/\`:

- **Bootstrap once via \`apps/_shared/createApp.ts\`:** calls
  \`Application.initialize(...)\`, boots \`core/\`, attaches \`seedAmbient\`,
  registers \`app.mapError(mapAppError)\`, and wires
  \`app.onStop(async () => { await core.close(); })\`.
- **Routes stay thin:** use \`app.group('/prefix')\`, binders from
  \`@tundralibs/rapid/binders\` (\`param\`, \`query\`, \`payload\`), declare
  \`{ response }\` schemas on data routes and \`{ access }\` on guarded routes,
  delegate to \`core.modules.getModule(...)\`, and return \`{ content }\` (or
  \`ctx.redirect(...)\`).
- **UI pages:** use \`html\` / \`template\` from \`@tundralibs/rapid/ui\` with
  shared components from \`packages/ui/\` (or \`apps/_shared/ui/\`).
- **Testing:** use \`client(app)\` from \`@tundralibs/rapid/testing\`.
`;
  }

  const agents = `## Modulator workspace

Read [modulator.agent.md](./modulator.agent.md) before changing \`core/\` or \`apps/*\`.

- Keep \`core/\` free of \`@tundralibs/rapid\` imports.
- Read caller/request context via \`@tundralibs/ambient\` getters, never module fields.
- Validate config in \`core/config/schema.ts\` and wire services in \`core/services/boot.ts\`.${
    layers.norm
      ? `\n- Edit schema visually with \`deno task db:design\` (\`norm design\`) and regenerate with \`deno task db:generate\` (\`norm generate\`).\n\n${AI_GUIDE_LINK}`
      : ''
  }${
    layers.rapid
      ? '\n- Read [rapid.agent.md](./rapid.agent.md) when adding routes, UI pages, sockets, or MCP tools in `apps/*`.'
      : ''
  }${
    layers.worker
      ? '\n- Run background jobs in `apps/worker/` inside `ambient.run({ caller: SYSTEM_CALLER }, ...)`.'
      : ''
  }`;

  const claudeLines = ['@AGENTS.md', '@modulator.agent.md'];
  if (layers.norm) claudeLines.push('@norm.agent.md');
  if (layers.rapid) claudeLines.push('@rapid.agent.md');
  const claude = claudeLines.join('\n');

  return {
    files,
    agents,
    claude,
  };
}

function normDesignJson(name: string): string {
  const schemaName = toPascal(name);
  return JSON.stringify(
    {
      format: 1,
      name: schemaName,
      entities: [
        {
          key: 'Items',
          name: 'items',
          columns: [
            { name: 'id', use: 'ulid' },
            { name: 'title', use: 'varchar', length: 200 },
            {
              name: 'createdAt',
              use: 'timestamp',
              default: { $$_expression: 'NOW' },
            },
          ],
          pk: ['id'],
        },
      ],
    },
    null,
    2,
  ) + '\n';
}

function normYaml(): string {
  return `# Dialect is data, never code — switch databases by editing this file.
NORM_DB:
  name: app
  url: sqlite://./data/app.db
  # url: postgres://user:pass@localhost:5432/app
  # url: maria://user:pass@localhost:3306/app
  # url: mongo://localhost:27017/app
  # url: neon://user:pass@ep-example.neon.tech/app
  # url: turso://db-org.turso.io?authToken=\${TURSO_AUTH_TOKEN}
`;
}

function dockerFiles(
  apps: readonly { readonly name: string; readonly kind: AppKind }[],
  runtime: DockerRuntime,
): Record<string, string> {
  const defaultApp = apps[0]?.name ?? 'api';
  let dockerfile: string;
  if (runtime === 'deno') {
    dockerfile = `FROM denoland/deno:2.2.4
ARG APP=${defaultApp}
WORKDIR /app
COPY . .
RUN deno cache apps/\${APP}/main.ts
ENV APP_NAME=\${APP}
CMD ["sh", "-c", "deno run -A apps/\${APP_NAME}/main.ts"]
`;
  } else if (runtime === 'bun') {
    dockerfile = `FROM oven/bun:1.2
ARG APP=${defaultApp}
WORKDIR /app
COPY package.json ./
COPY core/package.json ./core/package.json
COPY . .
RUN bun install
ENV APP_NAME=\${APP}
CMD ["sh", "-c", "bun run apps/\${APP_NAME}/main.ts"]
`;
  } else {
    dockerfile = `FROM node:22-slim
ARG APP=${defaultApp}
WORKDIR /app
COPY . .
RUN npm install
ENV APP_NAME=\${APP}
CMD ["sh", "-c", "node --import tsx apps/\${APP_NAME}/main.ts"]
`;
  }

  const dockerignore = `.git
node_modules
data
*.log
.env
`;

  const services: string[] = [];
  let port = 8000;
  for (const app of apps) {
    const isHttp = app.kind === 'api' || app.kind === 'ui';
    const lines = [
      `  ${app.name}:`,
      `    build:`,
      `      context: .`,
      `      args:`,
      `        APP: ${app.name}`,
    ];
    if (isHttp) {
      port += 1;
      lines.push(`    ports:`, `      - "${port}:8000"`);
    }
    lines.push(`    restart: unless-stopped`);
    services.push(lines.join('\n'));
  }

  const compose = services.length > 0
    ? `services:\n${services.join('\n\n')}\n`
    : `services:\n  core:\n    build:\n      context: .\n`;

  return {
    Dockerfile: dockerfile,
    '.dockerignore': dockerignore,
    'docker-compose.yml': compose,
  };
}

/** Generate the shared `apps/_shared/` rapid <-> core bridge files. */
export function sharedRapidBridge(): Record<string, string> {
  return {
    'apps/_shared/errorMap.ts': `import { RapidError } from '@tundralibs/rapid';
import { AppError } from '../../core/errors/AppError.ts';

/** Translate domain AppError codes to RapidError once across all surfaces. */
export function mapAppError(error: unknown): unknown {
  if (!(error instanceof AppError)) return error;
  switch (error.code) {
    case 'NOT_FOUND':
      return new RapidError('RAPID_NOT_FOUND', { message: error.message });
    case 'FORBIDDEN':
      return new RapidError('RAPID_ACCESS_DENIED', { message: error.message });
    case 'CONFLICT':
      return new RapidError('RAPID_CONFLICT', { message: error.message });
    case 'VALIDATION':
      return new RapidError('RAPID_VALIDATION_FAILED', {
        message: error.message,
      });
    default:
      return new RapidError('RAPID_UNHANDLED', { message: error.message });
  }
}
`,
    'apps/_shared/ambient.ts': `import { ambient } from '@tundralibs/ambient';
import type { RapidMiddleware } from '@tundralibs/rapid';

/** Seed request-scoped ambient context before route handlers run. */
export const seedAmbient: RapidMiddleware = (ctx, next) =>
  ambient.run(
    {
      requestId: ctx.requestId,
      caller: undefined,
    },
    next,
  );
`,
    'apps/_shared/createApp.ts':
      `import { Application } from '@tundralibs/rapid';
import { bootCore, type CoreRuntime } from '../../core/services/boot.ts';
import { seedAmbient } from './ambient.ts';
import { mapAppError } from './errorMap.ts';

/** Boot core + rapid with unified ambient, error mapping, and shutdown. */
export async function createRapidApp(
  name: string,
  configDir?: string,
): Promise<{ readonly app: Application; readonly core: CoreRuntime }> {
  const app = configDir
    ? await Application.initialize(configDir)
    : await Application.initialize({ name });
  const core = await bootCore(
    app.config.get<Record<string, unknown>>('core', {}),
  );

  app.use(seedAmbient);
  app.mapError(mapAppError);
  app.onStop(async () => {
    await core.close();
  });

  return { app, core };
}
`,
  };
}

/** Generate files for one app under `apps/<appName>/`. */
export function scaffoldApp(
  appName: string,
  kind: AppKind,
  port = 8001,
): Record<string, string> {
  const dir = `apps/${appName}`;
  if (kind === 'worker') {
    return {
      [`${dir}/main.ts`]: `import { Cronus } from '@tundralibs/cronus';
import { onSignal } from '@tundralibs/compat/runtime';
import { runWithCaller, SYSTEM_CALLER } from '../../core/context/ambient.ts';
import { bootCore } from '../../core/services/boot.ts';

const core = await bootCore({});
const cron = new Cronus();

cron.add('heartbeat', '*/5 * * * *', async () => {
  await runWithCaller(SYSTEM_CALLER, async () => {
    const items = await core.modules.getModule('app:Items').list();
    console.log(\`[${appName}] items count: \${items.length}\`);
  });
});

const shutdown = async () => {
  cron.stop();
  await core.close();
};

onSignal('SIGINT', () => void shutdown());
onSignal('SIGTERM', () => void shutdown());

if (import.meta.main) {
  cron.start();
  console.log('[${appName}] worker started');
}
`,
    };
  }

  if (kind === 'ui') {
    return {
      [`${dir}/configs/Application.yaml`]: `name: ${appName}
server:
  port: ${port}
`,
      [`${dir}/main.ts`]:
        `import { html, template } from '@tundralibs/rapid/ui';
import { createRapidApp } from '../_shared/createApp.ts';

const ItemsPage = template<readonly { id: string; title: string }[]>(
  (items) =>
    html\`<main>
      <h1>${toPascal(appName)}</h1>
      <ul>
        \${items.map((item) => html\`<li>\${item.title}</li>\`)}
      </ul>
    </main>\`,
  'ItemsPage',
);

export async function buildApp() {
  const { app, core } = await createRapidApp('${appName}');
  app.ui({ prefer: 'html' });

  app.get(
    '/',
    { template: { render: ItemsPage } },
    async () => ({
      content: await core.modules.getModule('app:Items').list(),
    }),
  );

  return { app, core };
}

if (import.meta.main) {
  const { app } = await buildApp();
  await app.start();
  console.log(\`[${appName}] listening on \${app.address}\`);
}
`,
    };
  }

  // kind === 'api'
  return {
    [`${dir}/configs/Application.yaml`]: `name: ${appName}
server:
  port: ${port}
`,
    [`${dir}/routes/items.ts`]:
      `import { Guardian } from '@tundralibs/guardian';
import type { Application } from '@tundralibs/rapid';
import { param, payload } from '@tundralibs/rapid/binders';
import type { AppModules } from '../../../core/modules/mod.ts';

const ItemSchema = Guardian.object({
  id: Guardian.string(),
  title: Guardian.string(),
});

const CreateItemSchema = Guardian.object({
  title: Guardian.string().minLength(1),
});

export function itemRoutes(app: Application, modules: AppModules): void {
  const group = app.group('/items');

  group.get(
    '/',
    { response: Guardian.array(ItemSchema) },
    async () => ({
      content: await modules.getModule('app:Items').list(),
    }),
  );

  group.get(
    '/:id:',
    { bind: [param('id')], response: ItemSchema },
    async (id) => ({
      content: await modules.getModule('app:Items').get(id),
    }),
  );

  group.post(
    '/',
    { bind: [payload(CreateItemSchema)], response: ItemSchema },
    async (body) => ({
      status: 201,
      content: await modules.getModule('app:Items').create(body.title),
    }),
  );
}
`,
    [`${dir}/main.ts`]:
      `import { createRapidApp } from '../_shared/createApp.ts';
import { itemRoutes } from './routes/items.ts';

export async function buildApp() {
  const { app, core } = await createRapidApp('${appName}');
  itemRoutes(app, core.modules);
  return { app, core };
}

if (import.meta.main) {
  const { app } = await buildApp();
  await app.start();
  console.log(\`[${appName}] listening on \${app.address}\`);
}
`,
    [`${dir}/main.test.ts`]:
      `import { describe, it } from '@tundralibs/compat/test';
import { client } from '@tundralibs/rapid/testing';
import { buildApp } from './main.ts';

describe('${appName} routes', () => {
  it('creates and lists items through core modules', async () => {
    const { app, core } = await buildApp();
    try {
      const api = client(app);
      const created = await api.post('/items', {
        body: { title: 'Hello modulator' },
      });
      if (created.status !== 201) {
        throw new Error(\`Expected 201, got \${created.status}\`);
      }

      const listed = await api.get('/items');
      if (listed.status !== 200) {
        throw new Error(\`Expected 200, got \${listed.status}\`);
      }
      if ((listed.json() as unknown[]).length !== 1) {
        throw new Error('Expected 1 item');
      }
    } finally {
      await core.close();
    }
  });
});
`,
  };
}

/** Generate the full file map for `modulator init`. */
export function scaffoldWorkspace(
  options: ScaffoldOptions,
): Record<string, string> {
  const { name, norm, rapid, ui, worker, docker, runtime, versions } = options;
  const hasRapid = rapid || ui;
  const apps: { readonly name: string; readonly kind: AppKind }[] = [];
  if (rapid) apps.push({ name: 'api', kind: 'api' });
  if (ui) apps.push({ name: 'web', kind: 'ui' });
  if (worker) apps.push({ name: 'worker', kind: 'worker' });

  const pkgs = [
    ...CORE_PACKAGES,
    ...(norm ? OPTIONAL_PACKAGES.norm! : []),
    ...(hasRapid ? OPTIONAL_PACKAGES.rapid! : []),
    ...(worker ? OPTIONAL_PACKAGES.worker! : []),
  ];

  const denoImports: Record<string, string> = {};
  const npmDeps: Record<string, string> = {};
  for (const pkg of pkgs) {
    denoImports[`@tundralibs/${pkg}`] = jsrDep(versions, pkg);
    npmDeps[`@tundralibs/${pkg}`] = npmDep(versions, pkg);
  }
  denoImports['@tundralibs/compat'] = jsrDep(versions, 'compat');
  npmDeps['@tundralibs/compat'] = npmDep(versions, 'compat');

  const denoTasks: Record<string, string> = {
    test: 'deno test -A',
    check: 'deno check core/modules/mod.ts',
  };
  const npmScripts: Record<string, string> = {
    test: 'bun test',
  };
  if (norm) {
    denoTasks['db:design'] =
      'deno run -A jsr:@tundralibs/norm/cli design ./core/norm.design.json';
    denoTasks['db:generate'] =
      'deno run -A jsr:@tundralibs/norm/cli generate ./core/norm.design.json --out ./core/models';
    npmScripts['db:design'] =
      'npx jsr:@tundralibs/norm/cli design ./core/norm.design.json';
    npmScripts['db:generate'] =
      'npx jsr:@tundralibs/norm/cli generate ./core/norm.design.json --out ./core/models';
  }
  for (const app of apps) {
    denoTasks[`dev:${app.name}`] = `deno run -A apps/${app.name}/main.ts`;
    npmScripts[`dev:${app.name}`] = `bun run apps/${app.name}/main.ts`;
  }

  const files: Record<string, string> = {
    'deno.json': JSON.stringify(
      {
        name,
        nodeModulesDir: 'none',
        tasks: denoTasks,
        imports: denoImports,
      },
      null,
      2,
    ) + '\n',
    'package.json': JSON.stringify(
      {
        name,
        private: true,
        type: 'module',
        scripts: npmScripts,
        dependencies: npmDeps,
      },
      null,
      2,
    ) + '\n',
    '.gitignore': `node_modules/
data/
.env
*.log
`,
    'core/config/schema.ts': `import { Guardian } from '@tundralibs/guardian';

/** Shared domain configuration validated once at boot. */
export const CoreConfigSchema = Guardian.object({
  appName: Guardian.string().optional('${name}'),${
      norm
        ? "\n  databaseUrl: Guardian.string().optional('sqlite://./data/app.db'),"
        : ''
    }
});

export type CoreConfig = {
  readonly appName: string;${norm ? '\n  readonly databaseUrl: string;' : ''}
};
`,
    'core/context/ambient.ts': `import { ambient } from '@tundralibs/ambient';

export interface Caller {
  readonly id: string;
  readonly permissions: readonly string[];
}

export const SYSTEM_CALLER: Caller = {
  id: 'system',
  permissions: ['*'],
};

export function currentCaller(): Caller | undefined {
  return ambient.get()?.caller as Caller | undefined;
}

export function runWithCaller<R>(
  caller: Caller,
  work: () => R | Promise<R>,
): Promise<R> {
  return Promise.resolve(ambient.run({ caller }, work));
}
`,
    'core/errors/AppError.ts':
      `import { ModuleError } from '@tundralibs/modulator';

const CODES = {
  NOT_FOUND: '\${resource} not found',
  FORBIDDEN: 'Missing permission: \${permission}',
  CONFLICT: '\${resource} already exists',
  VALIDATION: '\${reason}',
} as const;

/** Domain error base class mapped once at each transport boundary. */
export class AppError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}
`,
    'core/services/tokens.ts': `import { label } from '@tundralibs/doctor';
import type { CoreConfig } from '../config/schema.ts';

export const CoreConfigToken = label<CoreConfig>('CoreConfig');
`,
    'core/services/boot.ts': `import { ambient } from '@tundralibs/ambient';
import { Doctor } from '@tundralibs/doctor';
import { ModuleManager } from '@tundralibs/modulator';
import { type CoreConfig, CoreConfigSchema } from '../config/schema.ts';
import { SYSTEM_CALLER } from '../context/ambient.ts';
import { type AppModules, MODULES } from '../modules/mod.ts';
import { CoreConfigToken } from './tokens.ts';

export interface CoreRuntime {
  readonly config: CoreConfig;
  readonly modules: AppModules;
  close(): Promise<void>;
}

/** Validate core config, stock singletons, and build the ModuleManager. */
export async function bootCore(
  rawConfig: Record<string, unknown>,
): Promise<CoreRuntime> {
  const parsed = CoreConfigSchema.parse(rawConfig) as CoreConfig;
  Doctor.stock(CoreConfigToken, parsed);

  const modules = ModuleManager.from(MODULES);
  modules.wrapHearers((run) => ambient.run({ caller: SYSTEM_CALLER }, run));

  return {
    config: parsed,
    modules,
    async close() {
      await modules.idle(5_000);
    },
  };
}
`,
    'core/modules/ProductModule.ts':
      `import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import { type Caller, currentCaller } from '../context/ambient.ts';
import { AppError } from '../errors/AppError.ts';
import { CoreConfigToken } from '../services/tokens.ts';

/** Shared base class for all domain modules in this product. */
export abstract class ProductModule<
  E extends object = Record<never, never>,
> extends BaseModule<E> {
  protected readonly _config = inject(CoreConfigToken);

  protected get _caller(): Caller | undefined {
    return currentCaller();
  }

  protected _require(permission: string): void {
    const perms = this._caller?.permissions ?? [];
    if (!perms.includes('*') && !perms.includes(permission)) {
      throw new AppError('FORBIDDEN', { module: this.name, permission });
    }
  }
}
`,
    'core/modules/Items.ts': `import { AppError } from '../errors/AppError.ts';
import { ProductModule } from './ProductModule.ts';

export type Item = {
  readonly id: string;
  readonly title: string;
};

export class Items extends ProductModule<{ created: Item }> {
  public static readonly module = 'app:Items';
  public static readonly events = {
    created: 'Emitted after a new item is created',
  } as const;

  private readonly __items = new Map<string, Item>();

  public list(): Promise<Item[]> {
    return Promise.resolve([...this.__items.values()]);
  }

  public get(id: string): Promise<Item> {
    const item = this.__items.get(id);
    if (!item) {
      throw new AppError('NOT_FOUND', { module: this.name, resource: id });
    }
    return Promise.resolve(item);
  }

  public async create(title: string): Promise<Item> {
    const item: Item = { id: crypto.randomUUID(), title };
    this.__items.set(item.id, item);
    await this._emit('created', item);
    return item;
  }
}
`,
    'core/modules/mod.ts':
      `import type { ModuleManager } from '@tundralibs/modulator';
import { Items } from './Items.ts';

export const MODULES = [Items] as const;

export type AppModules = ModuleManager<(typeof MODULES)[number]>;
`,
    'core/modules/Items.test.ts':
      `import { describe, it } from '@tundralibs/compat/test';
import { Doctor } from '@tundralibs/doctor';
import { harness } from '@tundralibs/modulator/testing';
import { runWithCaller, SYSTEM_CALLER } from '../context/ambient.ts';
import { CoreConfigToken } from '../services/tokens.ts';
import { MODULES } from './mod.ts';

describe('Items module', () => {
  it('creates items and emits app:Items:created', async () => {
    Doctor.stock(CoreConfigToken, { appName: '${name}'${
        norm ? ", databaseUrl: 'sqlite://:memory:'" : ''
      } });
    const { app, events } = harness(MODULES);
    const created = await runWithCaller(SYSTEM_CALLER, () =>
      app.getModule('app:Items').create('First item'));
    if (created.title !== 'First item') {
      throw new Error(\`Unexpected title: \${created.title}\`);
    }
    if (events.length !== 1 || events[0]?.name !== 'app:Items:created') {
      throw new Error('Expected app:Items:created event');
    }
  });
});
`,
    'core/cli/seed.ts':
      `import { runWithCaller, SYSTEM_CALLER } from '../context/ambient.ts';
import { bootCore } from '../services/boot.ts';

/** Example: run core modules directly without any HTTP/app shell. */
const core = await bootCore({});
try {
  await runWithCaller(SYSTEM_CALLER, async () => {
    const item = await core.modules.getModule('app:Items').create(
      'Seeded item',
    );
    console.log('Seeded:', item);
  });
} finally {
  await core.close();
}
`,
  };

  if (norm) {
    files['configs/Norm.yaml'] = normYaml();
    files['core/norm.design.json'] = normDesignJson(name);
    files['core/models/Items.ts'] =
      `import { Column, Entity } from '@tundralibs/norm';

export const Items = Entity('items', {
  id: Column.ulid(),
  title: Column.varchar(200),
  createdAt: Column.timestamp().default({ $$_expression: 'NOW' }),
}, { pk: ['id'] });
`;
    files['core/models/mod.ts'] =
      `import { Schema, use } from '@tundralibs/norm';
import { Items } from './Items.ts';

export const AppSchema = Schema('${toPascal(name)}', { Items });
export const registry = use(AppSchema);
`;
  }

  if (hasRapid) {
    Object.assign(files, sharedRapidBridge());
  }

  let nextPort = 8001;
  for (const app of apps) {
    Object.assign(files, scaffoldApp(app.name, app.kind, nextPort));
    if (app.kind !== 'worker') nextPort += 1;
  }

  if (docker) {
    Object.assign(files, dockerFiles(apps, runtime));
  }

  return files;
}
