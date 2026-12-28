/**
 * @fileoverview `rapid health [url] [--path /healthz]` — hit a running
 * app's health path and report; exit 0 on 2xx, 1 otherwise. A CI/ops smoke.
 * A path in the URL is the one asked; `/healthz` is used when it has none,
 * and `--path` overrides both.
 * @module
 */

/** The `health` command. Returns the process exit code.
 * `log` receives the result line; tests pass a no-op. */
export async function healthCommand(
  url: string,
  opts: { path?: string } = {},
  log: (line: string) => void = console.log,
): Promise<number> {
  // Parsed INSIDE the try: a scheme-less `localhost:3000` is a TypeError from
  // the URL constructor, and it must print like any other probe failure.
  let target = url;
  try {
    const given = new URL(url);
    const path = opts.path ?? (given.pathname === '/' ? '/healthz' : '');
    target = new URL(path, given).href;
    const res = await fetch(target);
    // The body is remote-controlled — collapse control characters so a
    // crafted response cannot forge extra log lines.
    const body = (await res.text()).replace(/[\r\n\t]+/g, ' ');
    const ok = res.status >= 200 && res.status < 300;
    log(`${ok ? '✓' : '✗'} ${target} → ${res.status} ${body}`.trim());
    return ok ? 0 : 1;
  } catch (error) {
    console.error(
      `✗ ${target} → ${error instanceof Error ? error.message : error}`,
    );
    return 1;
  }
}
