/**
 * @fileoverview `modulator init [name]` — write a workspace with one shared
 * `core/` and the apps asked for, with a database and Docker files on request.
 * @module
 */
import { type ParsedArgs, prompt } from '@tundralibs/compat/cli';
import { pathExists } from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import { isName, writeAgentDocs, writeFiles } from '../files.ts';
import { latestVersion } from '../latestVersion.ts';
import {
  type App,
  APP_PACKAGE,
  CORE_PACKAGES,
  type DockerRuntime,
  FIRST_PORT,
  scaffoldWorkspace,
} from '../templates.ts';

const VALID_RUNTIMES: readonly DockerRuntime[] = ['deno', 'bun', 'node'];

const asBool = (v: unknown): boolean | undefined =>
  typeof v === 'boolean' ? v : undefined;

/** The answer, or `null` when stdin ends without one. */
async function answer(question: string, def: string): Promise<string | null> {
  // deno-lint-ignore no-explicit-any
  const stdin = (globalThis as any).process?.stdin;
  if (stdin?.readableEnded) return null;
  // `prompt` never settles once stdin ends. It subscribes first, so a line
  // that arrives with the end still wins the race.
  const reply = prompt(question, { default: def });
  let onEnd = (): void => {};
  const ended = new Promise<null>((resolve) => {
    onEnd = () => resolve(null);
    stdin?.once('end', onEnd);
  });
  try {
    return await Promise.race([reply, ended]);
  } finally {
    stdin?.removeListener('end', onEnd);
  }
}

const ask = async (q: string, def: boolean): Promise<boolean | null> => {
  const reply = await answer(`${q} (${def ? 'Y/n' : 'y/N'})`, def ? 'y' : 'n');
  if (reply === null) return null;
  const a = reply.trim().toLowerCase();
  return a === '' ? def : a.startsWith('y');
};

const noAnswer = (): number => {
  console.error(
    '✗ stdin is closed with a question unanswered. Pass --yes for the defaults, or give the name, --norm, --rapid, --ui, --worker and --docker',
  );
  return 1;
};

/** The questions, in the order they are asked, with their defaults. */
const QUESTIONS = [
  ['norm', 'Include a database (norm)?', false],
  ['rapid', 'Include an HTTP API (apps/api)?', true],
  ['ui', 'Include a web app (apps/web)?', false],
  ['worker', 'Include a background worker (apps/worker)?', false],
  ['docker', 'Include a Dockerfile and docker-compose.yml?', false],
] as const;

/** The `init` command. Returns the process exit code. */
export async function initCommand(
  args: ParsedArgs,
  base = '.',
  resolveVersion: (pkg: string) => Promise<string | null> = latestVersion,
  log: (line: string) => void = console.log,
): Promise<number> {
  const yes = args.yes === true;
  // The parser hands `--name 123` over as a number and a bare `--name` as true.
  const given = args._.length > 0 ? args._[0] : args.name;
  let name: string;
  if (given !== undefined) {
    name = given === true ? '' : String(given);
  } else if (yes) {
    name = 'my-modulator-app';
  } else {
    const reply = await answer('Project name', 'my-modulator-app');
    if (reply === null) return noAnswer();
    name = reply.trim() || 'my-modulator-app';
  }
  if (!isName(name)) {
    console.error(
      `✗ invalid project name '${name}' — letters, digits, '.', '_' and '-' only (must start with a letter or digit)`,
    );
    return 1;
  }

  const picked = {
    norm: false,
    rapid: false,
    ui: false,
    worker: false,
    docker: false,
  };
  for (const [key, question, def] of QUESTIONS) {
    const reply = asBool(args[key]) ?? (yes ? def : await ask(question, def));
    if (reply === null) return noAnswer();
    picked[key] = reply;
  }
  const { norm, rapid, ui, worker, docker } = picked;

  let runtime: DockerRuntime = 'deno';
  if (args.runtime !== undefined && !docker) {
    console.error('✗ --runtime needs --docker');
    return 1;
  }
  if (docker && (args.runtime !== undefined || !yes)) {
    const reply = args.runtime ??
      await answer('Docker runtime (deno|bun|node)', runtime);
    if (reply === null) return noAnswer();
    runtime = (String(reply).trim().toLowerCase() || runtime) as DockerRuntime;
    if (!VALID_RUNTIMES.includes(runtime)) {
      console.error(
        `✗ unknown --runtime '${runtime}' (expected ${
          VALID_RUNTIMES.join('|')
        })`,
      );
      return 1;
    }
  }

  const target = join(base, name);
  if (await pathExists(target)) {
    console.error(`✗ '${target}' already exists`);
    return 1;
  }

  const apps: App[] = [];
  if (rapid) apps.push({ name: 'api', kind: 'api', port: FIRST_PORT });
  if (ui) {
    apps.push({ name: 'web', kind: 'ui', port: FIRST_PORT + apps.length });
  }
  if (worker) apps.push({ name: 'worker', kind: 'worker' });

  const packages = new Set([
    ...CORE_PACKAGES,
    ...(norm ? ['norm'] : []),
    ...apps.map(({ kind }) => APP_PACKAGE[kind]),
  ]);
  const versions = Object.fromEntries(
    await Promise.all(
      [...packages].sort().map(async (pkg) =>
        [pkg, await resolveVersion(pkg)] as const
      ),
    ),
  );
  await writeFiles(
    target,
    scaffoldWorkspace({ name, norm, docker, runtime, apps, versions }),
  );
  await writeAgentDocs(target, versions.modulator ?? null);

  log(`✓ created ${name}/`);
  log(`\n  cd ${name}`);
  log('  deno task test       (or: npm install && npm test)');
  for (const app of apps) {
    log(`  deno task dev:${app.name}`);
  }
  if (norm) log('  deno task db:design  edit the schema in a browser');
  return 0;
}
