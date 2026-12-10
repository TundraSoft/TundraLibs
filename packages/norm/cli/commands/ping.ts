/**
 * @fileoverview `norm ping [dir]` — open the connection described by
 * configs/Norm.yaml (the `name`/`url`/`options` block `norm init` writes,
 * or the bare dialect config older projects hold) and report
 * success/failure; exit 0/1. A connectivity
 * smoke test, not a query. Same registration as the scaffolded db.ts: the
 * root barrel registers six dialects, sqlite needs its own explicit
 * import (its adapter is runtime-specific and deliberately excluded from
 * the barrel — see norm's mod.ts) — so this works for whichever dialect
 * Norm.yaml actually names, not just the one it was scaffolded with.
 * @module
 */
// Relative, not '@tundralibs/norm' — this file lives INSIDE the norm
// package. A bare self-specifier resolves fine in dev/test (the
// workspace's own import map maps it locally) but breaks `deno publish`'s
// module-graph check, which cannot resolve a package through its own
// not-yet-published JSR version.
import '../../engines/sqlite.ts';
import { configFromUrl } from '../../configFromUrl.ts';
import { Norm, type NormConfig } from '../../mod.ts';
import { loadConfig } from '@tundralibs/utils';

/** `configs/Norm.yaml`'s `NORM_DB` block: `name` + `url` + `options`, or
 * the deprecated bare dialect config older projects still hold. */
type NormDbBlock = {
  name?: unknown;
  url?: unknown;
  options?: Record<string, unknown>;
};

/**
 * The `ping` command. Returns the process exit code.
 *
 * `log` and `logError` print the result; tests pass no-ops. Node 22's test
 * runner corrupts its reporter channel when console output and async file
 * writes repeat in one process.
 */
export async function pingCommand(
  dir = '.',
  log: (message: string) => void = console.log,
  logError: (message: string) => void = console.error,
): Promise<number> {
  const configDir = `${dir}/configs`;
  let block: NormDbBlock;
  try {
    const config = await loadConfig({ path: configDir, env: true });
    block = config.get('norm.NORM_DB');
  } catch (error) {
    logError(
      `✗ could not read ${configDir}/Norm.yaml — ${
        error instanceof Error ? error.message : error
      }`,
    );
    return 1;
  }

  // Both config shapes, and `new Norm` itself, validate synchronously (a
  // missing field or a URL conflict throws here, before any socket is
  // touched) — so they sit inside the same try as connect().
  let norm: Norm | undefined;
  try {
    const cfg: NormConfig = 'url' in block
      ? configFromUrl(block.name as string, block.url as string, block.options)
      : { database: block as NormConfig['database'] };
    norm = new Norm(cfg);
    await norm.connect();
    log(`✓ connected (${cfg.database?.dialect})`);
    return 0;
  } catch (error) {
    logError(`✗ ${error instanceof Error ? error.message : error}`);
    return 1;
  } finally {
    await norm?.disconnect().catch(() => {});
  }
}
