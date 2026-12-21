/**
 * @fileoverview `startDesigner` — the designer's local web server: bound
 * to 127.0.0.1, guarded by a per-launch token, serving the page, the UI
 * kit files and the design API.
 * @module
 */
import { WebServer } from '@tundralibs/compat/webserver';
import { secretGenerator } from '@tundralibs/crypt/generators';
import { resolveDesignPath } from './designFile.ts';
import { createDesignerHandler } from './handler.ts';
import {
  type FetchLike,
  type LoadedUiKitFile,
  loadUiKit,
  type UiKitFile,
} from './uiKit.ts';

/** A listening server: where it is, and how to stop it. */
export type Listening = {
  readonly port: number;
  stop(): Promise<void>;
};

/** Starts a server for `handler` on 127.0.0.1:`port` (0 picks one). */
export type Listen = (
  handler: (request: Request) => Promise<Response>,
  port: number,
) => Promise<Listening>;

/** A running designer. `url` carries the token in its fragment. */
export type RunningDesigner = {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  stop(): Promise<void>;
};

/** What {@link startDesigner} takes. */
export type DesignerOptions = {
  /** The design file to open and save. */
  readonly path: string;
  /** The port; 0 (the default) picks a free one. */
  readonly port?: number;
  /** Fetches the UI kit files; tests pass their own. */
  readonly fetch?: FetchLike;
  /** Starts the server; tests pass their own. */
  readonly listen?: Listen;
  /** The pinned kit files; tests pin files their fetch can serve. */
  readonly uiKitFiles?: readonly UiKitFile[];
};

const listenWithWebServer: Listen = async (handler, port) => {
  const server = new WebServer('norm-design', {
    mode: 'TCP',
    hostname: '127.0.0.1',
    port,
    handler,
  });
  await server.start();
  return { port: server.port!, stop: () => server.stop(true, 2000) };
};

/**
 * Start the designer for the design file at `options.path`, resolved
 * once to its real path (a symlink is followed, so saves write its
 * target). The server listens before the kit is fetched, so a runtime
 * that cannot host one fails before any network request.
 *
 * @throws {Error} When the folder the file would live in does not exist.
 * @throws `UnsupportedRuntimeError` (from `@tundralibs/compat`) on a
 *   runtime that cannot host a web server.
 * @throws {Error} When the UI kit cannot be fetched or fails its hash
 *   check; the server is stopped first.
 */
export async function startDesigner(
  options: DesignerOptions,
): Promise<RunningDesigner> {
  const path = await resolveDesignPath(options.path);
  const token = secretGenerator(32);
  const uiKit = new Map<string, LoadedUiKitFile>();
  let port = 0;
  const server = await (options.listen ?? listenWithWebServer)(
    createDesignerHandler({
      path,
      token,
      port: () => port,
      uiKit,
    }),
    options.port ?? 0,
  );
  port = server.port;
  try {
    for (
      const [name, file] of await loadUiKit(options.fetch, options.uiKitFiles)
    ) {
      uiKit.set(name, file);
    }
  } catch (e) {
    await server.stop();
    throw e;
  }
  return {
    url: `http://127.0.0.1:${port}/#${token}`,
    port,
    token,
    stop: () => server.stop(),
  };
}
