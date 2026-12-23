/**
 * @fileoverview `rapid routes <entry>` — every route an application serves:
 * verb, path, the surface it answers on and its `access`, and for a row of a
 * bridge route table the module, command, permission and effect behind it.
 *
 * The entry module exports the application as for `rapid access`. The app is
 * read, never started.
 * @module
 */
import type { Application } from '../../Application.ts';
import { loadApp } from './access.ts';

/** One line of the listing; what a route does not have is missing. */
type Row = {
  verb: string;
  path: string;
  version?: string;
  surface: 'api' | 'ui' | 'both' | 'part';
  access?: string;
  module?: string;
  command?: string;
  permission?: string;
  effect?: string;
};

const COLUMNS = [
  'verb',
  'path',
  'version',
  'surface',
  'access',
  'module',
  'command',
  'permission',
  'effect',
] as const satisfies readonly (keyof Row)[];

/** Every route of `app`, in registration order. */
async function rowsOf(app: Application): Promise<Row[]> {
  // Loaded here so that only this command needs @tundralibs/modulator.
  const { listRoutes } = await import('../../bridge/mod.ts');
  const listed = listRoutes(app);
  return app.routes.map((route, i) => ({
    ...listed[i]!,
    ...(route.version === undefined ? {} : { version: route.version }),
    surface: route.partOnly
      ? 'part'
      : route.apiOnly
      ? 'api'
      : route.uiOnly
      ? 'ui'
      : 'both',
    ...(route.access === undefined ? {} : { access: route.access }),
  }));
}

/**
 * The rows as an aligned table. A column no route uses is left out, `-` is
 * what one route does not have, and `public` marks a route that neither its
 * `access` nor a module's permission guards.
 */
function table(rows: readonly Row[]): string {
  const used = COLUMNS.filter((c) =>
    c === 'access' || rows.some((row) => row[c] !== undefined)
  );
  const cell = (row: Row, column: keyof Row): string =>
    row[column] ??
      (column === 'access' && row.permission === undefined ? 'public' : '-');
  const lines = [
    used.map((c) => c.toUpperCase()),
    ...rows.map((row) => used.map((c) => cell(row, c))),
  ];
  const widths = used.map((_, i) =>
    Math.max(...lines.map((l) => l[i]!.length))
  );
  return lines.map((line) =>
    line.map((text, i) => text.padEnd(widths[i]!)).join('  ').trimEnd()
  ).join('\n');
}

/** The `routes` command. Returns the exit code: 0, or 1 when the entry cannot be loaded. */
export async function routesCommand(
  entry: string,
  opts: { json?: boolean } = {},
  log: (line: string) => void = console.log,
): Promise<number> {
  try {
    const app = await loadApp(entry) as unknown as Application;
    const rows = await rowsOf(app);
    log(opts.json ? JSON.stringify(rows, null, 2) : table(rows));
    return 0;
  } catch (error) {
    console.error(
      `✗ ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}
