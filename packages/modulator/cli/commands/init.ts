/**
 * @fileoverview `modulator init [name]` — scaffold a multi-app modulator
 * workspace (`core/` + optional `apps/api`, `apps/web`, `apps/worker`,
 * NORM schema + `norm.design.json`, and multi-stage Docker files).
 * @module
 */
import { prompt } from '@tundralibs/compat/cli';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { makeDir, pathExists, writeTextFile } from '@tundralibs/compat/file';
import { latestVersion } from '../latestVersion.ts';
import { ensureSection } from '../markdown.ts';
import {
  agentDocs,
  COPILOT_BODY,
  CORE_PACKAGES,
  type DockerRuntime,
  OPTIONAL_PACKAGES,
  scaffoldWorkspace,
} from '../templates.ts';

const VALID_RUNTIMES: readonly DockerRuntime[] = ['deno', 'bun', 'node'];

const asBool = (v: unknown): boolean | undefined =>
  v === true ? true : v === false ? false : undefined;

async function answer(question: string, def: string): Promise<string | null> {
  // deno-lint-ignore no-explicit-any
  const stdin = (globalThis as any).process?.stdin;
  if (stdin?.readableEnded) return null;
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
    '✗ stdin is closed with a question unanswered. Pass --yes for the defaults, or pass explicit flags (--norm, --rapid, --ui, --worker, --docker)',
  );
  return 1;
};

/** The `init` command. Returns the process exit code. */
export async function initCommand(
  args: ParsedArgs,
  base = '.',
  resolveVersion: (pkg: string) => Promise<string | null> = latestVersion,
  log: (line: string) => void = console.log,
): Promise<number> {
  const yes = args.yes === true;
  const given = args._.length > 0 ? args._[0] : args.name;
  let name: string;
  if (given !== undefined) {
    name = given === true ? '' : String(given);
  } else if (yes) {
    name = 'my-modulator-app';
  } else {
    const reply = await answer('Project name', 'my-modulator-app');
    if (reply === null) return noAnswer();
    name = reply;
  }
  name = name.trim();
  if (!name || /[/\\]|\.\./.test(name)) {
    console.error(`✗ invalid project name '${name}'`);
    return 1;
  }

  let norm = asBool(args.norm);
  if (norm === undefined) {
    if (yes) norm = false;
    else {
      const reply = await ask(
        'Include @tundralibs/norm models & visual schema designer (norm.design.json)?',
        true,
      );
      if (reply === null) return noAnswer();
      norm = reply;
    }
  }

  let rapid = asBool(args.rapid);
  if (rapid === undefined) {
    if (yes) rapid = true;
    else {
      const reply = await ask(
        'Include @tundralibs/rapid API app (apps/api)?',
        true,
      );
      if (reply === null) return noAnswer();
      rapid = reply;
    }
  }

  let ui = asBool(args.ui);
  if (ui === undefined) {
    if (yes) ui = false;
    else {
      const reply = await ask(
        'Include @tundralibs/rapid UI web app (apps/web)?',
        false,
      );
      if (reply === null) return noAnswer();
      ui = reply;
    }
  }

  let worker = asBool(args.worker);
  if (worker === undefined) {
    if (yes) worker = false;
    else {
      const reply = await ask(
        'Include @tundralibs/cronus background worker (apps/worker)?',
        false,
      );
      if (reply === null) return noAnswer();
      worker = reply;
    }
  }

  let docker = asBool(args.docker);
  if (docker === undefined) {
    if (yes) docker = false;
    else {
      const reply = await ask(
        'Include Dockerfile and docker-compose.yml?',
        false,
      );
      if (reply === null) return noAnswer();
      docker = reply;
    }
  }

  let runtime: DockerRuntime = 'deno';
  if (args.runtime !== undefined) {
    const raw = String(args.runtime).toLowerCase() as DockerRuntime;
    if (!VALID_RUNTIMES.includes(raw)) {
      console.error(
        `✗ unknown --runtime '${String(args.runtime)}' (expected ${
          VALID_RUNTIMES.join('|')
        })`,
      );
      return 1;
    }
    runtime = raw;
  } else if (docker && !yes) {
    const reply = await answer('Docker runtime (deno|bun|node)', 'deno');
    if (reply === null) return noAnswer();
    const raw = reply.trim().toLowerCase() as DockerRuntime;
    if (!VALID_RUNTIMES.includes(raw)) {
      console.error(
        `✗ unknown Docker runtime '${reply}' (expected ${
          VALID_RUNTIMES.join('|')
        })`,
      );
      return 1;
    }
    runtime = raw;
  }

  const target = `${base.replace(/\/+$/, '')}/${name}`;
  if (await pathExists(target)) {
    console.error(`✗ '${target}' already exists`);
    return 1;
  }

  const pkgs = [
    ...CORE_PACKAGES,
    'compat',
    ...(norm ? OPTIONAL_PACKAGES.norm! : []),
    ...(rapid || ui ? OPTIONAL_PACKAGES.rapid! : []),
    ...(worker ? OPTIONAL_PACKAGES.worker! : []),
  ];
  const resolved = await Promise.all(
    pkgs.map(async (pkg) => [pkg, await resolveVersion(pkg)] as const),
  );
  const versions: Record<string, string> = {};
  for (const [pkg, v] of resolved) {
    if (v !== null) versions[pkg] = v;
  }

  const files = scaffoldWorkspace({
    name,
    norm,
    rapid,
    ui,
    worker,
    docker,
    runtime,
    versions,
  });

  const { files: docFiles, agents, claude } = agentDocs(
    versions.modulator ?? null,
    { norm, rapid: rapid || ui, worker },
  );
  Object.assign(files, docFiles);

  for (const [rel, content] of Object.entries(files)) {
    const full = `${target}/${rel}`;
    const dir = full.slice(0, full.lastIndexOf('/'));
    await makeDir(dir, { recursive: true });
    await writeTextFile(full, content);
  }

  await ensureSection(`${target}/AGENTS.md`, agents);
  await ensureSection(`${target}/CLAUDE.md`, claude);
  await makeDir(`${target}/.github`, { recursive: true });
  await ensureSection(
    `${target}/.github/copilot-instructions.md`,
    COPILOT_BODY,
  );

  log(`✓ created modulator workspace '${name}'`);
  if (norm) {
    log('  design schema: deno task db:design');
    log('  generate models: deno task db:generate');
  }
  if (rapid) log('  start API: deno task dev:api');
  if (ui) log('  start web UI: deno task dev:web');
  if (worker) log('  start worker: deno task dev:worker');
  log('  run tests: deno task test');
  return 0;
}
