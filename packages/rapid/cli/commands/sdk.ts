/**
 * @fileoverview `rapid sdk <entry>` — write a typed client for the
 * application's HTTP API: a `@tundralibs/restler` class with one method
 * per route, `@tundralibs/guardian` validation of arguments and replies,
 * an `auth` option and a default `baseURL` from the security schemes and
 * servers given to `openapi()` / `docs()`, and an error class for the
 * server's error envelope.
 *
 * A client speaks ONE api version: `--api-version`, else the app's
 * `server.versioning.default`. It has a method for each route the server
 * answers at that version: the version's own, else the unversioned one.
 *
 * The entry module must export the application, or a function (sync or
 * async, no arguments) returning it, as `default` or `app`. The app is
 * read, never started.
 * @module
 */
import { makeDir, writeTextFile } from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import type { Application } from '../../Application.ts';
import {
  assembleOpenApi,
  mountedDocumentOptions,
} from '../../endpoints/openapi.ts';
import { resolveVersion } from '../../utils/resolveVersion.ts';
import { generateSdk } from '../sdk/generateSdk.ts';
import { loadApp } from './access.ts';

/** Each path's route as the server picks it: the version's, else unversioned. */
function routesAt(
  routes: Application['routes'],
  version: string | undefined,
): Application['routes'] {
  return routes.filter((route) => {
    const same = routes.filter((other) =>
      other.method === route.method && other.path === route.path
    );
    return route === (same.find((r) => r.version === version) ??
      same.find((r) => r.version === undefined));
  });
}

/**
 * What a request carries to ask `app` for `version`, checked against the
 * resolver the server runs.
 */
function versionWire(
  app: Application,
  version: string,
): { header?: [string, string]; prefix?: string } {
  const config = app.option('server')?.versioning ?? {};
  const wire: { header?: [string, string]; prefix?: string } =
    config.mode === 'path' ? { prefix: `/${version}` } : {
      header: config.mode === 'accept'
        ? [
          'accept',
          `application/vnd.${config.identifier}.${version}+json, */*`,
        ]
        : [config.identifier ?? 'x-api-version', version],
    };
  const read = resolveVersion(
    new Headers(wire.header === undefined ? [] : [wire.header]),
    `${wire.prefix ?? ''}/`,
    config,
  );
  if (read.version !== version) {
    throw new Error(
      `the app cannot read version "${version}" from a request — check server.versioning`,
    );
  }
  return wire;
}

/**
 * The `sdk` command. Returns the exit code: 0, or 1 when the entry cannot
 * be loaded or the client cannot be generated.
 */
export async function sdkCommand(
  entry: string,
  opts: {
    out?: string;
    name?: string;
    strictServers?: boolean;
    apiVersion?: string;
  } = {},
  log: (line: string) => void = console.log,
): Promise<number> {
  const out = opts.out ?? './sdk';
  try {
    const app = await loadApp(entry) as unknown as Application;
    const fallback = app.option('server')?.versioning?.default;
    const version = opts.apiVersion ?? fallback;
    const declared = app.routes.flatMap((r) => r.version ?? []);
    if (version === undefined && declared.length > 0) {
      throw new Error(
        `the app has versioned routes and no server.versioning.default — pass --api-version (${
          [...new Set(declared)].join(', ')
        })`,
      );
    }
    if (version !== fallback && !declared.includes(version as string)) {
      throw new Error(`no route declares version "${version}"`);
    }
    const sdk = generateSdk(
      assembleOpenApi(
        app,
        mountedDocumentOptions(app),
        new Map(),
        '',
        routesAt(app.routes, version),
      ),
      {
        ...(opts.apiVersion === undefined
          ? {}
          : { version: versionWire(app, opts.apiVersion) }),
        ...(opts.name === undefined ? {} : { name: opts.name }),
        strictServers: opts.strictServers === true,
        pagingHeaders: app.option('server')?.paging,
      },
    );
    await makeDir(out, { recursive: true });
    for (const [file, source] of Object.entries(sdk.files)) {
      await writeTextFile(join(out, file), source);
    }
    for (const line of sdk.skipped) log(`- skipped ${line}`);
    for (const line of sdk.notes) log(`- ${line}`);
    log(
      `✓ ${sdk.methods.length} methods written to ${out} — it imports @tundralibs/restler, @tundralibs/guardian and @tundralibs/utils`,
    );
    return 0;
  } catch (error) {
    console.error(
      `✗ ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}
