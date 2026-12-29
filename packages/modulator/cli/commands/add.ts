/**
 * @fileoverview `modulator add <app-name> [--type api|ui|worker] [--dir .]` —
 * scaffold an additional app shell under `apps/<app-name>/` wired to `core/`.
 * @module
 */
import type { ParsedArgs } from '@tundralibs/compat/cli';
import {
  makeDir,
  pathExists,
  readTextFile,
  writeTextFile,
} from '@tundralibs/compat/file';
import { type AppKind, scaffoldApp, sharedRapidBridge } from '../templates.ts';

const VALID_KINDS: readonly AppKind[] = ['api', 'ui', 'worker'];

/** The `add` command. Returns the process exit code. */
export async function addCommand(
  args: ParsedArgs,
  log: (line: string) => void = console.log,
): Promise<number> {
  const appName = typeof args._[0] === 'string' ? args._[0].trim() : '';
  if (!appName || /[/\\]|\.\.|^_/.test(appName)) {
    console.error(
      `✗ usage: modulator add <app-name> [--type api|ui|worker] [--dir .]`,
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

  const dir = String(args.dir ?? '.').replace(/\/+$/, '');
  if (!(await pathExists(`${dir}/core/services/boot.ts`))) {
    console.error(
      `✗ '${dir}' is not a modulator workspace (missing core/services/boot.ts)`,
    );
    return 1;
  }

  const appDir = `${dir}/apps/${appName}`;
  if (await pathExists(appDir)) {
    console.error(`✗ '${appDir}' already exists`);
    return 1;
  }

  const files: Record<string, string> = {};
  if (
    (kind === 'api' || kind === 'ui') &&
    !(await pathExists(`${dir}/apps/_shared/createApp.ts`))
  ) {
    Object.assign(files, sharedRapidBridge());
  }
  Object.assign(files, scaffoldApp(appName, kind));

  for (const [rel, content] of Object.entries(files)) {
    const full = `${dir}/${rel}`;
    const parent = full.slice(0, full.lastIndexOf('/'));
    await makeDir(parent, { recursive: true });
    await writeTextFile(full, content);
  }

  // Register dev:<appName> task in deno.json / package.json when present.
  const denoPath = `${dir}/deno.json`;
  if (await pathExists(denoPath)) {
    const deno = JSON.parse(await readTextFile(denoPath)) as {
      tasks?: Record<string, string>;
    };
    deno.tasks = {
      ...(deno.tasks ?? {}),
      [`dev:${appName}`]: `deno run -A apps/${appName}/main.ts`,
    };
    await writeTextFile(denoPath, JSON.stringify(deno, null, 2) + '\n');
  }

  const pkgPath = `${dir}/package.json`;
  if (await pathExists(pkgPath)) {
    const pkg = JSON.parse(await readTextFile(pkgPath)) as {
      scripts?: Record<string, string>;
    };
    pkg.scripts = {
      ...(pkg.scripts ?? {}),
      [`dev:${appName}`]: `bun run apps/${appName}/main.ts`,
    };
    await writeTextFile(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
  }

  log(`✓ added ${kind} app 'apps/${appName}'`);
  log(`  start: deno task dev:${appName}`);
  return 0;
}
