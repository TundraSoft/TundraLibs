/**
 * @fileoverview `modulator add <app-name> [--type api|ui|worker] [--dir .]` —
 * add an app to a workspace: its files, the package it needs, its `dev:` task
 * and, where there is a `docker-compose.yml`, its service.
 * @module
 */
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { pathExists, readDir, readTextFile } from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import { isName, writeFiles } from '../files.ts';
import { latestVersion } from '../latestVersion.ts';
import {
  type App,
  APP_PACKAGE,
  appFiles,
  type AppKind,
  composeService,
  FIRST_PORT,
  manifestEntries,
  SHARED_FILES,
} from '../templates.ts';

const VALID_KINDS = Object.keys(APP_PACKAGE);

/** The port after the highest one that an app of the workspace has. */
async function nextPort(apps: string): Promise<number> {
  if (!(await pathExists(apps))) return FIRST_PORT;
  let port = FIRST_PORT - 1;
  for await (const { name } of readDir(apps)) {
    const config = join(apps, name, 'configs/Application.yaml');
    if (!(await pathExists(config))) continue;
    const found = /^ +port: (\d+)/m.exec(await readTextFile(config));
    port = Math.max(port, Number(found?.[1] ?? 0));
  }
  return port + 1;
}

/** `compose` with `service` added, or `null` when `services` is not its last key. */
function addService(compose: string, service: string): string | null {
  const keys = compose.match(/^[\w-]+:.*$/gm) ?? [];
  const last = keys.at(-1);
  if (last === 'services: {}') {
    return compose.replace('services: {}', `services:\n${service.trimEnd()}`);
  }
  return last === 'services:' ? `${compose.trimEnd()}\n\n${service}` : null;
}

/** The `add` command. Returns the process exit code. */
export async function addCommand(
  args: ParsedArgs,
  resolveVersion: (pkg: string) => Promise<string | null> = latestVersion,
  log: (line: string) => void = console.log,
): Promise<number> {
  const name = args._[0] === undefined ? undefined : String(args._[0]);
  if (!isName(name)) {
    console.error(
      name === undefined
        ? '✗ usage: modulator add <app-name> [--type api|ui|worker] [--dir .]'
        : `✗ invalid app name '${name}' — letters, digits, '.', '_' and '-' only (must start with a letter or digit)`,
    );
    return 1;
  }

  const kind = String(args.type ?? 'api').toLowerCase() as AppKind;
  if (!VALID_KINDS.includes(kind)) {
    console.error(
      `✗ unknown --type '${String(args.type)}' (expected ${
        VALID_KINDS.join('|')
      })`,
    );
    return 1;
  }

  const dir = args.dir === undefined ? '.' : String(args.dir);
  if (!(await pathExists(join(dir, 'core/services/boot.ts')))) {
    console.error(
      `✗ '${dir}' is not a modulator workspace (missing core/services/boot.ts)`,
    );
    return 1;
  }
  if (await pathExists(join(dir, 'apps', name))) {
    console.error(`✗ '${join(dir, 'apps', name)}' already exists`);
    return 1;
  }

  const app: App = {
    name,
    kind,
    ...(kind === 'worker' ? {} : { port: await nextPort(join(dir, 'apps')) }),
  };
  const norm = await pathExists(join(dir, 'core/services/db.ts'));
  const files = appFiles(app, norm);
  if (kind !== 'worker') {
    for (const [path, content] of Object.entries(SHARED_FILES)) {
      if (!(await pathExists(join(dir, path)))) files[path] = content;
    }
  }

  const pkg = APP_PACKAGE[kind];
  const entries = manifestEntries([app], { [pkg]: await resolveVersion(pkg) });
  for (
    const [file, dependencies, tasks] of [
      ['deno.json', 'imports', 'tasks'],
      ['package.json', 'dependencies', 'scripts'],
    ] as const
  ) {
    const path = join(dir, file);
    if (!(await pathExists(path))) continue;
    let manifest: Record<string, Record<string, string>>;
    try {
      manifest = JSON.parse(await readTextFile(path));
    } catch (error) {
      console.error(
        `✗ could not read ${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 1;
    }
    // Last again, so a version the workspace already has stays.
    manifest[dependencies] = {
      ...manifest[dependencies],
      ...entries[dependencies],
      ...manifest[dependencies],
    };
    manifest[tasks] = { ...manifest[tasks], ...entries[tasks] };
    files[file] = `${JSON.stringify(manifest, null, 2)}\n`;
  }

  const notes: string[] = [];
  const composePath = join(dir, 'docker-compose.yml');
  if (await pathExists(composePath)) {
    const service = composeService(app, norm);
    const compose = addService(await readTextFile(composePath), service);
    if (compose === null) {
      notes.push(`  add to the services of docker-compose.yml:\n${service}`);
    } else {
      files['docker-compose.yml'] = compose;
    }
  }

  await writeFiles(dir, files);

  log(`✓ added ${kind} app 'apps/${name}'`);
  log(`  start: deno task dev:${name} (or: npm run dev:${name})`);
  for (const note of notes) log(note);
  return 0;
}
