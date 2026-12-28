/**
 * @fileoverview `rapid routes <entry>` — every route an application serves:
 * verb, path, version, the surface it answers on and its `access`.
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
  surface: 'api' | 'ui' | 'both';
  access?: string;
};

const COLUMNS = [
  'verb',
  'path',
  'version',
  'surface',
  'access',
] as const satisfies readonly (keyof Row)[];

/** Every route of `app`, in registration order. */
function rowsOf(app: Application): Row[] {
  return app.routes.map((route) => ({
    verb: route.method,
    path: route.path,
    ...(route.version === undefined ? {} : { version: route.version }),
    surface: route.apiOnly ? 'api' : route.uiOnly ? 'ui' : 'both',
    ...(route.access === undefined ? {} : { access: route.access }),
  }));
}

/**
 * The rows as an aligned table. The version column is left out when no route
 * has one, and `public` marks a route that declares no `access`.
 */
function table(rows: readonly Row[]): string {
  const used = COLUMNS.filter((c) =>
    c === 'access' || rows.some((row) => row[c] !== undefined)
  );
  const cell = (row: Row, column: keyof Row): string =>
    row[column] ?? (column === 'access' ? 'public' : '-');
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
    const rows = rowsOf(app);
    log(opts.json ? JSON.stringify(rows, null, 2) : table(rows));
    return 0;
  } catch (error) {
    console.error(
      `✗ ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}
