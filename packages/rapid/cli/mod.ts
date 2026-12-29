/**
 * @fileoverview The rAPId CLI — `rapid <command>`. Run remotely:
 * `deno run -A jsr:@tundralibs/rapid/cli init`. Cross-runtime via compat.
 *
 * Commands: `init` (scaffold), `upgrade` (bump @tundralibs/* versions),
 * `routes` and `access` (what an app serves), `sdk` (a typed client),
 * `health` (ping a running app).
 *
 * @module
 */
import { argv } from '@tundralibs/compat/cli';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import { initCommand } from './commands/init.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { routesCommand } from './commands/routes.ts';
import { healthCommand } from './commands/health.ts';
import { accessCommand } from './commands/access.ts';
import { sdkCommand } from './commands/sdk.ts';

// Re-exported so companion CLIs (e.g. `@tundralibs/modulator/cli`) can embed
// rapid's own AI guide directly without duplicating prose.
export { agentDocs } from './templates.ts';

// One entry per command: `<command> --help` prints its own.
const USAGE: Record<string, string> = {
  init:
    `init [name] [--norm] [--ui] [--with bootstrap|pico] [--modulator] [--docker] [--runtime deno|bun|node] [--yes]
      scaffold a new project (interactive unless --yes); both deno.json
      and package.json are always written (no runtime prompt unless --docker);
      --norm adds models/, norm.design.json, and db:design/db:generate tasks;
      --modulator wires @tundralibs/modulator modules + app.mapError();
      --docker writes Dockerfile + .dockerignore; always writes AGENTS.md +
      CLAUDE.md (pointers) and rapid.agent.md + rapid-pact.agent.md (the AI
      guide), plus rapid-ui.agent.md / norm.agent.md when those layers are included`,
  upgrade: `upgrade [--dir .]
      bump @tundralibs/* dependencies to their latest release, and
      refresh the generated .agent.md guide(s) + the AGENTS.md/CLAUDE.md/
      copilot pointer sections (only what rapid itself generated —
      everything else is left alone)`,
  routes: `routes <entry.ts> [--json]
      every route: verb, path, surface and access. The entry exports
      the Application (or a factory) as default/app`,
  health: `health [url] [--path /healthz]
      hit a running app's health path; exit 0 on 2xx. A path in the URL
      is kept; /healthz is used when it has none`,
  access: `access <entry.ts> [--fail-on-undeclared] [--json]
      the access audit: every route and socket command with the
      \`access\` it declares; an action with none is PUBLIC.
      The entry exports the Application as for \`routes\`.
      --fail-on-undeclared exits 1 when any action is public`,
  sdk: `sdk <entry.ts> [--out ./sdk] [--name ClientName] [--strict-servers]
      [--api-version v2]
      write a typed client for the app's HTTP API: a @tundralibs/restler
      class with one method per route, arguments and replies validated
      with @tundralibs/guardian. The entry exports the Application as
      for \`routes\`. The client speaks one api version: --api-version,
      else the app's versioning default, and has only the routes that
      version answers.`,
};

const HELP = `rapid <command> [--help]

${Object.values(USAGE).join('\n').replace(/^/gm, '  ')}
`;

// Every command's flags that take no value; a flag that takes one stays out.
const SWITCHES = [
  'norm',
  'ui',
  'modulator',
  'docker',
  'yes',
  'json',
  'fail-on-undeclared',
  'strict-servers',
  'help',
  'h',
];

/** Parse args and dispatch. Returns the exit code. */
export function run(
  args: ParsedArgs = argv(undefined, { boolean: SWITCHES }),
): Promise<number> {
  const cmd = args._[0] as string | undefined;
  const rest: ParsedArgs = { ...args, _: args._.slice(1) };
  if ((args.help || args.h) && cmd !== undefined && Object.hasOwn(USAGE, cmd)) {
    console.log(`rapid ${USAGE[cmd]}`);
    return Promise.resolve(0);
  }
  switch (cmd) {
    case 'init':
      return initCommand(rest);
    case 'upgrade':
      return upgradeCommand((rest.dir as string | undefined) ?? '.');
    case 'routes': {
      const entry = rest._[0] as string | undefined;
      if (entry === undefined) {
        console.error(`routes needs the app's entry module\n\n${HELP}`);
        return Promise.resolve(1);
      }
      return routesCommand(entry, { json: rest.json === true });
    }
    case 'health':
      return healthCommand(
        (rest._[0] as string | undefined) ?? 'http://localhost:3000',
        { path: rest.path as string | undefined },
      );
    case 'access': {
      const entry = rest._[0] as string | undefined;
      if (entry === undefined) {
        console.error(`access needs the app's entry module\n\n${HELP}`);
        return Promise.resolve(1);
      }
      return accessCommand(entry, {
        failOnUndeclared: rest['fail-on-undeclared'] === true,
        json: rest.json === true,
      });
    }
    case 'sdk': {
      const entry = rest._[0] as string | undefined;
      if (entry === undefined) {
        console.error(`sdk needs the app's entry module\n\n${HELP}`);
        return Promise.resolve(1);
      }
      return sdkCommand(entry, {
        out: rest.out as string | undefined,
        name: rest.name as string | undefined,
        strictServers: rest['strict-servers'] === true,
        ...(rest['api-version'] === undefined
          ? {}
          : { apiVersion: String(rest['api-version']) }),
      });
    }
    case undefined:
    case 'help':
    case '--help':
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
