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

const HELP = `rapid <command>

  init [name] [--modulator] [--norm] [--ui] [--with bootstrap|pico] [--yes]
        scaffold a new project (interactive unless --yes); both deno.json
        and package.json are always written (no runtime prompt); always
        writes AGENTS.md + CLAUDE.md (pointers) and rapid.agent.md +
        rapid-pact.agent.md (the AI guide), plus rapid-ui.agent.md /
        norm.agent.md when those layers are included. --modulator keeps the
        business code in @tundralibs/modulator classes
  upgrade [--dir .]
        bump @tundralibs/* dependencies to their latest release, and
        refresh the generated .agent.md guide(s) + the AGENTS.md/CLAUDE.md/
        copilot pointer sections (only what rapid itself generated —
        everything else is left alone)
  routes <entry.ts> [--json]
        every route: verb, path, surface and access, and the module,
        command, permission and effect of a route-table row. The entry
        exports the Application (or a factory) as default/app
  health [url] [--path /healthz]
        hit a running app's health path; exit 0 on 2xx
  access <entry.ts> [--fail-on-undeclared] [--json]
        the access audit: every route and socket command with the
        \`access\` it declares; an action with none is PUBLIC.
        The entry exports the Application as for \`routes\`.
        --fail-on-undeclared exits 1 when any action is public
  sdk <entry.ts> [--out ./sdk] [--name ClientName] [--strict-servers]
        write a typed client for the app's HTTP API: a @tundralibs/restler
        class with one method per route, arguments and replies validated
        with @tundralibs/guardian. The entry exports the Application as
        for \`routes\`.
`;

/** Parse args and dispatch. Returns the exit code. */
export function run(args: ParsedArgs = argv()): Promise<number> {
  const cmd = args._[0] as string | undefined;
  const rest: ParsedArgs = { ...args, _: args._.slice(1) };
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
  // Not a top-level await: an entry that imports this module would wait for it
  // for ever, while it waits for the entry.
  void run().then(exit);
}
