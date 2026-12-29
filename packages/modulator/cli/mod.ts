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
import { argv } from '@tundralibs/compat/cli';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import { addCommand } from './commands/add.ts';
import { initCommand } from './commands/init.ts';
import { upgradeCommand } from './commands/upgrade.ts';

const USAGE: Record<string, string> = {
  init:
    `init [name] [--norm] [--rapid] [--ui] [--worker] [--docker] [--runtime deno|bun|node] [--yes]
      scaffold a modulator workspace (core/ + apps/*); interactive unless --yes.
      --norm adds core/models/, configs/Norm.yaml, core/norm.design.json, and
      db:design / db:generate tasks for NORM's visual schema designer`,
  add: `add <app-name> [--type api|ui|worker] [--dir .]
      scaffold an additional app shell under apps/<app-name>/ wired to core/`,
  upgrade: `upgrade [--dir .]
      bump @tundralibs/* dependencies to their latest release and refresh
      modulator.agent.md + AGENTS.md / CLAUDE.md / copilot pointers`,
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
