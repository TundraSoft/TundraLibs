#!/usr/bin/env -S deno run --allow-read --allow-write --allow-run --allow-env --allow-sys
/**
 * @fileoverview Every error class keeps its name through a bundler.
 *
 * `BaseError` (utils), compat's `CompatError` / `CompatTypeError` and utils'
 * `PortError` name an instance from its class's own `static errorName`, and
 * fall back to the class's runtime name for a class that declares none. A
 * bundler may rename a class, so each error class declares the literal, and
 * nothing in its body may make esbuild rename it: a class body that refers to
 * its own class makes esbuild emit `var X = class _X`, and `X.name`,
 * `console.log` and `util.inspect` then show `_X`.
 *
 * This bundles every package export with `deno bundle` (esbuild, no
 * `keepNames`), loads the bundle, and checks each exported error class:
 * it declares its own `errorName`, equal to its export name; it keeps its
 * name in the bundle; an instance gets that name; and a subclass of it
 * gets the subclass's name. A second, minified bundle renames every class,
 * so an instance there keeps its name only if nothing but `errorName` set it.
 *
 * Run via `deno task check:error-names`.
 *
 * @module
 */

/**
 * Classes whose own methods refer to the class, so esbuild renames them.
 * Their `err.name` still comes from `errorName`; only `X.name` reads `_X`.
 */
const RENAMED_IN_BUNDLES: Record<string, string> = {
  BaseError: 'methods test `instanceof BaseError`',
  GuardianError: 'methods call its private static helpers by class name',
  RapidError: '`RapidError.from` tests for and builds a RapidError',
};

/**
 * Constructor arguments for classes the placeholder cannot build, because
 * they look their message up by a code.
 */
const ARGS: Record<string, unknown[]> = {
  PactError: ['INVALID_OPTION'],
  RapidError: ['RAPID_UNHANDLED'],
};

/** Stands in for any constructor argument: every read, call and coercion works. */
// deno-lint-ignore no-explicit-any
const ANY: any = new Proxy(function () {}, {
  get: (_, key) =>
    key === Symbol.toPrimitive
      ? () => ''
      : key === Symbol.iterator
      ? [][Symbol.iterator]
      : ANY,
  apply: () => ANY,
  construct: () => ANY,
});

/** A class whose prototype chain reaches `Error`. */
type ErrorClass = (new (...args: unknown[]) => Error) & {
  readonly errorName?: string;
};

/**
 * Bundle `files` into one module with `deno bundle`, minified or not, load
 * it, and map every error class it exports to its export name.
 */
async function load(
  dir: string,
  minify: boolean,
): Promise<Map<ErrorClass, string>> {
  const out = `${dir}/bundle${minify ? '.min' : ''}.js`;
  const { code, stderr } = await new Deno.Command('deno', {
    args: [
      'bundle',
      '--config',
      decodeURIComponent(new URL('../../deno.json', import.meta.url).pathname),
      '--platform',
      'deno',
      // Runtime-only SQLite bindings the drivers adapter imports on demand.
      '--external=$sqlite_deno',
      '--external=better-sqlite3',
      ...(minify ? ['--minify'] : []),
      `${dir}/entry.ts`,
      '-o',
      out,
    ],
    stdout: 'null',
    stderr: 'piped',
  }).output();
  if (code !== 0) throw new Error(new TextDecoder().decode(stderr));
  const classes = new Map<ErrorClass, string>();
  const modules = await import(`file://${out}`);
  for (const module of Object.values<Record<string, unknown>>(modules)) {
    for (const [key, value] of Object.entries(module)) {
      if (typeof value === 'function' && value.prototype instanceof Error) {
        if (!classes.has(value as ErrorClass)) {
          classes.set(value as ErrorClass, key);
        }
      }
    }
  }
  return classes;
}

/** Problems with the `name` of an instance of `C`, and of a subclass's. */
function instanceProblems(C: ErrorClass, key: string, when: string): string[] {
  const args = ARGS[key] ?? Array(Math.max(C.length, 1)).fill(ANY);
  try {
    const problems: string[] = [];
    const own = new C(...args).name;
    if (own !== key) {
      problems.push(`${key}: ${when}an instance is named ${own}`);
    }
    const sub = new (class Sub extends C {})(...args).name;
    if (sub !== 'Sub') {
      problems.push(`${key}: ${when}a subclass is named ${sub}`);
    }
    return problems;
  } catch (e) {
    return [`${key}: cannot build one (${e}); add it to ARGS`];
  }
}

/**
 * Bundle `files` into one module, load it, and check every error class they
 * export: how many there were, and a line for each problem.
 */
export async function checkErrorNames(
  files: string[],
): Promise<{ checked: number; problems: string[] }> {
  const dir = await Deno.makeTempDir();
  try {
    const base = `file://${Deno.cwd()}/`;
    await Deno.writeTextFile(
      `${dir}/entry.ts`,
      files.map((f, i) => `export * as m${i} from '${new URL(f, base)}';\n`)
        .join(''),
    );

    const classes = await load(dir, false);
    const problems: string[] = [];
    for (const [C, key] of classes) {
      if (!Object.hasOwn(C, 'errorName')) {
        problems.push(`${key}: declares no errorName of its own`);
      } else if (C.errorName !== key) {
        problems.push(`${key}: declares errorName '${C.errorName}'`);
      }
      const exempt = key in RENAMED_IN_BUNDLES;
      if (C.name !== key && !exempt) {
        problems.push(`${key}: the bundle renames the class to ${C.name}`);
      }
      if (C.name === key && exempt) {
        problems.push(
          `${key}: keeps its name now; drop it from RENAMED_IN_BUNDLES`,
        );
      }
      problems.push(...instanceProblems(C, key, ''));
    }

    // Minifying renames every class, so a name taken from the class itself,
    // such as `this.name = new.target.name`, no longer matches here.
    const failed = new Set(problems.map((p) => p.slice(0, p.indexOf(':'))));
    for (const [C, key] of await load(dir, true)) {
      if (!failed.has(key)) {
        problems.push(...instanceProblems(C, key, 'minified, '));
      }
    }
    return { checked: classes.size, problems };
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

/** The file of every `exports` entry of every workspace package. */
async function exportFiles(): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir('packages')) {
    let config: { exports?: Record<string, string> };
    try {
      config = JSON.parse(
        await Deno.readTextFile(`packages/${entry.name}/deno.json`),
      );
    } catch {
      continue; // not a published package
    }
    for (const file of Object.values(config.exports ?? {})) {
      files.push(`packages/${entry.name}/${file.replace(/^\.\//, '')}`);
    }
  }
  return files.sort();
}

if (import.meta.main) {
  const { checked, problems } = await checkErrorNames(await exportFiles());
  if (checked === 0) problems.push('no error classes found');
  if (problems.length > 0) {
    console.error(
      `${problems.length} error-name problems. Each error class declares ` +
        `\`static override readonly errorName: string = '<Name>';\` and ` +
        `nothing else sets its name (see CONVENTIONS.md):`,
    );
    for (const p of problems) console.error(`  ${p}`);
    Deno.exit(1);
  }
  console.log(`Error names OK: ${checked} error classes keep their names.`);
}
