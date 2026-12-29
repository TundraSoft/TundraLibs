/**
 * @fileoverview The files `modulator init`, `add` and `upgrade` write, as
 * `{ [relativePath]: content }` maps. Nothing here touches the disk or the
 * network.
 * @module
 */

/** The runtime a generated `Dockerfile` runs the apps on. */
export type DockerRuntime = 'deno' | 'bun' | 'node';

/** The kinds of app `init` and `add` write. */
export type AppKind = 'api' | 'ui' | 'worker';

/** One app under `apps/`. A worker has no port. */
export type App = {
  readonly name: string;
  readonly kind: AppKind;
  readonly port?: number;
};

/** What `modulator init` was asked for. */
export type ScaffoldOptions = {
  readonly name: string;
  readonly norm: boolean;
  readonly docker: boolean;
  readonly runtime: DockerRuntime;
  readonly apps: readonly App[];
  /** The latest version of every package used; `null` when it is not known. */
  readonly versions: Readonly<Record<string, string | null>>;
};

/** The packages every workspace uses. */
export const CORE_PACKAGES: readonly string[] = [
  'ambient',
  'compat',
  'doctor',
  'guardian',
  'modulator',
  'utils',
];

/** The package each kind of app needs besides {@link CORE_PACKAGES}. */
export const APP_PACKAGE: Readonly<Record<AppKind, string>> = {
  api: 'rapid',
  ui: 'rapid',
  worker: 'cronus',
};

/** The port of a workspace's first HTTP app; each further one takes the next. */
export const FIRST_PORT = 8001;

/** `--import tsx` runs TypeScript on every Node the projects support. */
const NODE = 'node --import tsx';
const NORM_CLI = {
  deno: 'deno run -A jsr:@tundralibs/norm/cli',
  node: `${NODE} node_modules/@tundralibs/norm/cli/mod.ts`,
};

/** The parts of `deno.json` and `package.json` that `init` and `add` fill. */
export type ManifestEntries = {
  readonly imports: Record<string, string>;
  readonly tasks: Record<string, string>;
  readonly dependencies: Record<string, string>;
  readonly scripts: Record<string, string>;
};

/**
 * What `apps` and the packages in `versions` add to the two manifests. A
 * package whose version is not known gets none, which both registries read as
 * the latest.
 */
export function manifestEntries(
  apps: readonly App[],
  versions: Readonly<Record<string, string | null>>,
): ManifestEntries {
  const packages = (prefix: string) =>
    Object.fromEntries(
      Object.entries(versions).map(([pkg, version]) => [
        `@tundralibs/${pkg}`,
        `${prefix}${pkg}${version === null ? '' : `@^${version}`}`,
      ]),
    );
  const start = (command: string) =>
    Object.fromEntries(
      apps.map((
        { name },
      ) => [`dev:${name}`, `${command} apps/${name}/main.ts`]),
    );
  return {
    imports: packages('jsr:@tundralibs/'),
    tasks: start('deno run -A'),
    dependencies: packages('npm:@jsr/tundralibs__'),
    scripts: start(NODE),
  };
}

const toPascal = (value: string): string =>
  value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join('');

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

// ── the AI guide ────────────────────────────────────────────────────────

/** `modulator.agent.md`. */
export function agentGuide(modulatorVersion: string | null): string {
  return `# Modulator workspace guide (${
    modulatorVersion === null ? 'latest' : `v${modulatorVersion}`
  })

\`core/\` holds the domain: modules built on \`@tundralibs/modulator\`. Each app
in \`apps/\` is a thin shell that boots the core and calls it.

## Rules

1. **\`core/\` never imports \`@tundralibs/rapid\`** or anything else of HTTP.
   Apps import from \`core/\`, never the other way around.
2. **A module lives as long as its core.** Never keep a caller, a request id or
   a transaction in a field: read it in a getter, from \`@tundralibs/ambient\`.
3. **Config is checked once, at boot.** \`bootCore()\` reads \`configs/\`, checks
   \`Core.yaml\` against \`core/config/schema.ts\` and stocks what modules inject.
   A new shared item gets a label in \`core/services/tokens.ts\`, a
   \`stock\` call in \`core/services/boot.ts\` and a field on \`ProductModule\`.
4. **Domain errors are mapped once.** Modules throw \`AppError\`;
   \`apps/_shared/errorMap.ts\` turns its codes into \`RapidError\`s.
5. **Events stay in one process.** An app does not hear what another app emits.
   Save work meant for a worker in the database.

## Commands

On Deno these are \`deno task <name>\` and on Node \`npm run <name>\`. The
scripts in \`package.json\` run Node: on Bun use \`bun test\`, and \`bun <file>\`
with the file a script names.

- \`test\` runs every test.
- \`dev:<app>\` starts an app. Its port is in \`apps/<app>/configs/Application.yaml\`.
- \`check\` type-checks everything. It is a Deno task only.

\`core/cli/seed.ts\` calls a module without any app.

Two commands of the modulator CLI, \`deno run -A jsr:@tundralibs/modulator/cli\`
or \`${NODE} node_modules/@tundralibs/modulator/cli/mod.ts\`:

- \`add <name> --type api|ui|worker\` adds an app.
- \`upgrade\` updates the \`@tundralibs/*\` versions and this file.

## The database, in a workspace made with \`--norm\`

\`configs/Norm.yaml\` names the database. To change the schema:

1. Edit \`core/norm.design.json\`, by hand or with \`db:design\`. A column added
   to a table that has rows must be \`"nullable": true\`.
2. \`db:generate\` writes \`core/models/\`. Do not edit or reformat those files.
3. \`db:snapshot\` writes the next file in \`core/migrations/\`. Commit it.
4. Each app applies new migrations when it boots. It stops at one that drops a
   table or a column: \`db:migrate\` applies that one, and the data is gone.

## Tests

- A module: \`bootCore()\`, then call it. \`harness()\` and \`stub()\` of
  \`@tundralibs/modulator/testing\` replace the modules it calls; boot the core
  first, since they inject the same items.
- A rapid app: \`buildApp()\`, then \`client(app)\` of
  \`@tundralibs/rapid/testing\`.
- With norm, pass \`{ database: MEMORY_DB }\` to either, so a test never writes
  to \`data/\`.

## Guides of the other packages

norm and rapid write their own. Where the workspace uses them, run the
\`upgrade\` of \`@tundralibs/norm/cli\` for \`norm.agent.md\` and the one of
\`@tundralibs/rapid/cli\` for \`rapid.agent.md\`.
`;
}

/** The section of `AGENTS.md`. */
export const AGENTS_BODY = `## Modulator workspace

Read [modulator.agent.md](./modulator.agent.md) before changing \`core/\` or
\`apps/\`.

- Keep \`core/\` free of \`@tundralibs/rapid\`.
- Read the caller from \`@tundralibs/ambient\`, never from a module's field.`;

/** The section of `CLAUDE.md`. */
export const CLAUDE_BODY = `@AGENTS.md

@modulator.agent.md`;

/** The section of `.github/copilot-instructions.md`. */
export const COPILOT_BODY =
  `Read [AGENTS.md](../AGENTS.md) before editing this repository.`;

// ── the database (--norm) ───────────────────────────────────────────────

const NORM_YAML =
  `# The database, read by core/services/boot.ts. \`dialect\` is sqlite, postgres,
# maria, mongo, neon, turso or d1, and each has its own keys beside it, listed
# at https://jsr.io/@tundralibs/norm. \${VAR} is filled in from the environment
# or from configs/.env.
NORM_DB:
  dialect: sqlite
  path: ./data
  busyTimeoutMs: 5000 # the apps share one file, so wait for each other's writes
`;

const DESIGN = {
  format: 1,
  name: 'App',
  entities: [
    {
      key: 'Items',
      name: 'items',
      columns: [
        { name: 'id', use: 'ulid' },
        { name: 'title', use: 'varchar', length: 200 },
        { name: 'createdAt', use: 'timestamp', default: { expression: 'NOW' } },
      ],
      pk: ['id'],
    },
  ],
};

// What `norm generate` writes for DESIGN, to the byte: it replaces only files
// whose hash still matches. `templates.test.ts` runs it to compare.
const GENERATED =
  `// Generated by \`norm generate\` from a design file. Change the design file
// and run \`norm generate\` again instead of editing this file.
`;

const MODEL_ITEMS = `${GENERATED}// norm-generate-hash: 490c80ea8ec63ddf
import { Column, Entity } from '@tundralibs/norm/definition';

export const Items = Entity('items', {
  id: Column.ulid(),
  title: Column.varchar(200),
  createdAt: Column.timestamp().default({ $$_expression: 'NOW' }),
}, { pk: ['id'] });
`;

const MODEL_BARREL = `${GENERATED}// norm-generate-hash: f5dc957ac6e73fcd
import { Schema } from '@tundralibs/norm/definition';
import { Items } from './Items.ts';

export const AppSchema = Schema('App', { Items });
`;

// What `db:snapshot` writes for those models, compared by the same test.
const MIGRATION = {
  format: 1,
  generatedAt: '2026-12-29T00:00:00.000Z',
  hash: 'c545533bad7c43d8',
  entities: {
    Items: {
      kind: 'TABLE',
      name: 'items',
      columns: {
        createdAt: { type: 'TIMESTAMP' },
        id: { type: 'VARCHAR', length: 26 },
        title: { type: 'VARCHAR', length: 200 },
      },
      primaryKeys: ['id'],
    },
  },
};

const DB = `// sqlite is the one engine norm's root import leaves out.
import '@tundralibs/norm/engines/sqlite';
import { fileURLToPath } from 'node:url';
import { Norm, type NormConfig } from '@tundralibs/norm';
import { Migrator } from '@tundralibs/norm/migrations';
import { AppSchema } from '../models/mod.ts';

const MIGRATIONS = fileURLToPath(new URL('../migrations', import.meta.url));

export type DatabaseOptions = NormConfig['database'];

/** A database that is gone when its core closes, for tests. */
export const MEMORY_DB: DatabaseOptions = {
  dialect: 'sqlite',
  path: ':memory:',
};

/** The database, not connected yet, and its migrations. */
export function database(options: DatabaseOptions) {
  // SQLite keeps its file in a directory of this name.
  const norm = new Norm({ name: 'app', database: options });
  const db = norm.use(AppSchema);
  return { norm, db, migrator: new Migrator(db, { dir: MIGRATIONS }) };
}

export type Database = ReturnType<typeof database>['db'];
`;

const SNAPSHOT =
  `/** Write the next migration, when \`core/models/\` changed since the last. */
import { database, MEMORY_DB } from '../services/db.ts';

const { path, written } = await database(MEMORY_DB).migrator.snapshot();
console.log(written ? \`wrote \${path}\` : 'the models did not change');
`;

const MIGRATE =
  `/** Apply the new migrations, with the drops an app refuses when it boots. */
import { bootCore } from '../services/boot.ts';

await (await bootCore({ allowDrop: true })).close();
`;

const normFiles = (): Record<string, string> => ({
  'configs/Norm.yaml': NORM_YAML,
  'core/norm.design.json': json(DESIGN),
  'core/models/Items.ts': MODEL_ITEMS,
  'core/models/mod.ts': MODEL_BARREL,
  'core/migrations/0001.json': json(MIGRATION),
  'core/services/db.ts': DB,
  'core/cli/snapshot.ts': SNAPSHOT,
  'core/cli/migrate.ts': MIGRATE,
});

// ── core/ ───────────────────────────────────────────────────────────────

const CONFIG_SCHEMA = `import { Guardian } from '@tundralibs/guardian';

/** What \`configs/Core.yaml\` holds, checked at boot. */
export const CoreConfigSchema = Guardian.object({
  appName: Guardian.string(),
});

export type CoreConfig = {
  readonly appName: string;
};
`;

const AMBIENT = `import { ambient } from '@tundralibs/ambient';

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
`;

const APP_ERROR = `import { ModuleError } from '@tundralibs/modulator';

const CODES = {
  NOT_FOUND: '\${resource} not found',
  FORBIDDEN: 'Missing permission: \${permission}',
  CONFLICT: '\${resource} already exists',
  VALIDATION: '\${reason}',
} as const;

/** The one error class of the modules, mapped once by each kind of app. */
export class AppError extends ModuleError<keyof typeof CODES> {
  protected static override readonly _codes = CODES;
}
`;

const tokens = (norm: boolean): string =>
  `import { label } from '@tundralibs/doctor';
import type { CoreConfig } from '../config/schema.ts';
${norm ? "import type { Database } from './db.ts';\n" : ''}
export const CoreConfigToken = label<CoreConfig>('CoreConfig');
${norm ? "export const DbToken = label<Database>('Db');\n" : ''}`;

const boot = (norm: boolean): string =>
  `import { fileURLToPath } from 'node:url';
import { ambient } from '@tundralibs/ambient';
import { Doctor, type Label } from '@tundralibs/doctor';
import { ModuleManager } from '@tundralibs/modulator';
import { loadConfig } from '@tundralibs/utils';
import { type CoreConfig, CoreConfigSchema } from '../config/schema.ts';
import { SYSTEM_CALLER } from '../context/ambient.ts';
import { type AppModules, MODULES } from '../modules/mod.ts';
${
    norm
      ? `import { database, type DatabaseOptions } from './db.ts';
import { CoreConfigToken, DbToken } from './tokens.ts';`
      : `import { CoreConfigToken } from './tokens.ts';`
  }

const CONFIG_DIR = fileURLToPath(new URL('../../configs', import.meta.url));

/** What a caller, such as a test, gives in place of a file in \`configs/\`. */
export interface CoreOptions {
  readonly config?: Record<string, unknown>;${
    norm
      ? `
  readonly database?: DatabaseOptions;
  /** Let a migration drop a table or a column that may hold data. */
  readonly allowDrop?: boolean;`
      : ''
  }
}

export interface CoreRuntime {
  readonly config: CoreConfig;
  readonly modules: AppModules;
  close(): Promise<void>;
}

function stock<T>(token: Label<T>, value: T): void {
  Doctor.revoke(token); // an earlier core in this process may hold it
  Doctor.stock(token, value);
}

/** Read and check the config, stock what modules inject, and build them. */
export async function bootCore(
  options: CoreOptions = {},
): Promise<CoreRuntime> {
  const files = await loadConfig({
    path: CONFIG_DIR,
    env: true,
    placeholders: 'error',
  });
  const config = CoreConfigSchema.parse(
    options.config ?? files.get('core'),
  ) as CoreConfig;
${
    norm
      ? `  const { norm, db, migrator } = database(
    options.database ?? files.get('norm.NORM_DB'),
  );
  await norm.connect();
  const [next] = await migrator.plan();
  await migrator.apply({
    // A new database has nothing to lose.
    allowDrop: options.allowDrop ?? next?.version === 1,
  });
`
      : ''
  }
  stock(CoreConfigToken, config);
${
    norm
      ? '  stock(DbToken, db);\n'
      : ''
  }  const modules = ModuleManager.from(MODULES);
  modules.wrapHearers((run) => ambient.run({ caller: SYSTEM_CALLER }, run));
  // Built now, while the items stocked above are this core's own.
  for (const { module } of MODULES) modules.getModule(module);

  return {
    config,
    modules,
    async close() {
      await modules.idle(5_000);${
    norm ? '\n      await norm.disconnect();' : ''
  }
    },
  };
}
`;

const productModule = (norm: boolean): string =>
  `import { inject } from '@tundralibs/doctor';
import { BaseModule } from '@tundralibs/modulator';
import { type Caller, currentCaller } from '../context/ambient.ts';
import { AppError } from '../errors/AppError.ts';
import { CoreConfigToken${
    norm ? ', DbToken' : ''
  } } from '../services/tokens.ts';

/** The base class of every module here. */
export abstract class ProductModule<
  E extends object = Record<never, never>,
> extends BaseModule<E> {
  protected readonly _config = inject(CoreConfigToken);${
    norm ? '\n  protected readonly _db = inject(DbToken);' : ''
  }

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
`;

const items = (norm: boolean): string =>
  `import { AppError } from '../errors/AppError.ts';
import { ProductModule } from './ProductModule.ts';

export type Item = {
  readonly id: string;
  readonly title: string;
};

${
    norm
      ? "const PROJECT = { '@id': true, '@title': true } as const;\n\n"
      : ''
  }` +
  `export class Items extends ProductModule<{ created: Item }> {
  public static readonly module = 'app:Items';
  public static readonly events = {
    created: 'Emitted after a new item is created',
  } as const;

${
    norm
      ? `  /** The first 100 items, oldest first. */
  public async list(): Promise<Item[]> {
    const { data } = await this._db.repo('Items').find(undefined, {
      project: PROJECT,
      orderBy: { '@createdAt': 'ASC' },
      limit: 100,
    });
    return data;
  }

  public async get(id: string): Promise<Item> {
    const { data } = await this._db.repo('Items').findOne({ '@id': id }, {
      project: PROJECT,
    });
    if (data === null) {
      throw new AppError('NOT_FOUND', { module: this.name, resource: id });
    }
    return data;
  }

  public async create(title: string): Promise<Item> {
    const { data } = await this._db.repo('Items').insert({ title });
    const item: Item = { id: data[0]!.id, title };
    await this._emit('created', item);
    return item;
  }`
      : `  private readonly __items = new Map<string, Item>();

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
  }`
  }
}
`;

const MODULES = `import type { ModuleManager } from '@tundralibs/modulator';
import { Items } from './Items.ts';

export const MODULES = [Items] as const;

export type AppModules = ModuleManager<(typeof MODULES)[number]>;
`;

/** What a generated test boots with, and the import that needs. */
const testDb = (norm: boolean, services: string) => ({
  options: norm ? '{ database: MEMORY_DB }' : '',
  import: norm ? `import { MEMORY_DB } from '${services}/db.ts';\n` : '',
});

const itemsTest = (norm: boolean): string => {
  const db = testDb(norm, '../services');
  return `import assert from 'node:assert/strict';
import { describe, it } from '@tundralibs/compat/test';
import { runWithCaller, SYSTEM_CALLER } from '../context/ambient.ts';
import { bootCore } from '../services/boot.ts';
${db.import}
describe('Items module', () => {
  it('creates an item, emits app:Items:created and reads it back', async () => {
    const core = await bootCore(${db.options});
    try {
      const heard: string[] = [];
      core.modules.on('app:Items:created', ({ data }) => {
        heard.push(data.title);
      });
      const items = core.modules.getModule('app:Items');
      const { id } = await runWithCaller(
        SYSTEM_CALLER,
        () => items.create('First item'),
      );
      assert.deepEqual(heard, ['First item']);
      assert.equal((await items.get(id)).title, 'First item');
    } finally {
      await core.close();
    }
  });
});
`;
};

const SEED =
  `import { runWithCaller, SYSTEM_CALLER } from '../context/ambient.ts';
import { bootCore } from '../services/boot.ts';

/** Call a module without any app. */
const core = await bootCore();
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
`;

// ── apps/ ───────────────────────────────────────────────────────────────

/** `apps/_shared/`, which every rapid app uses. */
export const SHARED_FILES: Readonly<Record<string, string>> = {
  'apps/_shared/errorMap.ts': `import { RapidError } from '@tundralibs/rapid';
import { AppError } from '../../core/errors/AppError.ts';

/** Turn the codes of \`AppError\` into rapid's, for every rapid app. */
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
  'apps/_shared/createApp.ts': `import { fileURLToPath } from 'node:url';
import { Application } from '@tundralibs/rapid';
import {
  bootCore,
  type CoreOptions,
  type CoreRuntime,
} from '../../core/services/boot.ts';
import { seedAmbient } from './ambient.ts';
import { mapAppError } from './errorMap.ts';

/**
 * A rapid app over a core of its own, which it closes when it stops.
 * \`configs\` is the app's directory with \`Application.yaml\`.
 */
export async function createRapidApp(
  configs: URL,
  options?: CoreOptions,
): Promise<{ readonly app: Application; readonly core: CoreRuntime }> {
  const app = await Application.initialize(fileURLToPath(configs));
  const core = await bootCore(options);

  app.use(seedAmbient);
  app.mapError(mapAppError);
  app.onStop(() => core.close());

  return { app, core };
}
`,
};

const applicationYaml = (app: App): string =>
  `name: '${app.name}'
shutdownSignals: [SIGTERM, SIGINT] # finish what is running, then close the core
server:
  port: ${app.port}
  hostname: \${APP_HOST:-localhost} # the Docker image sets 0.0.0.0
${app.kind === 'ui' ? 'ui:\n  prefer: html\n' : ''}`;

const START = `if (import.meta.main) {
  const { app } = await buildApp();
  await app.start();
  console.log(\`[{{name}}] listening on \${app.address}\`);
}
`;

const workerFiles = ({ name }: App): Record<string, string> => ({
  [`apps/${name}/main.ts`]:
    `import { onSignal } from '@tundralibs/compat/runtime';
import { Cronus } from '@tundralibs/cronus';
import { runWithCaller, SYSTEM_CALLER } from '../../core/context/ambient.ts';
import { bootCore, type CoreRuntime } from '../../core/services/boot.ts';

/** The jobs of this worker, not started yet. */
export function buildJobs(core: CoreRuntime): Cronus {
  const cron = new Cronus();
  cron.on('error', (_run, job, _at, _ms, error) => {
    console.error(\`[${name}] \${job} failed:\`, error);
  });
  cron.add(
    'heartbeat',
    '*/5 * * * *',
    () =>
      runWithCaller(SYSTEM_CALLER, async () => {
        const items = await core.modules.getModule('app:Items').list();
        console.log(\`[${name}] items count: \${items.length}\`);
      }),
  );
  return cron;
}

if (import.meta.main) {
  const core = await bootCore();
  const cron = buildJobs(core);
  const shutdown = async () => {
    cron.stop();
    await core.close();
  };
  onSignal('SIGINT', () => void shutdown());
  onSignal('SIGTERM', () => void shutdown());
  cron.start();
  console.log('[${name}] worker started');
}
`,
});

const uiFiles = (app: App): Record<string, string> => ({
  [`apps/${app.name}/configs/Application.yaml`]: applicationYaml(app),
  [`apps/${app.name}/main.ts`]:
    `import { html, template } from '@tundralibs/rapid/ui';
import type { CoreOptions } from '../../core/services/boot.ts';
import { createRapidApp } from '../_shared/createApp.ts';

const ItemsPage = template<readonly { id: string; title: string }[]>(
  (items) =>
    html\`
      <main>
        <h1>${toPascal(app.name)}</h1>
        <ul>
          \${items.map((item) => html\`<li>\${item.title}</li>\`)}
        </ul>
      </main>
    \`,
  'ItemsPage',
);

export async function buildApp(options?: CoreOptions) {
  const { app, core } = await createRapidApp(
    new URL('./configs', import.meta.url),
    options,
  );

  app.get(
    '/',
    { template: { render: ItemsPage } },
    async () => ({
      content: await core.modules.getModule('app:Items').list(),
    }),
  );

  return { app, core };
}

${START.replace('{{name}}', app.name)}`,
});

const API_ROUTES = `import { Guardian } from '@tundralibs/guardian';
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
`;

const apiFiles = (app: App, norm: boolean): Record<string, string> => {
  const db = testDb(norm, '../../core/services');
  return {
    [`apps/${app.name}/configs/Application.yaml`]: applicationYaml(app),
    [`apps/${app.name}/routes/items.ts`]: API_ROUTES,
    [`apps/${app.name}/main.ts`]:
      `import type { CoreOptions } from '../../core/services/boot.ts';
import { createRapidApp } from '../_shared/createApp.ts';
import { itemRoutes } from './routes/items.ts';

export async function buildApp(options?: CoreOptions) {
  const { app, core } = await createRapidApp(
    new URL('./configs', import.meta.url),
    options,
  );
  itemRoutes(app, core.modules);
  return { app, core };
}

${START.replace('{{name}}', app.name)}`,
    [`apps/${app.name}/main.test.ts`]: `import assert from 'node:assert/strict';
import { client, describe, it } from '@tundralibs/rapid/testing';
${db.import}import { buildApp } from './main.ts';

describe('${app.name} routes', () => {
  it('creates an item, lists it and answers 404 for another', async () => {
    const { app } = await buildApp(${db.options});
    try {
      const api = client(app);
      const created = await api.post<{ id: string }>('/items', {
        body: { title: 'Hello modulator' },
      });
      assert.equal(created.status, 201);

      const listed = await api.get('/items');
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body, [
        { id: created.body.id, title: 'Hello modulator' },
      ]);

      assert.equal((await api.get('/items/none')).status, 404);
    } finally {
      await app.stop(); // closes the core too
    }
  });
});
`,
  };
};

/** The files of one app; `norm` when the core has a database. */
export function appFiles(app: App, norm: boolean): Record<string, string> {
  if (app.kind === 'worker') return workerFiles(app);
  return app.kind === 'ui' ? uiFiles(app) : apiFiles(app, norm);
}

// ── Docker ──────────────────────────────────────────────────────────────

/**
 * The base image of each runtime. It starts as root and runs `FILE` as its
 * user `tundra`, so the packages are installed as that user.
 */
const DOCKER: Readonly<
  Record<
    DockerRuntime,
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

/** The entry of `app` in `docker-compose.yml`. */
export function composeService(app: App, norm: boolean): string {
  return [
    `  ${app.name}:`,
    '    build:',
    '      args:',
    `        APP: ${app.name}`,
    '      context: .',
    ...(app.port === undefined
      ? []
      : ['    ports:', `      - '${app.port}:${app.port}'`]),
    ...(norm ? ['    volumes:', '      - data:/app/data'] : []),
    '    restart: unless-stopped',
    '',
  ].join('\n');
}

/** Deno fetches SQLite's library on first use, which may have no network. */
const SQLITE_LIBRARY = `RUN deno eval 'await import("$sqlite_deno")'\n`;

function dockerFiles(
  { apps, norm, runtime }: ScaffoldOptions,
): Record<string, string> {
  const { image, copy, install, env } = DOCKER[runtime];
  const own = '--chown=tundra:tundra';
  return {
    Dockerfile: `# One image per app: docker build --build-arg APP=<name> .
FROM ${image}
RUN chown tundra:tundra /app
USER tundra
COPY ${own} ${copy} ./
RUN ${install}
COPY ${own} . .
${norm ? 'RUN mkdir -p data\n' : ''}ARG APP
${
      runtime === 'deno'
        ? 'RUN deno cache apps/${APP}/main.ts\n' +
          (norm ? SQLITE_LIBRARY : '')
        : ''
    }# The image starts as root, and runs FILE as tundra.
USER root
ENV ${env}FILE=apps/\${APP}/main.ts APP_HOST=0.0.0.0
`,
    '.dockerignore': `.git
**/.env
**/node_modules
**/*.log
data
`,
    // `add` appends to the services, so they come last.
    'docker-compose.yml': (norm ? 'volumes:\n  data:\n\n' : '') +
      (apps.length === 0
        ? 'services: {}\n'
        : `services:\n${apps.map((a) => composeService(a, norm)).join('\n')}`),
  };
}

// ── the workspace ───────────────────────────────────────────────────────

/** Every file of a new workspace, the AI guide aside. */
export function scaffoldWorkspace(
  options: ScaffoldOptions,
): Record<string, string> {
  const { name, norm, docker, apps, versions } = options;
  const entries = manifestEntries(apps, versions);
  const dbTasks = (cli: string, run: string): Record<string, string> =>
    norm
      ? {
        'db:design': `${cli} design core/norm.design.json`,
        'db:generate':
          `${cli} generate core/norm.design.json --out core/models`,
        'db:snapshot': `${run} core/cli/snapshot.ts`,
        'db:migrate': `${run} core/cli/migrate.ts`,
      }
      : {};

  return {
    'deno.json': json({
      // The global cache: package.json is for Bun and Node.
      nodeModulesDir: 'none',
      tasks: {
        test: 'deno test -A',
        check: 'deno check .',
        ...dbTasks(NORM_CLI.deno, 'deno run -A'),
        ...entries.tasks,
      },
      imports: {
        ...entries.imports,
        // norm looks up its sqlite binding by this name.
        ...(norm ? { $sqlite_deno: 'jsr:@db/sqlite@^0.13.0' } : {}),
      },
      // Reformatting a generated model counts as editing it.
      fmt: { singleQuote: true, exclude: ['core/models/', '*.agent.md'] },
    }),
    'package.json': json({
      name,
      private: true,
      type: 'module',
      // For `import.meta.main`, which the apps start under.
      engines: { node: '^22.18.0 || >=24.2.0' },
      scripts: {
        test: `${NODE} --test "**/*.test.ts"`,
        ...dbTasks(NORM_CLI.node, NODE),
        ...entries.scripts,
      },
      dependencies: { ...entries.dependencies, tsx: '^4' },
    }),
    // npm and Bun look for @jsr packages here.
    '.npmrc': '@jsr:registry=https://npm.jsr.io\n',
    '.gitignore': `node_modules/
data/
.env
*.log
migrator.lock
`,
    'configs/Core.yaml': `appName: '${name}'\n`,
    'core/config/schema.ts': CONFIG_SCHEMA,
    'core/context/ambient.ts': AMBIENT,
    'core/errors/AppError.ts': APP_ERROR,
    'core/services/tokens.ts': tokens(norm),
    'core/services/boot.ts': boot(norm),
    'core/modules/ProductModule.ts': productModule(norm),
    'core/modules/Items.ts': items(norm),
    'core/modules/mod.ts': MODULES,
    'core/modules/Items.test.ts': itemsTest(norm),
    'core/cli/seed.ts': SEED,
    ...(norm ? normFiles() : {}),
    ...(apps.some(({ kind }) => APP_PACKAGE[kind] === 'rapid')
      ? SHARED_FILES
      : {}),
    ...Object.assign({}, ...apps.map((app) => appFiles(app, norm))),
    ...(docker ? dockerFiles(options) : {}),
  };
}
