/**
 * @fileoverview The CLI — the modules generator (static-parse), the init
 * scaffold, and health end-to-end. upgrade's network bump isn't exercised
 * here (its regex is covered indirectly).
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { isDeno } from '@tundralibs/compat/runtime';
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
import * as decoratorsBarrel from '../decorators/mod.ts';
import * as endpointsBarrel from '../endpoints/mod.ts';
import { RAPID_ERROR_CODES } from '../errors/mod.ts';
import * as middlewaresBarrel from '../middlewares/mod.ts';
import {
  exportedClasses,
  generateBarrel,
  modulesCommand,
} from './commands/modules.ts';
import { healthCommand } from './commands/health.ts';
import { initCommand } from './commands/init.ts';
import { accessCommand, formatAccessReport } from './commands/access.ts';
import { sdkCommand } from './commands/sdk.ts';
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
      { kind: 'JOB', action: 'nightly', access: 'system' },
    ]);
    asserts.assertStringIncludes(text, 'HTTP    GET /open  public');
    asserts.assertStringIncludes(text, 'HTTP    GET /read  Posts:READ');
    asserts.assertStringIncludes(text, 'JOB     nightly    system');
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

describe('rapid.cli modules generator', () => {
  it('exportedClasses picks concrete classes and skips abstract bases', () => {
    const src = [
      'export abstract class Base extends RapidModule {}',
      'export class Users extends Base {}',
      'class Hidden {}',
      'export class Posts extends Base {}',
    ].join('\n');
    asserts.assertEquals(exportedClasses(src), ['Users', 'Posts']);
  });

  it('generateBarrel emits sorted re-exports, skipping the base, tests and mod.ts', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-cli-' });
    try {
      await writeTextFile(
        `${dir}/AppModule.ts`,
        'export abstract class AppModule {}',
      );
      await writeTextFile(`${dir}/Posts.ts`, 'export class Posts {}');
      await writeTextFile(`${dir}/Users.ts`, 'export class Users {}');
      await writeTextFile(`${dir}/Users.test.ts`, 'export class Nope {}');
      const barrel = await generateBarrel(dir);
      asserts.assertEquals(
        barrel.slice(barrel.indexOf('// rapid:start')),
        [
          '// rapid:start',
          `export { Posts } from './Posts.ts';`,
          `export { Users } from './Users.ts';`,
          '// rapid:end',
          '',
        ].join('\n'),
      );
      // write, then --check is clean; mutate → --check fails
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 0);
      asserts.assertEquals(
        await modulesCommand(dir, { check: true }, quiet),
        0,
      );
      await writeTextFile(`${dir}/New.ts`, 'export class New {}');
      asserts.assertEquals(
        await modulesCommand(dir, { check: true }, quiet),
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
      { name: 'demo', module: true, norm: true },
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
        'modules/Greeter.ts',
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
    asserts.assertStringIncludes(full['main.ts']!, 'app.modules');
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
      { name: 'bare', module: false, norm: false },
      '1.0.0',
    );
    asserts.assert('deno.json' in minimal);
    asserts.assert('package.json' in minimal, 'package.json is always written');
    asserts.assert(!('modules/Greeter.ts' in minimal));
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
        { name: 'cfgapp', module: false, norm: false },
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
        jobs: app.option('jobs') as Record<string, unknown>,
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

  it('scaffold() always emits AGENTS.md + rapid.agent.md/rapid-pact.agent.md + two pointers, module/ui/norm-aware', () => {
    const f = scaffold(
      { name: 'aiapp', module: true, norm: true, ui: true },
      '1.0.0',
      { norm: null, utils: null },
    );
    for (
      const p of [
        'AGENTS.md',
        'CLAUDE.md',
        '.github/copilot-instructions.md',
        'rapid.agent.md',
        'rapid-modules.agent.md',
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
        'rapid-modules.agent.md',
        'rapid-ui.agent.md',
        'norm.agent.md',
      ]
    ) {
      asserts.assertStringIncludes(f['CLAUDE.md']!, `\n@${g}\n`);
    }
    // Agents that only read AGENTS.md get the never-hand-roll checklist.
    asserts.assertStringIncludes(agents, 'never hand-roll');
    asserts.assertStringIncludes(agents, '# aiapp');
    asserts.assertStringIncludes(agents, '## Modules');
    asserts.assertStringIncludes(agents, 'modules/Greeter.ts');
    // AGENTS.md points at every applicable guide instead of embedding them.
    asserts.assertStringIncludes(agents, '[rapid.agent.md](./rapid.agent.md)');
    asserts.assertStringIncludes(
      agents,
      '[rapid-modules.agent.md](./rapid-modules.agent.md)',
    );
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

    // No --ui / no --norm → no matching guide file, link or import. The
    // decorators guide is unconditional: `app.module(new X())` uses it
    // without the module system.
    const plain = scaffold({ name: 'p', module: false, norm: false }, '1.0.0');
    asserts.assert(!plain['AGENTS.md']!.includes('## Modules'));
    asserts.assert('rapid-modules.agent.md' in plain);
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
      { name: 'o', module: false, norm: false },
      null,
    )['rapid.agent.md']!;
    asserts.assertStringIncludes(
      offline,
      'https://jsr.io/@tundralibs/rapid/README.md',
    );
    asserts.assertStringIncludes(offline, 'node_modules/@tundralibs/rapid/');
  });

  it('rapid.agent.md + rapid-modules/-ui/-pact.agent.md drift guard: the guides name every public surface the package exports', async () => {
    const f = scaffold(
      { name: 'guide', module: true, norm: false, ui: true },
      '9.9.9',
    );
    const combined = [
      'rapid.agent.md',
      'rapid-modules.agent.md',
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
      // every decorator and binder
      ...missing('decorator/binder', functions(decoratorsBarrel)),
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
        'jobs.enabled',
        'uploads',
        'logger.access',
        'tracer',
        'ui:',
      ]),
      ...missing('CLI command', [
        'init [name]',
        'upgrade',
        'modules [dir]',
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
        module: true,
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
        'modules/Home.ts',
        'modules/Home.views.ts',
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
    // The barrel exports both modules.
    asserts.assertStringIncludes(f['modules/mod.ts']!, 'export { Home }');
    // The home module is a templated page route.
    asserts.assertStringIncludes(f['modules/Home.ts']!, "prefer: 'html'");
  });

  it('scaffold() --ui without modules swaps the JSON sample for a templated page', () => {
    const f = scaffold(
      { name: 'shop', module: false, norm: false, ui: true },
      '1.0.0',
    );
    asserts.assertStringIncludes(f['main.ts']!, 'template: { render: HomePage');
    asserts.assertEquals('modules/Home.ts' in f, false);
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
        { _: ['sample'], module: true, norm: false, yes: true },
        base,
        pinned,
        quiet,
      );
      asserts.assertEquals(code, 0);
      asserts.assert(await pathExists(`${base}/sample/main.ts`));
      asserts.assert(await pathExists(`${base}/sample/modules/Greeter.ts`));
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

  it('returns 1 when the app is unreachable (fetch throws)', async () => {
    // Nothing listens on port 1 — the fetch rejects, hitting the catch.
    asserts.assertEquals(
      await healthCommand('http://127.0.0.1:1', { path: '/health' }, quiet),
      1,
    );
  });
});

describe('rapid.cli init scaffold — installable and type-correct', () => {
  const base = (over: Partial<Parameters<typeof scaffold>[0]>) =>
    scaffold(
      { name: 'demo', module: true, norm: true, ...over },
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
    const f = scaffold({ name: 'demo', module: false, norm: false }, null);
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
      'a generated --module --norm project passes `deno check` and `deno lint` against the workspace',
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
        const files = base({});
        for (const [path, body] of Object.entries(files)) {
          const slash = path.lastIndexOf('/');
          if (slash > 0) {
            await makeDir(`${dir}/${path.slice(0, slash)}`, {
              recursive: true,
            });
          }
          await writeTextFile(`${dir}/${path}`, body);
        }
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
        const check = await run('check', 'main.ts', 'db.ts');
        asserts.assertEquals(check.code, 0, check.text);
        const lint = await run('lint', 'main.ts', 'db.ts', 'modules', 'models');
        asserts.assertEquals(lint.code, 0, lint.text);
      } finally {
        await removeDir(dir, { recursive: true });
      }
    },
  });

  it({
    name:
      'a generated project works with `rapid access` and `rapid sdk` as scaffolded, and importing its main.ts starts no server',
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
          { name: 'entry', module: false, norm: false },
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

  it('initCommand rejects a name that would corrupt the generated YAML/JSON/TS', async () => {
    const tmp = await makeTempDir({ prefix: 'rapid-init-name-' });
    try {
      for (const name of ["it's", 'a"b', 'x: y', '-lead', 'sp ace']) {
        const code = await initCommand(
          { _: [name], module: false, norm: false, yes: true },
          tmp,
          undefined,
          quiet,
        );
        asserts.assertEquals(code, 1, name);
        asserts.assertEquals(await pathExists(`${tmp}/${name}`), false, name);
      }
      const ok = await initCommand(
        { _: ['my-app.v2'], module: false, norm: false, yes: true },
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

describe('rapid.cli modules generator — duplicate class names', () => {
  it('two files exporting one class name fail loudly, naming both, instead of emitting a barrel that cannot compile', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-barrel-dup-' });
    try {
      await writeTextFile(`${dir}/A.ts`, 'export class Users {}\n');
      await writeTextFile(`${dir}/B.ts`, 'export class Users {}\n');
      await asserts.assertRejects(
        () => generateBarrel(dir),
        Error,
        "'Users' is exported by both A.ts and B.ts",
      );
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 1);
      asserts.assertEquals(await pathExists(`${dir}/mod.ts`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli modules generator — overwrite guard', () => {
  it('refuses to overwrite a mod.ts without markers unless --force; a marked one is regenerated freely', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-barrel-guard-' });
    try {
      await writeTextFile(`${dir}/A.ts`, 'export class Users {}\n');
      const handWritten = 'export const notABarrel = 1;\n';
      await writeTextFile(`${dir}/mod.ts`, handWritten);
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 1);
      asserts.assertEquals(await readTextFile(`${dir}/mod.ts`), handWritten);
      asserts.assertEquals(
        await modulesCommand(dir, { force: true }, quiet),
        0,
      );
      const generated = await readTextFile(`${dir}/mod.ts`);
      asserts.assertStringIncludes(
        generated,
        "export { Users } from './A.ts';",
      );
      await writeTextFile(`${dir}/B.ts`, 'export class Orders {}\n');
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 0); // marked → no --force needed
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/mod.ts`),
        "export { Orders } from './B.ts';",
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });
});

describe('rapid.cli modules generator — rapid:start / rapid:end markers', () => {
  it('rewrites only the marked region: lines outside survive and --check ignores them', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-barrel-markers-' });
    try {
      await writeTextFile(`${dir}/A.ts`, 'export class Users {}\n');
      const above = "// mine\nexport { helper } from './lib/helper.ts';\n";
      const below = "export type { Shape } from './types.ts';\n";
      await writeTextFile(
        `${dir}/mod.ts`,
        `${above}// rapid:start\nexport { Gone } from './Gone.ts';\n// rapid:end\n${below}`,
      );
      asserts.assertEquals(
        await modulesCommand(dir, { check: true }, quiet),
        1, // the region still names Gone
      );
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 0);
      asserts.assertEquals(
        await readTextFile(`${dir}/mod.ts`),
        `${above}// rapid:start\nexport { Users } from './A.ts';\n// rapid:end\n${below}`,
      );
      // A hand edit outside the markers is not staleness.
      await writeTextFile(
        `${dir}/mod.ts`,
        `// rapid:start\nexport { Users } from './A.ts';\n// rapid:end\nexport const extra = 1;\n`,
      );
      asserts.assertEquals(
        await modulesCommand(dir, { check: true }, quiet),
        0,
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('replaces a pre-marker generated barrel once, listing each line it drops', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-barrel-legacy-' });
    try {
      await writeTextFile(`${dir}/A.ts`, 'export class Users {}\n');
      await writeTextFile(
        `${dir}/mod.ts`,
        '// Generated by `rapid modules` — do not edit by hand.\n' +
          "export { Users } from './A.ts';\n" +
          "export { helper } from './lib/helper.ts';\n",
      );
      asserts.assertEquals(
        await modulesCommand(dir, { check: true }, quiet),
        1, // no markers yet → stale
      );
      const logged: string[] = [];
      asserts.assertEquals(
        await modulesCommand(dir, {}, (line) => logged.push(line)),
        0,
      );
      const warning = logged.find((line) => line.startsWith('⚠')) ?? '';
      asserts.assertStringIncludes(warning, 'dropped 1 line(s)');
      asserts.assertStringIncludes(
        warning,
        "export { helper } from './lib/helper.ts';",
      );
      asserts.assertEquals(warning.includes('./A.ts'), false); // regenerated, not dropped
      asserts.assertEquals(
        await readTextFile(`${dir}/mod.ts`),
        await generateBarrel(dir),
      );
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('refuses unpaired markers instead of guessing where the region ends', async () => {
    const dir = await makeTempDir({ prefix: 'rapid-barrel-unpaired-' });
    try {
      await writeTextFile(`${dir}/A.ts`, 'export class Users {}\n');
      const unpaired = '// rapid:start\nexport const mine = 1;\n';
      await writeTextFile(`${dir}/mod.ts`, unpaired);
      asserts.assertEquals(await modulesCommand(dir, {}, quiet), 1);
      asserts.assertEquals(await readTextFile(`${dir}/mod.ts`), unpaired);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  for (const ui of [false, true]) {
    it(`a freshly scaffolded modules barrel is already up to date (ui: ${ui})`, async () => {
      const dir = await makeTempDir({ prefix: 'rapid-barrel-scaffold-' });
      try {
        const files = scaffold(
          { name: 'demo', module: true, norm: false, ui },
          '1.2.3',
        );
        for (const [rel, content] of Object.entries(files)) {
          if (/^modules\/[^/]+\.ts$/.test(rel)) {
            await writeTextFile(
              `${dir}/${rel.slice('modules/'.length)}`,
              content,
            );
          }
        }
        asserts.assertEquals(
          await modulesCommand(dir, { check: true }, quiet),
          0,
        );
      } finally {
        await removeDir(dir, { recursive: true });
      }
    });
  }
});
