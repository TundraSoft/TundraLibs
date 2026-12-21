/**
 * @fileoverview `norm design [design.json] [--port <n>]` — serve the
 * schema designer page on 127.0.0.1 for one design file, until SIGINT or
 * SIGTERM. A development aid; never something to deploy.
 * @module
 */
import { UnsupportedRuntimeError } from '@tundralibs/compat';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { onSignal } from '@tundralibs/compat/runtime';
import { startDesigner } from '../designer/mod.ts';

const DEFAULT_PATH = './norm.design.json';

/**
 * The `design` command. Returns the process exit code: 0 after a clean
 * stop, 1 when the arguments are wrong, the runtime cannot host a web
 * server, or the UI kit files cannot be loaded.
 *
 * `options.signal` stops the server like SIGINT does; `options.fetch`,
 * `options.listen` and `options.uiKitFiles` replace the network, the
 * server and the kit's pinned hashes in tests.
 * `log` and `logError` print; tests pass collectors.
 */
export async function designCommand(
  args: ParsedArgs,
  log: (message: string) => void = console.log,
  logError: (message: string) => void = console.error,
  options: {
    signal?: AbortSignal;
    fetch?: (url: string) => Promise<Response>;
    listen?: (
      handler: (request: Request) => Promise<Response>,
      port: number,
    ) => Promise<{ readonly port: number; stop(): Promise<void> }>;
    uiKitFiles?: readonly {
      readonly file: string;
      readonly url: string;
      readonly integrity: string;
      readonly contentType: string;
    }[];
  } = {},
): Promise<number> {
  const path = String(args._[0] ?? DEFAULT_PATH);
  const port = args.port ?? 0;
  if (
    typeof port !== 'number' || !Number.isInteger(port) || port < 0 ||
    port > 65535
  ) {
    logError('✗ usage: norm design [design.json] [--port <0-65535>]');
    return 1;
  }

  let designer;
  try {
    designer = await startDesigner({
      path,
      port,
      fetch: options.fetch,
      listen: options.listen,
      uiKitFiles: options.uiKitFiles,
    });
  } catch (e) {
    logError(
      e instanceof UnsupportedRuntimeError
        ? `✗ norm design needs a runtime that can run a local web server: ${e.message}`
        : `✗ ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }

  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => (stop = resolve));
  const detach = [
    onSignal('SIGINT', stop),
    onSignal('SIGTERM', stop),
  ];
  options.signal?.addEventListener('abort', stop, { once: true });
  if (options.signal?.aborted) stop();

  log(`✓ designing ${path}`);
  log(`  open ${designer.url}`);
  log('  press Ctrl+C to stop');
  await stopped;
  for (const off of detach) off();
  await designer.stop();
  log('✓ stopped');
  return 0;
}
