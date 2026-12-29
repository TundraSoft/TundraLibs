/**
 * @fileoverview The Modulator CLI — `modulator <command>`. Run remotely:
 * `deno run -A jsr:@tundralibs/modulator/cli init`. Cross-runtime via compat.
 *
 * Commands: `init` (scaffold a shared-core multi-app workspace), `add` (add an
 * app shell wired to `core/`), `upgrade` (bump `@tundralibs/*` deps and refresh
 * `modulator.agent.md`).
 *
 * @module
 */
import { argv, type ParsedArgs } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import { addCommand } from './commands/add.ts';
import { initCommand } from './commands/init.ts';
import { upgradeCommand } from './commands/upgrade.ts';

const USAGE: Record<string, string> = {
  init:
    `init [name] [--norm] [--rapid] [--ui] [--worker] [--docker] [--runtime deno|bun|node] [--yes]
      write a workspace: core/ and an app for each of --rapid, --ui and
      --worker; asks for what is not given, unless --yes (an API only).
      --norm keeps the data in a database, SQLite by default, with a schema
      design file. --docker writes a Dockerfile, for the runtime given with
      --runtime (default deno), and docker-compose.yml`,
  add: `add <app-name> [--type api|ui|worker] [--dir .]
      add an app: its files, its package in both manifests, its dev: task
      and its service in docker-compose.yml, if there is one`,
  upgrade: `upgrade [--dir .]
      bump @tundralibs/* dependencies to their latest release and refresh
      modulator.agent.md and the sections that point to it in AGENTS.md,
      CLAUDE.md and .github/copilot-instructions.md`,
};

const HELP = `modulator <command> [--help]

${Object.values(USAGE).join('\n').replace(/^/gm, '  ')}
`;

const BOOLEAN_FLAGS = [
  'help',
  'h',
  'yes',
  'norm',
  'rapid',
  'ui',
  'worker',
  'docker',
];

const wantsHelp = (args: ParsedArgs): boolean =>
  args.help === true || args.h === true;

/** Parse args and dispatch. Returns the exit code. */
export function run(
  args: ParsedArgs = argv(undefined, { boolean: BOOLEAN_FLAGS }),
): Promise<number> {
  const cmd = args._[0] as string | undefined;
  if (!cmd || (wantsHelp(args) && USAGE[cmd] === undefined)) {
    console.log(HELP);
    return Promise.resolve(0);
  }
  if (wantsHelp(args)) {
    console.log(`modulator ${USAGE[cmd]}\n`);
    return Promise.resolve(0);
  }

  const rest: ParsedArgs = { ...args, _: args._.slice(1) };
  switch (cmd) {
    case 'init':
      return initCommand(rest);
    case 'add':
      return addCommand(rest);
    case 'upgrade':
      return upgradeCommand(
        typeof rest.dir === 'string' ? rest.dir : '.',
      );
    default:
      console.error(`✗ unknown command '${cmd}'\n\n${HELP}`);
      return Promise.resolve(1);
  }
}

if (import.meta.main) {
  const code = await run();
  if (code !== 0) exit(code);
}
