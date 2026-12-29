/**
 * @fileoverview The CLI: what it refuses, and the workspaces it writes, which
 * are type-checked, started, called and tested on the runtime of this suite.
 * They are written inside the repository, where `@tundralibs/*` resolves to
 * the packages here.
 * @module
 */
import * as asserts from '@std/asserts';
import { type ChildProcess, spawn } from 'node:child_process';
import { symlink } from 'node:fs/promises';
import process from 'node:process';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import {
  makeDir,
  makeTempDir,
  pathExists,
  readDir,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { isBun, isDeno } from '@tundralibs/compat/runtime';
import { describe, it } from '@tundralibs/compat/test';
import { addCommand } from './commands/add.ts';
import { initCommand } from './commands/init.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { run } from './mod.ts';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const NORM_CLI = `${REPO}packages/norm/cli/mod.ts`;
const CONFIG = ['--config', `${REPO}deno.json`];

/** How this runtime runs a file and a project's tests. */
const RUN = isDeno ? ['run', '-A', ...CONFIG] : isBun ? ['run'] : [
  '--import',
  'tsx',
];
const TEST = isDeno
  ? ['test', '-A', ...CONFIG]
  : isBun
  ? ['test']
  : ['--import', 'tsx', '--test', '**/*.test.ts'];

const EVERYTHING = {
  norm: true,
  rapid: true,
  ui: true,
  worker: true,
  docker: true,
};

// jsr.io is never asked. A console.log between file writes breaks the test
// runner of Node 22, so the commands get a log that prints nothing.
const quiet = (): void => {};
const pinned = (): Promise<string | null> => Promise.resolve('1.0.0');
const init = (name: string, flags: object, base: string): Promise<number> =>
  initCommand({ _: [name], yes: true, ...flags }, base, pinned, quiet);
const add = (name: string, type: string, dir: string): Promise<number> =>
  addCommand({ _: [name], type, dir }, pinned, quiet);

async function withDir(
  work: (dir: string) => Promise<void>,
  dir?: string,
): Promise<void> {
  const temp = await makeTempDir({ dir, prefix: '.modulator-cli-' });
  try {
    await work(temp);
  } finally {
    await removeDir(temp, { recursive: true });
  }
}

/** Run `work` on a workspace that `init` wrote with `flags`. */
const withWorkspace = (
  flags: object,
  work: (root: string) => Promise<void>,
): Promise<void> =>
  withDir(async (dir) => {
    // A plain install does not link the workspace's packages at the root.
    await makeDir(`${dir}/node_modules`);
    await symlink(`${REPO}packages`, `${dir}/node_modules/@tundralibs`);
    asserts.assertEquals(await init('shop', flags, dir), 0);
    await work(`${dir}/shop`);
  }, REPO);

/** `run()` with the console captured. */
async function modulator(
  args: ParsedArgs,
): Promise<{ code: number; out: string; err: string }> {
  const { log, error } = console;
  const out: string[] = [];
  const err: string[] = [];
  console.log = (line: unknown) => void out.push(String(line));
  console.error = (line: unknown) => void err.push(String(line));
  try {
    return {
      code: await run(args),
      out: out.join('\n'),
      err: err.join('\n'),
    };
  } finally {
    console.log = log;
    console.error = error;
  }
}

type Started = { child: ChildProcess; output: () => string };

/** Start this runtime in `cwd`, outside the test run it is started from. */
function start(cwd: string, args: string[], env = {}): Started {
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
  return { child, output: () => output };
}

const exitCode = (child: ChildProcess): Promise<number | null> =>
  new Promise((resolve) => child.once('close', resolve));

/** Run a command to its end, which has to be a good one. */
async function succeeds(cwd: string, ...args: string[]): Promise<string> {
  const { child, output } = start(cwd, args);
  const code = await exitCode(child);
  asserts.assertEquals(code, 0, `${args.join(' ')}\n${output()}`);
  return output();
}

/**
 * Start an app on any free port, run `work` once it has printed `ready`, then
 * send SIGTERM. The app has to end by itself with code 0.
 */
async function withApp(
  root: string,
  app: string,
  ready: RegExp,
  work: (port: number) => Promise<void> = () => Promise.resolve(),
  env = {},
): Promise<void> {
  const config = `${root}/apps/${app}/configs/Application.yaml`;
  if (await pathExists(config)) {
    await writeTextFile(
      config,
      (await readTextFile(config)).replace(/port: \d+/, 'port: 0'),
    );
  }
  const { child, output } = start(root, [...RUN, `apps/${app}/main.ts`], env);
  const closed = exitCode(child);
  try {
    let running = true;
    closed.then(() => running = false);
    const deadline = Date.now() + 30_000;
    while (!ready.test(output())) {
      asserts.assert(running && Date.now() < deadline, `${app}: ${output()}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await work(Number(ready.exec(output())![1]));
    child.kill('SIGTERM');
    asserts.assertEquals(await closed, 0, `${app}: ${output()}`);
  } finally {
    child.kill('SIGKILL');
    await closed;
  }
}

const portOf = async (root: string, app: string): Promise<number> =>
  Number(
    /port: (\d+)/.exec(
      await readTextFile(`${root}/apps/${app}/configs/Application.yaml`),
    )![1],
  );

const LOCAL = /listening on \S*localhost:(\d+)\s/;
const WORKER = /worker started/;

/** Create an item through the API on `port`, and find it in the list. */
async function callApi(port: number): Promise<void> {
  const url = `http://localhost:${port}/items`;
  const created = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"title":"a chair"}',
  });
  asserts.assertEquals(created.status, 201);
  const { id } = await created.json();
  asserts.assertEquals(await (await fetch(url)).json(), [
    { id, title: 'a chair' },
  ]);
}

/**
 * Edit the columns of the design file, then run what `db:generate` runs, with
 * the norm here in place of the published one, and what `db:snapshot` runs.
 */
async function changeSchema(
  root: string,
  edit: (columns: object[]) => void,
): Promise<string> {
  const path = `${root}/core/norm.design.json`;
  const design = JSON.parse(await readTextFile(path));
  edit(design.entities[0].columns);
  await writeTextFile(path, JSON.stringify(design));
  const { tasks } = JSON.parse(await readTextFile(`${root}/deno.json`));
  const generate = tasks['db:generate'].split('/norm/cli ')[1].split(' ');
  await succeeds(root, ...RUN, NORM_CLI, ...generate);
  return await succeeds(root, ...RUN, 'core/cli/snapshot.ts');
}

const addDone = (columns: object[]): void => {
  columns.push({ name: 'done', use: 'boolean', nullable: true });
};

/** The gates a Deno user has: types, lint and format. */
async function checks(root: string): Promise<void> {
  if (!isDeno) return;
  await succeeds(root, 'check', ...CONFIG, '.');
  await succeeds(root, 'lint');
  await succeeds(root, 'fmt', '--check');
}

/** `process.stdin` replaced by one that gives `input` and then ends. */
async function withStdin<T>(
  input: string[],
  work: () => Promise<T>,
): Promise<T> {
  const fakes = {
    stdin: Readable.from(input),
    stdout: new Writable({ write: (_chunk, _encoding, done) => done() }),
  };
  const real = Object.keys(fakes).map((name) =>
    [name, Object.getOwnPropertyDescriptor(process, name)!] as const
  );
  for (const [name, value] of Object.entries(fakes)) {
    Object.defineProperty(process, name, { value, configurable: true });
  }
  try {
    return await work();
  } finally {
    for (const [name, was] of real) Object.defineProperty(process, name, was);
  }
}

describe('modulator.cli commands', () => {
  it('prints help and rejects an unknown command', async () => {
    const help = await modulator({ _: [], help: true });
    asserts.assertEquals(help.code, 0);
    asserts.assertStringIncludes(help.out, 'upgrade [--dir .]');
    const add = await modulator({ _: ['add'], help: true });
    asserts.assertEquals(add.code, 0);
    asserts.assert(add.out.startsWith('modulator add <app-name>'), add.out);
    const unknown = await modulator({ _: ['nope'] });
    asserts.assertEquals(unknown.code, 1);
    asserts.assertStringIncludes(unknown.err, "unknown command 'nope'");
  });

  it('init refuses a bad name, runtime or directory and writes nothing', async () => {
    await withDir(async (dir) => {
      for (
        const [name, flags] of [
          ['../bad', {}],
          ["it's", {}],
          ['app', { docker: true, runtime: 'ruby' }],
          ['app', { runtime: 'bun' }],
        ] as const
      ) {
        asserts.assertEquals(await init(name, flags, dir), 1, name);
      }
      for await (const entry of readDir(dir)) asserts.fail(entry.name);

      asserts.assertEquals(await init('app', {}, dir), 0);
      asserts.assertEquals(await init('app', {}, dir), 1);
    });
  });

  it('init exits 1 and writes nothing when stdin ends before any answer', async () => {
    await withDir(async (dir) => {
      // The name, five layers and the runtime.
      const answers = ['app\n', 'n\n', 'y\n', 'n\n', 'n\n', 'y\n', 'bun\n'];
      const typed = (count: number) =>
        withStdin(
          answers.slice(0, count),
          () => initCommand({ _: [] }, dir, pinned, quiet),
        );
      for (let count = 0; count < answers.length; count++) {
        asserts.assertEquals(await typed(count), 1, `${count} answers`);
        asserts.assertFalse(await pathExists(`${dir}/app`), `${count} answers`);
      }
      asserts.assertEquals(await typed(answers.length), 0);
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/app/Dockerfile`),
        'FROM tundrasoft/bun',
      );
      asserts.assertFalse(await pathExists(`${dir}/app/apps/web`));
    });
  });

  it('add refuses a bad name or type, a taken name and another directory', async () => {
    await withDir(async (dir) => {
      asserts.assertEquals(await add('admin', 'api', dir), 1);
      asserts.assertEquals(await init('shop', {}, dir), 0);
      const root = `${dir}/shop`;
      const manifest = await readTextFile(`${root}/deno.json`);
      asserts.assertEquals(await add('../admin', 'api', root), 1);
      asserts.assertEquals(await add('admin', 'cron', root), 1);
      asserts.assertEquals(await add('api', 'api', root), 1);
      asserts.assertEquals(
        await readTextFile(`${root}/deno.json`),
        manifest,
      );
    });
  });

  it('upgrade never goes back to an older version', async () => {
    await withDir(async (dir) => {
      asserts.assertEquals(await init('shop', {}, dir), 0);
      const manifest = await readTextFile(`${dir}/shop/deno.json`);
      const lines: string[] = [];
      const older = () => Promise.resolve('0.10.0');
      await upgradeCommand(`${dir}/shop`, older, (line) => lines.push(line));
      asserts.assertEquals(lines, ['✓ already up to date']);
      asserts.assertEquals(
        await readTextFile(`${dir}/shop/deno.json`),
        manifest,
      );
    });
  });

  it('upgrade raises the versions, refreshes the guide and keeps your notes', async () => {
    await withDir(async (dir) => {
      asserts.assertEquals(await upgradeCommand(dir, pinned, quiet), 1);
      asserts.assertEquals(await init('shop', {}, dir), 0);
      const root = `${dir}/shop`;
      const agents = await readTextFile(`${root}/AGENTS.md`);
      await writeTextFile(`${root}/AGENTS.md`, `# Our notes\n\n${agents}`);

      const lines: string[] = [];
      asserts.assertEquals(
        await upgradeCommand(
          root,
          (pkg) => Promise.resolve(pkg === 'modulator' ? '1.2.0' : '1.0.0'),
          (line) => lines.push(line),
        ),
        0,
      );
      asserts.assertStringIncludes(lines.join('\n'), 'modulator 1.0.0 → 1.2.0');
      asserts.assertStringIncludes(
        await readTextFile(`${root}/deno.json`),
        'jsr:@tundralibs/modulator@^1.2.0',
      );
      asserts.assertStringIncludes(
        await readTextFile(`${root}/package.json`),
        '@jsr/tundralibs__modulator@^1.2.0',
      );
      asserts.assertStringIncludes(
        await readTextFile(`${root}/modulator.agent.md`),
        'v1.2.0',
      );
      asserts.assertEquals(
        await readTextFile(`${root}/AGENTS.md`),
        `# Our notes\n\n${agents}`,
      );
    });
  });
});

describe('modulator.cli workspaces', () => {
  it('with an API alone: serves on its own port and passes its tests', async () => {
    await withWorkspace({}, async (root) => {
      await checks(root);
      await succeeds(root, ...TEST);
      await withApp(root, 'api', LOCAL, callApi);
    });
  });

  it('with everything: the apps run together over one database', async () => {
    await withWorkspace(EVERYTHING, async (root) => {
      await checks(root);
      await succeeds(root, ...TEST);
      asserts.assertFalse(await pathExists(`${root}/data`), 'a test wrote it');

      await withApp(root, 'api', LOCAL, async (api) => {
        await callApi(api);
        // As the Docker image starts it.
        await withApp(root, 'web', /0\.0\.0\.0:(\d+)\s/, async (web) => {
          const page = await fetch(`http://127.0.0.1:${web}/`);
          asserts.assertEquals(page.status, 200);
          asserts.assertStringIncludes(await page.text(), '<li>a chair</li>');
        }, { APP_HOST: '0.0.0.0' });
        await withApp(root, 'worker', WORKER);
      });
    });
  });

  it('with --norm: init wrote what norm writes, and a new column reaches the database', async () => {
    await withWorkspace({ norm: true, rapid: false }, async (root) => {
      const model = await readTextFile(`${root}/core/models/Items.ts`);
      asserts.assertStringIncludes(
        await changeSchema(root, () => {}),
        'did not change',
      );
      asserts.assertEquals(
        await readTextFile(`${root}/core/models/Items.ts`),
        model,
      );
      await succeeds(root, ...RUN, 'core/cli/seed.ts');
      asserts.assertStringIncludes(
        await changeSchema(root, addDone),
        '0002.json',
      );
      await succeeds(root, ...RUN, 'core/cli/seed.ts');
    });
  });

  it('with --norm: only db:migrate drops a column that may hold data', async () => {
    await withWorkspace({ norm: true, rapid: false }, async (root) => {
      await changeSchema(root, addDone);
      await succeeds(root, ...RUN, 'core/cli/seed.ts');
      await changeSchema(root, (columns) => columns.pop());

      const refused = start(root, [...RUN, 'core/cli/seed.ts']);
      asserts.assertNotEquals(await exitCode(refused.child), 0);
      asserts.assertStringIncludes(refused.output(), 'drops are blocked');
      await succeeds(root, ...TEST); // on a new database
      await succeeds(root, ...RUN, 'core/cli/migrate.ts');
      await succeeds(root, ...RUN, 'core/cli/seed.ts');
    });
  });

  it('bare, then add: each app gets its package, its port and its files', async () => {
    await withWorkspace({ rapid: false, docker: true }, async (root) => {
      asserts.assertFalse(
        (await readTextFile(`${root}/package.json`)).includes('rapid'),
      );
      asserts.assertEquals(await add('jobs', 'worker', root), 0);
      asserts.assertEquals(await add('api', 'api', root), 0);
      asserts.assertEquals(await add('admin', 'ui', root), 0);

      const deno = JSON.parse(await readTextFile(`${root}/deno.json`));
      const node = JSON.parse(await readTextFile(`${root}/package.json`));
      for (const pkg of ['rapid', 'cronus']) {
        asserts.assertEquals(
          deno.imports[`@tundralibs/${pkg}`],
          `jsr:@tundralibs/${pkg}@^1.0.0`,
        );
        asserts.assertEquals(
          node.dependencies[`@tundralibs/${pkg}`],
          `npm:@jsr/tundralibs__${pkg}@^1.0.0`,
        );
      }
      const compose = await readTextFile(`${root}/docker-compose.yml`);
      for (const app of ['jobs', 'api', 'admin']) {
        const main = `apps/${app}/main.ts`;
        asserts.assertStringIncludes(deno.tasks[`dev:${app}`], main);
        asserts.assertStringIncludes(node.scripts[`dev:${app}`], main);
        asserts.assertStringIncludes(compose, `        APP: ${app}\n`);
      }
      asserts.assertNotEquals(
        await portOf(root, 'api'),
        await portOf(root, 'admin'),
      );

      await checks(root);
      await succeeds(root, ...TEST);
      await withApp(root, 'api', LOCAL, callApi);
      await withApp(root, 'jobs', WORKER);
    });
  });

  it('with --docker: every copied file exists and the ports are the apps own', async () => {
    for (const runtime of ['deno', 'bun', 'node']) {
      await withDir(async (dir) => {
        asserts.assertEquals(
          await init('shop', { ...EVERYTHING, runtime }, dir),
          0,
        );
        const root = `${dir}/shop`;
        const dockerfile = await readTextFile(`${root}/Dockerfile`);
        const copied = [...dockerfile.matchAll(/^COPY (.+) \S+$/gm)]
          .flatMap(([, paths]) => paths!.split(' '))
          // A lock file is there after the first install.
          .filter((path) => !path.startsWith('--') && !path.endsWith('*'));
        asserts.assert(copied.length > 1, dockerfile);
        for (const path of copied) {
          asserts.assert(await pathExists(`${root}/${path}`), path);
        }
        // What the image runs, for the app `api`.
        const file = /\bFILE=(\S+)/.exec(dockerfile)![1]!;
        asserts.assert(
          await pathExists(`${root}/${file.replace('${APP}', 'api')}`),
          file,
        );
        // The apps listen on localhost unless this is set.
        asserts.assertStringIncludes(dockerfile, 'APP_HOST=0.0.0.0');
        // Deno would fetch SQLite's library when the container starts.
        asserts.assertEquals(
          dockerfile.includes('sqlite_deno'),
          runtime === 'deno',
        );

        const compose = await readTextFile(`${root}/docker-compose.yml`);
        asserts.assertEquals(
          [...compose.matchAll(/'(\d+):(\d+)'/g)].map(([, , to]) => Number(to)),
          [await portOf(root, 'api'), await portOf(root, 'web')],
        );
      });
    }
  });
});
