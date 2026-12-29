/**
 * @fileoverview The CLI — `sdk`, `access` and `routes` over an entry module, the init
 * scaffold, and health end-to-end. upgrade's network bump isn't exercised
 * here (its regex is covered indirectly).
 * @module
 */
import * as asserts from '@std/asserts';
import { type ChildProcess, spawn } from 'node:child_process';
import { symlink } from 'node:fs/promises';
import process from 'node:process';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, it } from '@tundralibs/compat/test';
import { isBun, isDeno } from '@tundralibs/compat/runtime';
import {
  makeDir,
  makeTempDir,
  pathExists,
  readDir,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { Application } from '../Application.ts';
import * as bindersBarrel from '../binders/mod.ts';
import * as endpointsBarrel from '../endpoints/mod.ts';
import { RAPID_ERROR_CODES } from '../errors/mod.ts';
import * as middlewaresBarrel from '../middlewares/mod.ts';
import { healthCommand } from './commands/health.ts';
import { initCommand } from './commands/init.ts';
import { accessCommand, formatAccessReport } from './commands/access.ts';
import { routesCommand } from './commands/routes.ts';
import { sdkCommand } from './commands/sdk.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { run as cli } from './mod.ts';

/**
 * A stubbed version lookup: the real one fetches jsr.io on every
 * successful init, which made the suite non-hermetic and cost seconds of
 * network per lane for no assertion.
 */
const pinned = (): Promise<string | null> => Promise.resolve('0.0.0');
import { MIDDLEWARE_CATALOG, PACKAGE_DOCS, scaffold } from './templates.ts';

// Success lines go nowhere: repeated console.log output between file
// writes in one process corrupts Node 22's node:test reporter channel
// ('Unable to deserialize cloned data'), failing an unrelated file.
const quiet = (): void => {};

/**
 * `rapid <tokens>` through the CLI's own parser, with jsr.io stubbed and the
 * console captured.
 */
async function rapid(
  ...tokens: string[]
): Promise<{ code: number; out: string; err: string }> {
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  const fetching = globalThis.fetch;
  console.log = (line: unknown) => void out.push(String(line));
  console.error = (line: unknown) => void err.push(String(line));
  globalThis.fetch = () => Promise.resolve(Response.json({ latest: '0.0.0' }));
  try {
    let running: Promise<number>;
    if (isDeno) {
      const real = Object.getOwnPropertyDescriptor(g.Deno, 'args')!;
      Object.defineProperty(g.Deno, 'args', {
        value: tokens,
        configurable: true,
      });
      running = cli();
      Object.defineProperty(g.Deno, 'args', real);
    } else {
      const real = g.process.argv;
      g.process.argv = ['node', 'rapid', ...tokens];
      running = cli();
      g.process.argv = real;
    }
    const code = await running;
    return { code, out: out.join('\n'), err: err.join('\n') };
  } finally {
    console.log = log;
    console.error = error;
    globalThis.fetch = fetching;
  }
}

describe('rapid.cli switches', () => {
  it('a switch does not take the token after it as its value', async () => {
    // `--with` without `--ui` ends the run before anything is written.
    const run = await rapid(
      'init',
      '--norm',
      'shop@x',
      '--yes',
      '--with',
      'pico',
    );
    asserts.assertStringIncludes(run.err, "invalid project name 'shop@x'");
  });

  it('--fail-on-undeclared=true fails the audit and =false does not', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-switch-' });
    const entry = `${dir}/entry.mts`;
    const application = new URL('../Application.ts', import.meta.url).href;
    await writeTextFile(
      entry,
      [
        `import { Application } from '${application}';`,
        `export const app = await Application.initialize({ name: 'cli-switch', logger: { handlers: [] } });`,
        `app.get('/open', () => ({ content: 'o' }));`,
      ].join('\n'),
    );
    try {
      asserts.assertEquals(
        (await rapid('access', '--fail-on-undeclared=true', entry)).code,
        1,
      );
      asserts.assertEquals(
        (await rapid('access', entry, '--fail-on-undeclared=false')).code,
        0,
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli sdk', () => {
  it("writes the client for the entry module's app, and exits 1 when the entry cannot be loaded", async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-sdk-' });
    const entry = `${dir}/entry.mts`;
    const application = new URL('../Application.ts', import.meta.url).href;
    await writeTextFile(
      entry,
      [
        `import { Application } from '${application}';`,
        `export const app = await Application.initialize({ name: 'cli-sdk', logger: { handlers: [] } });`,
        `app.get('/orders/:id:', () => ({ content: {} }));`,
      ].join('\n'),
    );
    try {
      const lines: string[] = [];
      asserts.assertEquals(
        await sdkCommand(
          entry,
          { out: `${dir}/sdk`, name: 'Shop' },
          (line) => void lines.push(line),
        ),
        0,
      );
      asserts.assertStringIncludes(lines.join('\n'), '1 methods written');
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/sdk/Shop.ts`),
        'public async getOrdersId(id: string): Promise<unknown>',
      );
      for (const file of ['mod.ts', 'errors.ts', 'schemas.ts']) {
        asserts.assert(await pathExists(`${dir}/sdk/${file}`), file);
      }
      asserts.assertEquals(await sdkCommand(`${dir}/missing.ts`, {}, quiet), 1);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('reads the servers the entry gave openapi(), reports one it leaves out, and --strict-servers reaches the generator', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-sdk-servers-' });
    const application = new URL('../Application.ts', import.meta.url).href;
    const endpoints = new URL('../endpoints/mod.ts', import.meta.url).href;
    const entry = async (name: string, servers: string): Promise<string> => {
      const file = `${dir}/${name}.mts`;
      await writeTextFile(
        file,
        [
          `import { Application } from '${application}';`,
          `import { openapi } from '${endpoints}';`,
          `export const app = await Application.initialize({ name: '${name}', logger: { handlers: [] } });`,
          `app.get('/openapi.json', openapi({ servers: ${servers} }));`,
        ].join('\n'),
      );
      return file;
    };
    try {
      const lines: string[] = [];
      asserts.assertEquals(
        await sdkCommand(
          await entry(
            'listed',
            `[{ url: 'http://shop.test' }, { url: '/api' }]`,
          ),
          { out: `${dir}/sdk`, name: 'Shop', strictServers: true },
          (line) => void lines.push(line),
        ),
        0,
      );
      const client = await readTextFile(`${dir}/sdk/Shop.ts`);
      asserts.assertStringIncludes(client, "'http://shop.test',");
      asserts.assertStringIncludes(client, 'RESTlerConfigError');
      asserts.assertStringIncludes(
        lines.join('\n'),
        '- server "/api" is not an absolute http(s) URL',
      );

      // The flag as the CLI parses it: with no server to be strict about
      // the command fails, and without the flag the same entry succeeds.
      const bare = await entry('bare', '[]');
      const out = `${dir}/bare`;
      asserts.assertEquals(
        await cli({ _: ['sdk', bare], out, 'strict-servers': true }),
        1,
      );
      asserts.assertEquals(await sdkCommand(bare, { out }, quiet), 0);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli access audit', () => {
  it('formatAccessReport prints one line per action, `public` for an undeclared one, and the totals', () => {
    const text = formatAccessReport([
      { kind: 'HTTP', action: 'GET /open' },
      { kind: 'HTTP', action: 'GET /read', access: 'Posts:READ' },
      { kind: 'SOCKET', action: 'chat', access: 'system' },
    ]);
    asserts.assertStringIncludes(text, 'HTTP    GET /open  public');
    asserts.assertStringIncludes(text, 'HTTP    GET /read  Posts:READ');
    asserts.assertStringIncludes(text, 'SOCKET  chat       system');
    asserts.assertStringIncludes(
      text,
      '3 actions: 1 public (no access declared), 2 declared',
    );
  });

  it("loads the entry module's app, prints its report, and --fail-on-undeclared exits 1 on a public action", async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-access-' });
    const entry = `${dir}/entry.mts`; // .mts: ESM under tsx too (top-level await)
    const application = new URL('../Application.ts', import.meta.url).href;
    await writeTextFile(
      entry,
      [
        `import { Application } from '${application}';`,
        `export const app = await Application.initialize({ name: 'cli-access', logger: { handlers: [] } });`,
        `app.get('/open', () => ({ content: 'o' }));`,
        `app.get('/guarded', { access: 'Posts:READ' }, () => ({ content: 'g' }));`,
      ].join('\n'),
    );
    try {
      const lines: string[] = [];
      const log = (line: string) => void lines.push(line);
      asserts.assertEquals(await accessCommand(entry, {}, log), 0);
      asserts.assertStringIncludes(
        lines.join('\n'),
        'GET /guarded  Posts:READ',
      );
      asserts.assertStringIncludes(lines.join('\n'), 'GET /open     public');
      asserts.assertEquals(
        await accessCommand(entry, { failOnUndeclared: true }, quiet),
        1,
      );
      const json: string[] = [];
      await accessCommand(entry, { json: true }, (l) => void json.push(l));
      asserts.assertEquals(
        (JSON.parse(json[0]!) as { action: string }[]).map((r) => r.action)
          .sort(),
        ['GET /guarded', 'GET /open'],
      );
      asserts.assertEquals(
        await accessCommand(`${dir}/missing.ts`, {}, quiet),
        1,
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli routes', () => {
  it('lists each route with its version, surface and access', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-routes-' });
    const at = (path: string) => new URL(path, import.meta.url).href;
    const entry = `${dir}/entry.mts`;
    await writeTextFile(
      entry,
      [
        `import { Application } from '${at('../Application.ts')}';`,
        `export const app = await Application.initialize({ name: 'cli-routes', server: { api: { prefix: '/api' } }, logger: { handlers: [] } });`,
        `app.get('/plain', () => ({ content: '' }));`,
        `app.get('/page', { uiOnly: true, access: 'Posts:READ' }, () => ({ content: '' }));`,
        `app.group('/stock', { version: 'v2', apiOnly: true }).post(['/', '/:id:'], () => ({ content: '' }));`,
      ].join('\n'),
    );
    try {
      const lines: string[] = [];
      asserts.assertEquals(
        await routesCommand(entry, {}, (line) => void lines.push(line)),
        0,
      );
      asserts.assertEquals(lines.join('\n').split('\n'), [
        'VERB  PATH         VERSION  SURFACE  ACCESS',
        'GET   /plain       -        both     public',
        'GET   /page        -        ui       Posts:READ',
        'POST  /stock       v2       api      public',
        'POST  /stock/:id:  v2       api      public',
      ]);
      const json: string[] = [];
      await routesCommand(entry, { json: true }, (l) => void json.push(l));
      asserts.assertEquals(JSON.parse(json[0]!)[1], {
        verb: 'GET',
        path: '/page',
        surface: 'ui',
        access: 'Posts:READ',
      });
      asserts.assertEquals(await cli({ _: ['routes'] }), 1);
      asserts.assertEquals(
        await routesCommand(`${dir}/missing.ts`, {}, quiet),
        1,
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli init scaffold', () => {
  it('scaffold() always emits both manifests, and --norm adds Norm.yaml/db.ts + declares deps in both', () => {
    const full = scaffold(
      { name: 'demo', norm: true },
      '1.2.3',
      { norm: '2.0.0', utils: '3.0.0' },
    );
    for (
      const f of [
        'main.ts',
        'configs/Application.yaml',
        'configs/Norm.yaml',
        'deno.json',
        'package.json',
        'models/mod.ts',
        'db.ts',
      ]
    ) {
      asserts.assert(f in full, `missing ${f}`);
    }
    asserts.assertStringIncludes(
      full['package.json']!,
      'tundralibs__rapid@^1.2.3',
    );
    // deno.json: norm + utils + the sqlite import-map entry the Deno
    // backend needs to resolve `$sqlite_deno` — all pinned to the
    // resolved versions, not a made-up floor.
    asserts.assertStringIncludes(
      full['deno.json']!,
      '"@tundralibs/norm": "jsr:@tundralibs/norm@^2.0.0"',
    );
    asserts.assertStringIncludes(
      full['deno.json']!,
      '"@tundralibs/utils": "jsr:@tundralibs/utils@^3.0.0"',
    );
    asserts.assertStringIncludes(
      full['deno.json']!,
      '"$sqlite_deno": "jsr:@db/sqlite@^0.13.0"',
    );
    asserts.assertStringIncludes(
      full['deno.json']!,
      'deno check main.ts db.ts',
    );
    // package.json: same two deps, npm-shaped specifiers.
    asserts.assertStringIncludes(
      full['package.json']!,
      '"@tundralibs/norm": "npm:@jsr/tundralibs__norm@^2.0.0"',
    );
    asserts.assertStringIncludes(
      full['package.json']!,
      '"@tundralibs/utils": "npm:@jsr/tundralibs__utils@^3.0.0"',
    );
    // Norm.yaml/db.ts are dialect-agnostic — never mention a specific dialect.
    asserts.assertStringIncludes(full['configs/Norm.yaml']!, 'dialect: sqlite');
    asserts.assertStringIncludes(full['db.ts']!, "config.get('norm.NORM_DB')");
    asserts.assert(!full['db.ts']!.includes('postgres'));

    const minimal = scaffold(
      { name: 'bare', norm: false },
      '1.0.0',
    );
    asserts.assert('deno.json' in minimal);
    asserts.assert('package.json' in minimal, 'package.json is always written');
    asserts.assert(!('configs/Norm.yaml' in minimal));
    asserts.assert(!('db.ts' in minimal));
    asserts.assertStringIncludes(minimal['deno.json']!, 'deno check main.ts');
    asserts.assertStringIncludes(
      minimal['deno.json']!,
      '@tundralibs/rapid@^1.0.0',
    );
    asserts.assertStringIncludes(minimal['main.ts']!, "app.get('/'");
    // Every scaffold gets the fmt config that keeps a fresh project's own
    // `deno fmt --check` clean out of the box.
    asserts.assertStringIncludes(minimal['deno.json']!, '"singleQuote": true');
  });

  it('the scaffolded Application.yaml BOOTS an app and documents every option rapid defaults', async () => {
    const base = await makeTempDir({ prefix: 'rapid-yaml-' });
    try {
      const yaml = scaffold(
        { name: 'cfgapp', norm: false },
        '1.0.0',
      )['configs/Application.yaml']!;
      await makeDir(`${base}/configs`, { recursive: true });
      await writeTextFile(`${base}/configs/Application.yaml`, yaml);
      // 1. It boots: every active key is accepted and validated.
      const app = await Application.initialize({
        path: `${base}/configs`,
        env: false,
      });
      asserts.assertEquals(app.option('name'), 'cfgapp');
      asserts.assertEquals(app.option('server')!.port, 3000);
      asserts.assertEquals(app.mode, 'DEVELOPMENT');

      // 2. Drift guard: the template must document every option rapid
      // DEFAULTS. A new defaulted option fails here until the template
      // (cli/templates.ts APPLICATION_YAML) is updated — by design.
      const active = new Set<string>();
      const stack: string[] = [];
      for (const line of yaml.split('\n')) {
        const m = /^( *)([A-Za-z_]\w*):/.exec(line); // skips comments / blanks
        if (m === null) continue;
        const depth = m[1]!.length / 2;
        stack.length = depth;
        stack[depth] = m[2]!;
        active.add(stack.slice(0, depth + 1).join('.'));
      }
      const server = app.option('server')!;
      const groups: Record<string, Record<string, unknown>> = {
        server: server as Record<string, unknown>,
        'server.paging': server.paging as Record<string, unknown>,
        'server.query': server.query as Record<string, unknown>,
        'server.versioning': server.versioning as Record<string, unknown>,
        uploads: app.option('uploads') as Record<string, unknown>,
        headers: app.option('headers') as Record<string, unknown>,
        'logger.access': {
          enabled: true,
          skip: [],
          client: false,
        } as Record<string, unknown>,
      };
      // Documented as a COMMENTED example on purpose (its default is a temp dir).
      const commentedByDesign = new Set(['uploads.path']);
      for (const [group, obj] of Object.entries(groups)) {
        for (const [key, value] of Object.entries(obj)) {
          const path = `${group}.${key}`;
          if (commentedByDesign.has(path)) continue;
          if (
            value !== null && typeof value === 'object' && !Array.isArray(value)
          ) {
            continue; // sub-groups are checked under their own entry above
          }
          asserts.assert(
            active.has(path),
            `Application.yaml template is missing \`${path}\` (rapid defaults it) — update APPLICATION_YAML in cli/templates.ts`,
          );
        }
      }
      for (const top of ['mode', 'stateMode', 'shutdownTimeout', 'logger']) {
        asserts.assert(
          active.has(top),
          `template missing top-level \`${top}\``,
        );
      }
    } finally {
      await removeDir(base, { recursive: true });
    }
  });

  it('scaffold() always emits AGENTS.md + rapid.agent.md/rapid-pact.agent.md + two pointers, ui/norm-aware', () => {
    const f = scaffold(
      { name: 'aiapp', norm: true, ui: true },
      '1.0.0',
      { norm: null, utils: null },
    );
    for (
      const p of [
        'AGENTS.md',
        'CLAUDE.md',
        '.github/copilot-instructions.md',
        'rapid.agent.md',
        'rapid-ui.agent.md',
        'rapid-pact.agent.md',
        'norm.agent.md',
      ]
    ) {
      asserts.assert(p in f, `missing ${p}`);
    }
    const agents = f['AGENTS.md']!;
    const guide = f['rapid.agent.md']!;
    // Single source per concern: the pointers name the .agent.md files and
    // carry no duplicated guidance themselves.
    asserts.assertStringIncludes(f['CLAUDE.md']!, 'AGENTS.md');
    asserts.assertStringIncludes(
      f['.github/copilot-instructions.md']!,
      '/AGENTS.md',
    );
    // Claude Code loads AGENTS.md AND every guide through import lines — it
    // does not follow the markdown links AGENTS.md carries.
    for (
      const g of [
        'AGENTS.md',
        'rapid.agent.md',
        'rapid-pact.agent.md',
        'rapid-ui.agent.md',
        'norm.agent.md',
      ]
    ) {
      asserts.assertStringIncludes(f['CLAUDE.md']!, `\n@${g}\n`);
    }
    // Agents that only read AGENTS.md get the never-hand-roll checklist.
    asserts.assertStringIncludes(agents, 'never hand-roll');
    asserts.assertStringIncludes(agents, '# aiapp');
    // AGENTS.md points at every applicable guide instead of embedding them.
    asserts.assertStringIncludes(agents, '[rapid.agent.md](./rapid.agent.md)');
    asserts.assertStringIncludes(
      agents,
      '[rapid-ui.agent.md](./rapid-ui.agent.md)',
    );
    asserts.assertStringIncludes(
      agents,
      '[rapid-pact.agent.md](./rapid-pact.agent.md)',
    );
    asserts.assertStringIncludes(agents, '[norm.agent.md](./norm.agent.md)');
    asserts.assert(
      !agents.includes('## Database (norm)'),
      'norm reference content lives in norm.agent.md, not AGENTS.md',
    );
    // --norm imports norm's OWN ai guide, not a shorter summary — same depth
    // (relations, transactions, scoping) a standalone norm project gets.
    const norm = f['norm.agent.md']!;
    asserts.assertStringIncludes(norm, 'db.scope(');
    asserts.assertStringIncludes(norm, 'db.transaction(');
    asserts.assertStringIncludes(norm, 'REGISTRY KEY');
    // No runtime prompt — AGENTS.md's Commands section shows all three ways to run.
    asserts.assertStringIncludes(agents, 'Deno:');
    asserts.assertStringIncludes(agents, 'Node:');
    asserts.assertStringIncludes(agents, 'Bun:');
    // And rapid's real API facts, not generic advice.
    asserts.assertStringIncludes(guide, '/users/:id:');
    asserts.assertStringIncludes(guide, 'Application.initialize');
    asserts.assertStringIncludes(guide, 'validated()');
    // Package lookup is NEED-first (the names aren't self-describing): a table
    // row maps the job to the full specifier, and each shape leads with the job.
    asserts.assertMatch(
      guide,
      /\| Validate input[^|]*\| `@tundralibs\/guardian`/,
    );
    asserts.assertMatch(guide, /\| Authentication[^|]*\| `@tundralibs\/pact`/);
    asserts.assertStringIncludes(
      guide,
      '**Validation — `@tundralibs/guardian`.**',
    );
    asserts.assert(
      !guide.includes('- **guardian** —'),
      'shapes must lead with the job, not the bare package name',
    );

    // No --ui / no --norm → no matching guide file, link or import.
    const plain = scaffold(
      { name: 'p', norm: false },
      '1.0.0',
    );
    asserts.assert(!('rapid-ui.agent.md' in plain));
    asserts.assert(!('norm.agent.md' in plain));
    asserts.assert(!plain['AGENTS.md']!.includes('norm.agent.md'));
    asserts.assert(!plain['CLAUDE.md']!.includes('@norm.agent.md'));
    asserts.assert(!plain['CLAUDE.md']!.includes('@rapid-ui.agent.md'));
    // rapid-pact.agent.md is unconditional — no flag gates the auth adapter.
    asserts.assert('rapid-pact.agent.md' in plain);
    // Doc links are pinned to the scaffolded version; offline (null) falls
    // back to the package page rather than inventing a version.
    asserts.assertStringIncludes(
      plain['rapid.agent.md']!,
      'https://jsr.io/@tundralibs/rapid/1.0.0/docs/Rapid-Errors.md',
    );
    const offline = scaffold(
      { name: 'o', norm: false },
      null,
    )['rapid.agent.md']!;
    asserts.assertStringIncludes(
      offline,
      'https://jsr.io/@tundralibs/rapid/README.md',
    );
    asserts.assertStringIncludes(offline, 'node_modules/@tundralibs/rapid/');
  });

  it('rapid.agent.md + rapid-ui/-pact.agent.md drift guard: the guides name every public surface the package exports', async () => {
    const f = scaffold(
      { name: 'guide', norm: false, ui: true },
      '9.9.9',
    );
    const combined = [
      'rapid.agent.md',
      'rapid-ui.agent.md',
      'rapid-pact.agent.md',
    ].map((k) => f[k]!).join('\n');
    const missing = (what: string, names: readonly string[]) =>
      names.filter((n) => !combined.includes(n)).map((n) => `${what}: ${n}`);
    const functions = (barrel: Record<string, unknown>) =>
      Object.keys(barrel).filter((k) => typeof barrel[k] === 'function');
    const pkg = new URL('../', import.meta.url).pathname;
    const manifest = JSON.parse(await readTextFile(`${pkg}deno.json`)) as {
      exports: Record<string, string>;
    };
    const docs: string[] = [];
    for await (const entry of readDir(`${pkg}docs`)) {
      if (entry.name.endsWith('.md')) docs.push(`docs/${entry.name}`);
    }
    const catalogText = MIDDLEWARE_CATALOG.map(([f]) => f).join(' ');
    const gaps = [
      // every subpath a consumer can import
      ...missing(
        'subpath',
        Object.keys(manifest.exports)
          .filter((k) => k !== '.')
          .map((k) => `@tundralibs/rapid/${k.slice(2)}`),
      ),
      // every middleware factory / helper the barrel exports, in the catalog
      ...functions(middlewaresBarrel)
        .filter((n) => !catalogText.includes(n))
        .map((n) => `middleware catalog: ${n}`),
      // every binder
      ...missing('binder', functions(bindersBarrel)),
      // every endpoint
      ...missing('endpoint', functions(endpointsBarrel).map((n) => `${n}(`)),
      // every error code (the table is generated from the registry)
      ...missing('error code', Object.keys(RAPID_ERROR_CODES)),
      // every doc shipped in the package, linked at the installed version
      ...missing(
        'doc',
        docs.map((f) => `https://jsr.io/@tundralibs/rapid/9.9.9/${f}`),
      ),
      ...docs.filter((f) => !PACKAGE_DOCS.some(([file]) => file === f))
        .map((f) => `PACKAGE_DOCS: ${f}`),
      // every config group the annotated YAML carries
      ...missing('config group', [
        'headers',
        'server.',
        'uploads',
        'logger.access',
        'tracer',
        'ui:',
      ]),
      ...missing('CLI command', [
        'init [name]',
        'upgrade',
        'routes <entry.ts>',
        'access <entry.ts>',
        'health [url]',
      ]),
    ];
    asserts.assertEquals(
      gaps,
      [],
      'update RAPID_AGENT_MD/RAPID_*_AGENT_MD / MIDDLEWARE_CATALOG / PACKAGE_DOCS in cli/templates.ts',
    );
  });

  it('scaffold() --ui emits the three-tier views, static+ui config, and a templated home', () => {
    const f = scaffold(
      {
        name: 'shop',
        norm: false,
        ui: true,
        vendorCss: 'pico.min.css',
      },
      '1.0.0',
    );
    // The three tiers + components + starter css.
    for (
      const file of [
        'views/core.ts',
        'views/layout.ts',
        'views/components.ts',
        'views/mod.ts',
        'public/site.css',
      ]
    ) {
      asserts.assert(file in f, `missing ${file}`);
    }
    // Config: static under server (config-dir-relative root, fingerprint)
    // and the ui data half at top level.
    const yaml = f['configs/Application.yaml']!;
    asserts.assertStringIncludes(yaml, 'static:');
    asserts.assertStringIncludes(yaml, 'root: ../public');
    asserts.assertStringIncludes(yaml, 'fingerprint: true');
    asserts.assertStringIncludes(yaml, '\nui:\n');
    asserts.assertStringIncludes(yaml, 'prefer: html');
    // main.ts wires the CODE half at initialize.
    asserts.assertStringIncludes(
      f['main.ts']!,
      'ui: { core: CoreShell, layout: PageShape }',
    );
    // The vendor stylesheet links BEFORE site.css, via view.asset.
    asserts.assertStringIncludes(
      f['views/core.ts']!,
      "view.asset('/public/vendor/pico.min.css')",
    );
    // The route's head and bodyEnd reach the document.
    asserts.assertStringIncludes(f['views/core.ts']!, '">${d.head}`,');
    asserts.assertStringIncludes(f['views/core.ts']!, 'bodyEnd: d.bodyEnd,');
    // The home page is a templated route.
    asserts.assertStringIncludes(f['main.ts']!, 'template: { render: HomePage');
  });

  it('scaffold() --ui swaps the JSON sample for a templated page', () => {
    const f = scaffold(
      { name: 'shop', norm: false, ui: true },
      '1.0.0',
    );
    asserts.assertStringIncludes(f['main.ts']!, 'template: { render: HomePage');
    // No vendor css requested -> no vendor link in the core.
    asserts.assertEquals(
      f['views/core.ts']!.includes('/public/vendor/'),
      false,
    );
  });

  it('initCommand writes the project tree under a base dir (no cwd juggling)', async () => {
    const base = await makeTempDir({ prefix: 'rapid-init-' });
    try {
      const code = await initCommand(
        { _: ['sample'], norm: false, yes: true },
        base,
        pinned,
        quiet,
      );
      asserts.assertEquals(code, 0);
      asserts.assert(await pathExists(`${base}/sample/main.ts`));
      asserts.assertStringIncludes(
        await readTextFile(`${base}/sample/configs/Application.yaml`),
        'name: sample',
      );
    } finally {
      await removeDir(base, { recursive: true });
    }
  });

  it('initCommand refuses to overwrite an existing project', async () => {
    const base = await makeTempDir({ prefix: 'rapid-init-dup-' });
    try {
      const args = { _: ['twice'], yes: true };
      asserts.assertEquals(await initCommand(args, base, pinned, quiet), 0);
      // Second run into the same base with the same name hits the guard.
      asserts.assertEquals(await initCommand(args, base, pinned, quiet), 1);
    } finally {
      await removeDir(base, { recursive: true });
    }
  });

  it('initCommand rejects a name with path separators (no escape write)', async () => {
    const base = await makeTempDir({ prefix: 'rapid-init-esc-' });
    try {
      asserts.assertEquals(
        await initCommand(
          { _: ['../escape'], yes: true },
          base,
          undefined,
          quiet,
        ),
        1,
      );
      // The guard fires before any write — base stays empty of the escape.
      asserts.assert(!(await pathExists(`${base}/../escape`)));
    } finally {
      await removeDir(base, { recursive: true });
    }
  });

  it('initCommand rejects an empty name (would write to the filesystem root)', async () => {
    const base = await makeTempDir({ prefix: 'rapid-init-empty-' });
    try {
      // A bare `""` positional skips the default and, unguarded, makes `root`
      // empty → writes at `/`. The guard must reject it.
      asserts.assertEquals(
        await initCommand({ _: [''], yes: true }, base, undefined, quiet),
        1,
      );
    } finally {
      await removeDir(base, { recursive: true });
    }
  });
});

describe('rapid.cli health', () => {
  it('reports 0 for a healthy app, 1 for a bad path', async () => {
    const app = await Application.initialize({
      name: 'cli-health',
      server: { port: 0, hostname: '127.0.0.1' },
      logger: { handlers: [] },
      uploads: { path: '/tmp/rapid-cli-health' },
    });
    app.get('/health', () => ({ content: 'ok' }));
    await app.start();
    try {
      const base = `http://127.0.0.1:${app.port}`;
      asserts.assertEquals(
        await healthCommand(base, { path: '/health' }, quiet),
        0,
      );
      asserts.assertEquals(
        await healthCommand(base, { path: '/nope' }, quiet),
        1,
      );
    } finally {
      await app.stop();
    }
  });

  it('keeps a path in the URL, and asks /healthz only when it has none', async () => {
    const asked: string[] = [];
    const fetching = globalThis.fetch;
    globalThis.fetch = (input) => {
      asked.push(String(input));
      return Promise.resolve(new Response('ok'));
    };
    try {
      await healthCommand('http://host/app/status', {}, quiet);
      await healthCommand('http://host', {}, quiet);
      await healthCommand('http://host/', {}, quiet);
      await healthCommand('http://host/app/status', { path: '/ready' }, quiet);
    } finally {
      globalThis.fetch = fetching;
    }
    asserts.assertEquals(asked, [
      'http://host/app/status',
      'http://host/healthz',
      'http://host/healthz',
      'http://host/ready',
    ]);
  });

  it('returns 1 when the app is unreachable (fetch throws)', async () => {
    // Nothing listens on port 1 — the fetch rejects, hitting the catch.
    asserts.assertEquals(
      await healthCommand('http://127.0.0.1:1', { path: '/health' }, quiet),
      1,
    );
  });
});

/** Every `init` flag alone, then all of them. */
const SCAFFOLD_VARIANTS = [
  { name: 'plain', norm: false },
  { name: 'withnorm', norm: true },
  { name: 'withui', norm: false, ui: true },
  { name: 'withpico', norm: false, ui: true, vendorCss: 'pico.min.css' },
  { name: 'withmod', norm: true, modulator: true, docker: true },
  {
    name: 'everything',
    norm: true,
    ui: true,
    vendorCss: 'pico.min.css',
    modulator: true,
    docker: true,
  },
];

/** Write a scaffold as `init` does, a stand-in for the download included. */
async function writeScaffold(
  dir: string,
  files: Record<string, string>,
  vendorCss?: string,
): Promise<void> {
  const all = vendorCss === undefined
    ? files
    : { ...files, [`public/vendor/${vendorCss}`]: 'a{color:red}' };
  for (const [path, body] of Object.entries(all)) {
    const slash = path.lastIndexOf('/');
    if (slash > 0) {
      await makeDir(`${dir}/${path.slice(0, slash)}`, { recursive: true });
    }
    await writeTextFile(`${dir}/${path}`, body);
  }
}

describe('rapid.cli init scaffold — installable and type-correct', () => {
  const base = (over: Partial<Parameters<typeof scaffold>[0]>) =>
    scaffold(
      { name: 'demo', norm: true, ...over },
      '1.2.3',
    );

  it('always writes an .npmrc pointing @jsr at npm.jsr.io — package.json needs it too now', () => {
    asserts.assertEquals(
      base({})['.npmrc'],
      '@jsr:registry=https://npm.jsr.io\n',
    );
  });

  it('deno.json keeps Deno out of node_modules and declares no package name', () => {
    const deno = JSON.parse(base({})['deno.json']!) as Record<string, unknown>;
    asserts.assertEquals(deno.nodeModulesDir, 'none');
    asserts.assert(!('name' in deno), 'a name without exports warns');
  });

  it('package.json asks for a Node with import.meta.main, which main.ts listens under', () => {
    asserts.assertStringIncludes(base({})['main.ts']!, 'import.meta.main');
    const pkg = JSON.parse(base({})['package.json']!) as Record<
      string,
      unknown
    >;
    asserts.assertEquals(pkg.engines, { node: '^22.18.0 || >=24.2.0' });
  });

  it('--norm declares @tundralibs/norm + @tundralibs/utils in BOTH manifests', () => {
    asserts.assertStringIncludes(
      base({})['deno.json']!,
      '"@tundralibs/norm": "jsr:@tundralibs/norm"',
    );
    asserts.assertStringIncludes(
      base({})['deno.json']!,
      '"@tundralibs/utils": "jsr:@tundralibs/utils"',
    );
    asserts.assertStringIncludes(
      base({})['package.json']!,
      '"@tundralibs/norm": "npm:@jsr/tundralibs__norm"',
    );
    asserts.assertStringIncludes(
      base({})['package.json']!,
      '"@tundralibs/utils": "npm:@jsr/tundralibs__utils"',
    );
    asserts.assert(!base({ norm: false })['deno.json']!.includes('norm'));
    asserts.assert(!base({ norm: false })['package.json']!.includes('norm'));
  });

  it('an unknown rapid version pins nothing (= latest) instead of a made-up floor', () => {
    const f = scaffold({ name: 'demo', norm: false }, null);
    asserts.assertStringIncludes(
      f['deno.json']!,
      '"@tundralibs/rapid": "jsr:@tundralibs/rapid"',
    );
    asserts.assertStringIncludes(
      base({})['deno.json']!,
      '"@tundralibs/rapid": "jsr:@tundralibs/rapid@^1.2.3"',
    );
  });

  it({
    name:
      'a generated --norm project, with and without --ui, passes `deno check` and `deno lint` against the workspace',
    bun: false,
    node: false,
    fn: async () => {
      // The scaffold's deno.json pins a registry version; the workspace
      // root config resolves the SAME specifiers to the local packages.
      const root = new URL('../../../', import.meta.url).pathname;
      // Created under the workspace root, not the OS temp dir: the TS 7
      // checker (Deno canary) does not resolve workspace members for files
      // outside the workspace, so `@tundralibs/rapid` went unresolved.
      const dir = await makeTempDir({
        dir: root,
        prefix: '.rapid-scaffold-check-',
      });
      try {
        const write = async (files: Record<string, string>) => {
          for (const [path, body] of Object.entries(files)) {
            const slash = path.lastIndexOf('/');
            if (slash > 0) {
              await makeDir(`${dir}/${path.slice(0, slash)}`, {
                recursive: true,
              });
            }
            await writeTextFile(`${dir}/${path}`, body);
          }
        };
        const run = async (...args: string[]) => {
          const out = await new Deno.Command(Deno.execPath(), {
            args: [...args, '--config', `${root}deno.json`],
            cwd: dir,
            stdout: 'piped',
            stderr: 'piped',
          }).output();
          return {
            code: out.code,
            text: new TextDecoder().decode(out.stderr) +
              new TextDecoder().decode(out.stdout),
          };
        };
        for (const ui of [false, true]) {
          await write(base({ ui }));
          const check = await run('check', 'main.ts', 'db.ts');
          asserts.assertEquals(check.code, 0, check.text);
          const lint = await run(
            'lint',
            'main.ts',
            'db.ts',
            'models',
          );
          asserts.assertEquals(lint.code, 0, lint.text);
        }
      } finally {
        await removeDir(dir, { recursive: true });
      }
    },
  });

  it({
    name:
      'a generated project works with `rapid access`, `rapid routes` and `rapid sdk` as scaffolded, and importing its main.ts starts no server',
    // The scaffold imports `@tundralibs/rapid`, which only Deno resolves
    // to the workspace package from a file's own location.
    bun: false,
    node: false,
    fn: async () => {
      const root = new URL('../../../', import.meta.url).pathname;
      const dir = await makeTempDir({
        dir: root,
        prefix: '.rapid-scaffold-entry-',
      });
      try {
        const files = scaffold(
          { name: 'entry', norm: false },
          '1.0.0',
        );
        for (const [path, body] of Object.entries(files)) {
          const slash = path.lastIndexOf('/');
          if (slash > 0) {
            await makeDir(`${dir}/${path.slice(0, slash)}`, {
              recursive: true,
            });
          }
          await writeTextFile(`${dir}/${path}`, body);
        }
        const lines: string[] = [];
        const log = (line: string) => void lines.push(line);
        asserts.assertEquals(await accessCommand(`${dir}/main.ts`, {}, log), 0);
        asserts.assertStringIncludes(lines.join('\n'), 'GET /healthz');
        lines.length = 0;
        asserts.assertEquals(await routesCommand(`${dir}/main.ts`, {}, log), 0);
        asserts.assertMatch(
          lines.join('\n'),
          /GET +\/healthz +both +public/,
        );
        asserts.assertEquals(
          await sdkCommand(`${dir}/main.ts`, { out: `${dir}/sdk` }, quiet),
          0,
        );
        asserts.assert(await pathExists(`${dir}/sdk/mod.ts`));
        const { app } = await import(`file://${dir}/main.ts`) as {
          app: Application;
        };
        asserts.assertEquals(app.running, false);
        await app.stop();
      } finally {
        await removeDir(dir, { recursive: true });
      }
    },
  });

  it({
    name: 'every generated variant has a test that `deno test` passes',
    // The scaffold imports `@tundralibs/rapid`, which only Deno resolves
    // to the workspace package from a file's own location.
    bun: false,
    node: false,
    fn: async () => {
      const root = new URL('../../../', import.meta.url).pathname;
      for (const answers of SCAFFOLD_VARIANTS) {
        const dir = await makeTempDir({
          dir: root,
          prefix: '.rapid-scaffold-test-',
        });
        try {
          await writeScaffold(
            dir,
            scaffold(answers, '1.0.0'),
            answers.vendorCss,
          );
          // Older Node skips `.ts` files unless the script names them.
          const manifest = JSON.parse(
            await readTextFile(`${dir}/package.json`),
          ) as { scripts: { test: string } };
          asserts.assertStringIncludes(manifest.scripts.test, '*.test.ts');
          const out = await new Deno.Command(Deno.execPath(), {
            args: ['test', '-A', '--config', `${root}deno.json`],
            cwd: dir,
            stdout: 'piped',
            stderr: 'piped',
          }).output();
          asserts.assertEquals(
            out.code,
            0,
            new TextDecoder().decode(out.stdout) +
              new TextDecoder().decode(out.stderr),
          );
        } finally {
          await removeDir(dir, { recursive: true });
        }
      }
    },
  });

  it({
    name: 'every generated variant passes `deno fmt --check` as written',
    bun: false,
    node: false,
    fn: async () => {
      for (const answers of SCAFFOLD_VARIANTS) {
        const dir = await makeTempDir({ prefix: 'rapid-scaffold-fmt-' });
        try {
          await writeScaffold(
            dir,
            scaffold(answers, '1.0.0'),
            answers.vendorCss,
          );
          const out = await new Deno.Command(Deno.execPath(), {
            args: ['fmt', '--check'],
            cwd: dir,
            stdout: 'piped',
            stderr: 'piped',
          }).output();
          asserts.assertEquals(
            out.code,
            0,
            `${answers.name}: ${new TextDecoder().decode(out.stderr)}`,
          );
        } finally {
          await removeDir(dir, { recursive: true });
        }
      }
    },
  });

  it('initCommand rejects a name that would corrupt the generated YAML/JSON/TS', async () => {
    const tmp = await makeTempDir({ prefix: 'rapid-init-name-' });
    try {
      for (const name of ["it's", 'a"b', 'x: y', '-lead', 'sp ace']) {
        const code = await initCommand(
          { _: [name], norm: false, yes: true },
          tmp,
          undefined,
          quiet,
        );
        asserts.assertEquals(code, 1, name);
        asserts.assertEquals(await pathExists(`${tmp}/${name}`), false, name);
      }
      const ok = await initCommand(
        { _: ['my-app.v2'], norm: false, yes: true },
        tmp,
        undefined,
        quiet,
      );
      asserts.assertEquals(ok, 0);
    } finally {
      await removeDir(tmp, { recursive: true });
    }
  });
});

describe('rapid.cli routes — through the dispatcher', () => {
  it('prints the table of the entry it is given and exits 0', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-routes-run-' });
    const entry = `${dir}/entry.mts`;
    const application = new URL('../Application.ts', import.meta.url).href;
    await writeTextFile(
      entry,
      [
        `import { Application } from '${application}';`,
        `export const app = await Application.initialize({ name: 'cli-routes-run', logger: { handlers: [] } });`,
        `app.get('/open', () => ({ content: 'o' }));`,
      ].join('\n'),
    );
    try {
      asserts.assertEquals(await rapid('routes', entry), {
        code: 0,
        out: 'VERB  PATH   SURFACE  ACCESS\nGET   /open  both     public',
        err: '',
      });
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli routes — an entry that cannot be loaded', () => {
  it('prints why', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-routes-bad-' });
    const entry = `${dir}/entry.mts`;
    await writeTextFile(entry, 'export const other = 1;\n');
    const errors: string[] = [];
    const original = console.error;
    console.error = (line: string) => void errors.push(line);
    try {
      asserts.assertEquals(await routesCommand(entry, {}, quiet), 1);
    } finally {
      console.error = original;
      await removeDir(dir, { recursive: true });
    }
    asserts.assertEquals(errors.length, 1);
    asserts.assertStringIncludes(
      errors[0]!,
      `${entry} must export the Application`,
    );
  });
});

describe('rapid.cli upgrade', () => {
  it('refuses a folder that is not a rapid project and writes nothing', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-upgrade-none-' });
    await writeTextFile(`${dir}/deno.json`, '{ "imports": {} }\n');
    try {
      const run = await rapid('upgrade', '--dir', dir);
      asserts.assertEquals(run.code, 1);
      asserts.assertStringIncludes(run.err, 'not a rapid project');
      const names: string[] = [];
      for await (const entry of readDir(dir)) names.push(entry.name);
      asserts.assertEquals(names, ['deno.json']);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('never goes back to an older version', async () => {
    const base = await makeTempDir({ prefix: 'rapid-cli-upgrade-' });
    try {
      const newer = () => Promise.resolve('1.10.0');
      await initCommand({ _: ['shop'], yes: true }, base, newer, quiet);
      const path = `${base}/shop/deno.json`;
      const manifest = await readTextFile(path);
      const older = () => Promise.resolve('1.9.0');
      asserts.assertEquals(await upgradeCommand(`${base}/shop`, older), 0);
      asserts.assertEquals(await readTextFile(path), manifest);
    } finally {
      await removeDir(base, { recursive: true });
    }
  });

  it('writes the copilot pointer in a project that has no .github/', async () => {
    const base = await makeTempDir({ prefix: 'rapid-cli-upgrade-' });
    try {
      await initCommand(
        { _: ['shop'], yes: true },
        base,
        pinned,
        quiet,
      );
      await removeDir(`${base}/shop/.github`, { recursive: true });
      const run = await rapid('upgrade', '--dir', `${base}/shop`);
      asserts.assertEquals(run.code, 0);
      asserts.assert(
        await pathExists(`${base}/shop/.github/copilot-instructions.md`),
      );
    } finally {
      await removeDir(base, { recursive: true });
    }
  });
});

/** Run `fn` with `process.stdin` ending after `input`, prompts discarded. */
async function withStdin<T>(input: string[], fn: () => Promise<T>): Promise<T> {
  const real = ['stdin', 'stdout'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(process, name)!] as const
  );
  const fakes = {
    stdin: Readable.from(input),
    stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
  };
  for (const [name, value] of Object.entries(fakes)) {
    Object.defineProperty(process, name, { value, configurable: true });
  }
  try {
    return await fn();
  } finally {
    for (const [name, was] of real) Object.defineProperty(process, name, was);
  }
}

describe('rapid.cli help and missing answers', () => {
  it('every command answers --help and -h with its own usage and does nothing else', async () => {
    for (
      const command of [
        'upgrade',
        'routes',
        'access',
        'sdk',
        'health',
        'init',
      ]
    ) {
      for (const flag of ['--help', '-h']) {
        const run = await rapid(command, flag);
        asserts.assertEquals(run.code, 0, `${command} ${flag}`);
        asserts.assert(run.out.startsWith(`rapid ${command}`), run.out);
        asserts.assertEquals(run.err, '');
      }
    }
  });

  it('init --name takes a number, and refuses a --name with no value', async () => {
    // `--with` without `--ui` ends the run before anything is written.
    const numbered = await rapid(
      'init',
      '--name',
      '123',
      '--yes',
      '--with',
      'pico',
    );
    asserts.assertStringIncludes(numbered.err, '--with needs --ui');
    const bare = await rapid('init', '--name', '--yes', '--with', 'pico');
    asserts.assertStringIncludes(bare.err, "invalid project name ''");
  });

  it('init exits 1 and writes nothing when stdin closes before any of its answers', async () => {
    const tmp = await makeTempDir({ prefix: 'rapid-init-closed-' });
    try {
      // The name, four layers and the runtime.
      const answers = ['demo\n', 'y\n', 'n\n', 'y\n', 'y\n', 'bun\n'];
      const typed = (count: number) =>
        withStdin(
          answers.slice(0, count),
          () => initCommand({ _: [] }, tmp, pinned, quiet),
        );
      for (let count = 0; count < answers.length; count++) {
        asserts.assertEquals(await typed(count), 1, `${count} answers`);
        asserts.assertFalse(
          await pathExists(`${tmp}/demo`),
          `${count} answers`,
        );
      }
      asserts.assertEquals(await typed(answers.length), 0);
    } finally {
      await removeDir(tmp, { recursive: true });
    }
    const run = await withStdin([], () => rapid('init', 'demo'));
    asserts.assertEquals(run.code, 1);
    asserts.assertStringIncludes(run.err, 'stdin is closed');
  });

  it('init still reads an answer piped in before stdin closes', async () => {
    const run = await withStdin(['shop@x\n'], () => rapid('init'));
    asserts.assertStringIncludes(run.err, "invalid project name 'shop@x'");
  });

  it('init scaffolds what the typed answers chose, an empty line taking the default', async () => {
    const tmp = await makeTempDir({ prefix: 'rapid-init-typed-' });
    try {
      // Asked in this order: name, norm, ui, modulator, docker (+ runtime if docker).
      for (
        const { typed, norm, ui, modulator, docker } of [
          {
            typed: ['one\n', 'y\n', 'n\n', 'y\n', 'n\n'],
            norm: true,
            ui: false,
            modulator: true,
            docker: false,
          },
          {
            typed: ['two\n', '\n', 'y\n', '\n', 'y\n', 'bun\n'],
            norm: false,
            ui: true,
            modulator: false,
            docker: true,
          },
        ]
      ) {
        const code = await withStdin(
          typed,
          () => initCommand({ _: [] }, tmp, pinned, quiet),
        );
        asserts.assertEquals(code, 0);
        const root = `${tmp}/${typed[0]!.trim()}`;
        asserts.assertEquals(await pathExists(`${root}/db.ts`), norm);
        asserts.assertEquals(
          await pathExists(`${root}/norm.design.json`),
          norm,
        );
        asserts.assertEquals(await pathExists(`${root}/views/mod.ts`), ui);
        asserts.assertEquals(
          await pathExists(`${root}/modules/mod.ts`),
          modulator,
        );
        asserts.assertEquals(await pathExists(`${root}/Dockerfile`), docker);
      }
    } finally {
      await removeDir(tmp, { recursive: true });
    }
  });

  it('init refuses an unknown --runtime, and a --runtime without --docker', async () => {
    const tmp = await makeTempDir({ prefix: 'rapid-init-runtime-' });
    try {
      for (const docker of [true, false]) {
        const runtime = docker ? 'ruby' : 'bun';
        const args = { _: ['app'], yes: true, docker, runtime };
        asserts.assertEquals(await initCommand(args, tmp, pinned, quiet), 1);
      }
      asserts.assertFalse(await pathExists(`${tmp}/app`));
    } finally {
      await removeDir(tmp, { recursive: true });
    }
  });
});

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

/** How this runtime runs a file and a project's tests. */
const CONFIG = ['--config', `${REPO}deno.json`];
const RUN = isDeno ? ['run', '-A', ...CONFIG] : isBun ? ['run'] : [
  '--import',
  'tsx',
];
const TEST = isDeno
  ? ['test', '-A', ...CONFIG]
  : isBun
  ? ['test']
  : ['--import', 'tsx', '--test', '**/*.test.ts'];

/** Start this runtime in `cwd`, outside the test run it is started from. */
function start(
  cwd: string,
  args: string[],
  env = {},
): {
  child: ChildProcess;
  closed: Promise<number | null>;
  output: () => string;
} {
  const {
    NODE_TEST_CONTEXT: _context,
    NODE_V8_COVERAGE: _node,
    DENO_COVERAGE_DIR: _deno,
    ...inherited
  } = process.env;
  const child = spawn(process.execPath, args, {
    cwd,
    env: { ...inherited, NO_COLOR: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout!.on('data', (chunk) => output += chunk);
  child.stderr!.on('data', (chunk) => output += chunk);
  const closed = new Promise<number | null>((resolve) =>
    child.once('close', resolve)
  );
  return { child, closed, output: () => output };
}

/** Run a command to its end, which has to be a good one. */
async function succeeds(cwd: string, ...args: string[]): Promise<void> {
  const { closed, output } = start(cwd, args);
  asserts.assertEquals(await closed, 0, `${args.join(' ')}\n${output()}`);
}

/** Run `work` on a project that `init` wrote where `@tundralibs/*` resolves to the packages here. */
async function withProject(
  flags: object,
  work: (root: string) => Promise<void>,
): Promise<void> {
  // With a space: the project finds its configs/ from any folder.
  const dir = await makeTempDir({ dir: REPO, prefix: '.rapid scaffold run-' });
  try {
    // A plain install does not link the workspace's packages at the root.
    await makeDir(`${dir}/node_modules`);
    await symlink(`${REPO}packages`, `${dir}/node_modules/@tundralibs`);
    asserts.assertEquals(
      await initCommand(
        { _: ['shop'], yes: true, ...flags },
        dir,
        pinned,
        quiet,
      ),
      0,
    );
    await work(`${dir}/shop`);
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

/**
 * Start the project as the README says, on any free port, run `work`, then
 * send SIGTERM. The app has to end by itself with code 0.
 */
async function withServer(
  root: string,
  work: (url: string) => Promise<void>,
  host = 'localhost',
): Promise<void> {
  const yaml = `${root}/configs/Application.yaml`;
  await writeTextFile(
    yaml,
    (await readTextFile(yaml)).replace(/port: \d+/, 'port: 0'),
  );
  const { child, closed, output } = start(
    root,
    [...RUN, 'main.ts'],
    host === 'localhost' ? {} : { APP_HOST: host },
  );
  try {
    let running = true;
    closed.then(() => running = false);
    const port = () =>
      new RegExp(`listening on ${host}:(\\d+)\\D`).exec(output())?.[1];
    const deadline = Date.now() + 30_000;
    while (port() === undefined) {
      asserts.assert(running && Date.now() < deadline, output());
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await work(`http://localhost:${port()}`);
    child.kill('SIGTERM');
    asserts.assertEquals(await closed, 0, output());
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
}

describe('rapid.cli init scaffold — run as written', () => {
  for (
    const flags of [
      {},
      { modulator: true, docker: true },
      { norm: true, ui: true, modulator: true, docker: true },
    ]
  ) {
    const given = Object.keys(flags).map((flag) => ` --${flag}`).join('');
    it(`init${given}: passes its own tests and serves on its own port`, async () => {
      await withProject(flags, async (root) => {
        if (isDeno) await succeeds(root, 'check', ...CONFIG, '.');
        await succeeds(root, ...TEST);
        await withServer(root, async (url) => {
          const status = async (path: string) => {
            const res = await fetch(url + path);
            await res.body?.cancel();
            return res.status;
          };
          asserts.assertEquals(await status('/'), 200);
          asserts.assertEquals(await status('/healthz'), 200);
          if (!('modulator' in flags)) return;
          const created = await fetch(`${url}/items`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{"title":"a chair"}',
          });
          asserts.assertEquals(created.status, 201);
          const item = await created.json();
          asserts.assertEquals(item.title, 'a chair');
          const read = await fetch(`${url}/items/${item.id}`);
          asserts.assertEquals(await read.json(), item);
          // AppError NOT_FOUND, through app.mapError().
          asserts.assertEquals(await status('/items/none'), 404);
        }, 'docker' in flags ? '0.0.0.0' : undefined); // as the image starts it
      });
    });
  }

  it('--docker without the image listens on localhost, with --ui too', async () => {
    await withProject({ ui: true, docker: true }, async (root) => {
      await withServer(root, async (url) => {
        const res = await fetch(url);
        asserts.assertStringIncludes(await res.text(), 'shop');
      });
    });
  });

  it('--norm: `norm generate` accepts the design file, before and after an edit', async () => {
    await withProject({ norm: true }, async (root) => {
      const generate = async () => {
        // What db:generate runs, with the norm here in place of the published one.
        const { tasks } = JSON.parse(await readTextFile(`${root}/deno.json`));
        const args = tasks['db:generate'].split('/norm/cli ')[1].split(' ');
        await succeeds(
          root,
          ...RUN,
          `${REPO}packages/norm/cli/mod.ts`,
          ...args,
        );
        return {
          users: await readTextFile(`${root}/models/Users.ts`),
          barrel: await readTextFile(`${root}/models/mod.ts`),
        };
      };
      const written = {
        users: await readTextFile(`${root}/models/Users.ts`),
        barrel: await readTextFile(`${root}/models/mod.ts`),
      };
      asserts.assertEquals(await generate(), written);

      const path = `${root}/norm.design.json`;
      const design = JSON.parse(await readTextFile(path));
      design.entities[0].columns.push({ name: 'age', use: 'integer' });
      await writeTextFile(path, JSON.stringify(design));
      asserts.assertStringIncludes((await generate()).users, 'age: ');
    });
  });

  it('--docker: every copied file exists, and the image exposes the port of the config', async () => {
    for (const runtime of ['deno', 'bun', 'node'] as const) {
      const files = scaffold(
        { name: 'shop', norm: true, docker: true, runtime },
        '1.0.0',
      );
      const dockerfile = files['Dockerfile']!;
      const copied = [...dockerfile.matchAll(/^COPY (.+) \S+$/gm)]
        .flatMap(([, paths]) => paths!.split(' '))
        // A lock file is there after the first install.
        .filter((path) => !path.startsWith('--') && !path.endsWith('*'));
      asserts.assertEquals(copied.at(-1), '.');
      for (const path of copied.slice(0, -1)) {
        asserts.assert(path in files, path);
      }
      asserts.assertEquals(
        /^EXPOSE (\d+)$/m.exec(dockerfile)![1],
        /^ {2}port: (\d+)/m.exec(files['configs/Application.yaml']!)![1],
      );
      // What the image runs.
      asserts.assert(/\bFILE=(\S+)/.exec(dockerfile)![1]! in files);
      // The app listens on localhost unless this is set.
      asserts.assertStringIncludes(dockerfile, 'APP_HOST=0.0.0.0');
      // Deno would fetch SQLite's library when the container starts.
      asserts.assertEquals(
        dockerfile.includes('sqlite_deno'),
        runtime === 'deno',
      );
    }
  });
});
