/**
 * @fileoverview `rapid init [name]` — scaffold a new project. Interactive
 * prompts (or flags / `--yes`), then write the template set. No runtime
 * prompt: both `deno.json` and `package.json` are always written (every
 * package in this monorepo ships both). Runs on Deno/Bun/Node via compat;
 * no subprocesses (git is yours to init — a `.gitignore` is written for you).
 * @module
 */
import { makeDir, pathExists, writeTextFile } from '@tundralibs/compat/file';
import { prompt } from '@tundralibs/compat/cli';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import { latestVersion } from '../latestVersion.ts';
import { scaffold } from '../templates.ts';

const VALID_RUNTIMES = ['deno', 'bun', 'node'] as const;
type DockerRuntime = (typeof VALID_RUNTIMES)[number];

const asBool = (v: unknown): boolean | undefined =>
  v === true ? true : v === false ? false : undefined;

/** The answer, or `null` when stdin ends without one. */
async function answer(question: string, def: string): Promise<string | null> {
  // deno-lint-ignore no-explicit-any
  const stdin = (globalThis as any).process?.stdin;
  if (stdin?.readableEnded) return null;
  // `prompt` never settles once stdin ends. It subscribes first, so a line
  // that arrives with the end still wins the race.
  const reply = prompt(question, { default: def });
  let onEnd = (): void => {};
  const ended = new Promise<null>((resolve) => {
    onEnd = () => resolve(null);
    stdin?.once('end', onEnd);
  });
  try {
    return await Promise.race([reply, ended]);
  } finally {
    stdin?.removeListener('end', onEnd);
  }
}

const ask = async (q: string, def: boolean): Promise<boolean | null> => {
  const reply = await answer(`${q} (${def ? 'Y/n' : 'y/N'})`, def ? 'y' : 'n');
  if (reply === null) return null;
  const a = reply.trim().toLowerCase();
  return a === '' ? def : a.startsWith('y');
};

const noAnswer = (): number => {
  console.error(
    '✗ stdin is closed with a question unanswered. Pass --yes for the defaults, or give the name, --norm and --ui',
  );
  return 1;
};

// --with <css>: self-host a starter stylesheet under public/vendor/ —
// downloaded at scaffold time, never a CDN link at runtime.
const WITH_CSS: Record<string, { file: string; url: string }> = {
  bootstrap: {
    file: 'bootstrap.min.css',
    url:
      'https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css',
  },
  pico: {
    file: 'pico.min.css',
    url: 'https://cdn.jsdelivr.net/npm/@picocss/pico@2.0.6/css/pico.min.css',
  },
};

/**
 * Validate `--with` and download the stylesheet. `error` set means the
 * command should print it and exit 1; otherwise `css` (possibly
 * undefined — no `--with`, or a failed download degrading gracefully)
 * is what `scaffold()`/the file map need.
 */
async function resolveVendorCss(
  args: ParsedArgs,
  ui: boolean,
): Promise<
  { error: string } | {
    error?: undefined;
    css?: { file: string; body: string };
  }
> {
  if (args.with === undefined) return {};
  if (!ui) return { error: '✗ --with needs --ui' };
  const withCss = WITH_CSS[String(args.with)];
  if (withCss === undefined) {
    return {
      error: `✗ unknown --with '${String(args.with)}' (expected ${
        Object.keys(WITH_CSS).join('|')
      })`,
    };
  }
  try {
    const res = await fetch(withCss.url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { css: { file: withCss.file, body: await res.text() } };
  } catch (error) {
    console.error(
      `! could not download ${withCss.url} (${
        error instanceof Error ? error.message : String(error)
      }) — scaffolding without it`,
    );
    return {};
  }
}

/** The `init` command. Returns the process exit code.
 * `log` receives the success lines; tests pass a no-op. */
export async function initCommand(
  args: ParsedArgs,
  base = '.',
  resolveVersion: (pkg: string) => Promise<string | null> = latestVersion,
  log: (line: string) => void = console.log,
): Promise<number> {
  const yes = args.yes === true;
  // The parser hands `--name 123` over as a number and a bare `--name` as true.
  const given = args._.length > 0 ? args._[0] : args.name;
  let name: string;
  if (given !== undefined) {
    name = given === true ? '' : String(given);
  } else if (yes) {
    name = 'my-rapid-app';
  } else {
    const reply = await answer('Project name', 'my-rapid-app');
    if (reply === null) return noAnswer();
    name = reply.trim() || 'my-rapid-app';
  }

  // A project name is a single non-empty directory name — reject an empty /
  // whitespace name (a bare `""` arg skips the default above and would make
  // `root` the filesystem root) and any path separators / `..` so it can't
  // write outside `base` (e.g. `../../etc`, `/abs`).
  if (
    name.trim() === '' || /[/\\]/.test(name) || name === '.' || name === '..'
  ) {
    console.error(`✗ invalid project name '${name}'`);
    return 1;
  }
  // The name is interpolated UNESCAPED into YAML, JSON and TS strings — a
  // quote or `: ` would corrupt the scaffold, so only package-name-safe
  // characters pass.
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) {
    console.error(
      `✗ invalid project name '${name}' — letters, digits, '.', '_' and '-' only (must start with a letter or digit)`,
    );
    return 1;
  }

  const pick = async (
    key: string,
    q: string,
    def: boolean,
  ): Promise<boolean | null> =>
    asBool(args[key]) ?? (yes ? def : await ask(q, def));

  const norm = await pick('norm', 'Include a database (norm)?', false);
  if (norm === null) return noAnswer();
  const ui = await pick(
    'ui',
    'Include the UI layer (three-tier pages)?',
    false,
  );
  if (ui === null) return noAnswer();
  const modulator = await pick(
    'modulator',
    'Include @tundralibs/modulator domain modules?',
    false,
  );
  if (modulator === null) return noAnswer();
  const docker = await pick(
    'docker',
    'Include a Dockerfile and .dockerignore?',
    false,
  );
  if (docker === null) return noAnswer();
  let runtime: DockerRuntime = 'deno';
  if (args.runtime !== undefined) {
    const raw = String(args.runtime).toLowerCase() as DockerRuntime;
    if (!VALID_RUNTIMES.includes(raw)) {
      console.error(
        `✗ unknown --runtime '${String(args.runtime)}' (expected ${
          VALID_RUNTIMES.join('|')
        })`,
      );
      return 1;
    }
    runtime = raw;
  } else if (docker && !yes) {
    const reply = await answer('Docker runtime (deno|bun|node)', 'deno');
    if (reply === null) return noAnswer();
    const raw = (reply.trim().toLowerCase() || 'deno') as DockerRuntime;
    if (!VALID_RUNTIMES.includes(raw)) {
      console.error(
        `✗ unknown Docker runtime '${reply}' (expected ${
          VALID_RUNTIMES.join('|')
        })`,
      );
      return 1;
    }
    runtime = raw;
  }
  const vendor = await resolveVendorCss(args, ui);
  if (vendor.error !== undefined) {
    console.error(vendor.error);
    return 1;
  }
  const root = base === '.' ? name : `${base}/${name}`;
  if (await pathExists(root)) {
    console.error(`✗ '${name}' already exists`);
    return 1;
  }

  // null (offline / unpublished) → the manifest pins no version (= latest).
  // norm/utils/modulator are only fetched when selected.
  const [rapidVersion, normVersion, utilsVersion, modulatorVersion] =
    await Promise.all([
      resolveVersion('rapid'),
      norm ? resolveVersion('norm') : Promise.resolve(null),
      norm ? resolveVersion('utils') : Promise.resolve(null),
      modulator ? resolveVersion('modulator') : Promise.resolve(null),
    ]);
  const files = scaffold(
    {
      name,
      norm,
      ui,
      modulator,
      docker,
      runtime,
      ...(vendor.css !== undefined ? { vendorCss: vendor.css.file } : {}),
    },
    rapidVersion,
    { norm: normVersion, utils: utilsVersion, modulator: modulatorVersion },
  );
  if (vendor.css !== undefined) {
    files[`public/vendor/${vendor.css.file}`] = vendor.css.body;
  }

  for (const [rel, content] of Object.entries(files)) {
    const path = `${root}/${rel}`;
    const slash = path.lastIndexOf('/');
    if (slash > 0) await makeDir(path.slice(0, slash), { recursive: true });
    await writeTextFile(path, content);
  }

  log(`\n✓ created ${name}/`);
  log(`  ${Object.keys(files).length} files`);
  log(`\n  cd ${name}`);
  log(
    `  deno task dev        (or: npm run dev / bun --watch main.ts)\n`,
  );
  return 0;
}
