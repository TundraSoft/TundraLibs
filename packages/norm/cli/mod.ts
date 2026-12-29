/**
 * @fileoverview The norm CLI — `norm <command>`. Run remotely:
 * `deno run -A jsr:@tundralibs/norm/cli init`. Cross-runtime via compat.
 *
 * Commands: `init` (scaffold a norm project in the current directory, or
 * add norm to one that already exists), `upgrade` (bump `@tundralibs/*`
 * dependencies), `ping` (connectivity smoke test against Norm.yaml),
 * `generate` (model files from a design file), `design` (a local schema
 * designer page for a design file).
 * @module
 */
import { argv } from '@tundralibs/compat/cli';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import { designCommand } from './commands/design.ts';
import { generateCommand } from './commands/generate.ts';
import { initCommand } from './commands/init.ts';
import { pingCommand } from './commands/ping.ts';
import { upgradeCommand } from './commands/upgrade.ts';

// Re-exported so other CLIs (rapid's `--norm` scaffold) can use norm's own
// AI guide content directly instead of hand-copying it — one source of
// truth, never two prose blocks drifting apart.
export {
  AI_GUIDE_IMPORT,
  AI_GUIDE_LINK,
  AI_GUIDE_SECTION,
} from './templates.ts';
export { designCommand, generateCommand };

// One entry per command: `<command> --help` prints its own.
const USAGE: Record<string, string> = {
  init: `init [--yes]
      scaffold a norm project in the current directory, or add norm to
      one that already exists; no dialect/runtime prompt — the dialect
      lives in configs/Norm.yaml (data, never code), and both deno.json
      and package.json are written/merged unconditionally`,
  upgrade: `upgrade [--dir .]
      bump @tundralibs/* dependencies to their latest release, and
      refresh norm.agent.md + the AGENTS.md/CLAUDE.md pointer to it (only
      the section norm generated — everything else is left alone)`,
  ping: `ping [dir]
      open the connection described by configs/Norm.yaml and report
      success/failure; exit 0/1 — a connectivity smoke test, not a query`,
  generate: `generate <design.json> [--out ./models] [--force]
      write norm model files (one per entity, plus mod.ts) from a design
      file; an invalid design prints its problems, exits 1 and writes
      nothing. A file changed by hand or not written by norm generate is
      kept unless --force, and the run exits 1; nothing is ever deleted`,
  design: `design [design.json] [--port <n>]
      serve a schema designer page on http://127.0.0.1 for a design file
      (default ./norm.design.json, created on the first save); prints a
      URL with a per-launch token; needs network access at launch to
      load the UI kit files; a development aid, stop it with Ctrl+C`,
};

const HELP = `norm <command> [--help]

${Object.values(USAGE).join('\n').replace(/^/gm, '  ')}
`;

// Every command's flags that take no value; a flag that takes one stays out.
const SWITCHES = ['yes', 'force', 'help', 'h'];

/** Parse args and dispatch. Returns the exit code. */
export function run(
  args: ParsedArgs = argv(undefined, { boolean: SWITCHES }),
): Promise<number> {
  const cmd = args._[0] as string | undefined;
  const rest: ParsedArgs = { ...args, _: args._.slice(1) };
  if ((args.help || args.h) && cmd !== undefined && Object.hasOwn(USAGE, cmd)) {
    console.log(`norm ${USAGE[cmd]}`);
    return Promise.resolve(0);
  }
  switch (cmd) {
    case 'init':
      return initCommand(rest);
    case 'upgrade':
      return upgradeCommand((rest.dir as string | undefined) ?? '.');
    case 'ping':
      return pingCommand((rest._[0] as string | undefined) ?? '.');
    case 'generate':
      return generateCommand(rest);
    case 'design':
      return designCommand(rest);
    case undefined:
    case 'help':
      console.log(HELP);
      return Promise.resolve(0);
    default:
      console.error(`unknown command: ${cmd}\n\n${HELP}`);
      return Promise.resolve(1);
  }
}

if (import.meta.main) {
  exit(await run());
}
