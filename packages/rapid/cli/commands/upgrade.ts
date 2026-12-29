/**
 * @fileoverview `rapid upgrade [--dir .]` — bump every `@tundralibs/*`
 * dependency in `deno.json` and `package.json` to its latest JSR version,
 * and refresh the generated `.agent.md` files + the `AGENTS.md`/`CLAUDE.md`/
 * copilot pointer sections (only what rapid itself generates — a project's
 * own notes elsewhere in those files are never touched). `upgrade` has no
 * `ScaffoldAnswers` (that's `init`-only), so which optional guides to
 * refresh is detected from what's already on disk. A folder whose manifests
 * do not depend on `@tundralibs/rapid` is refused before anything is written.
 * @module
 */
import {
  makeDir,
  pathExists,
  readTextFile,
  writeTextFile,
} from '@tundralibs/compat/file';
import { latestVersion } from '../latestVersion.ts';
import { ensureSection } from '../markdown.ts';
import { agentDocs, COPILOT_BODY } from '../templates.ts';

// Matches a @tundralibs/<pkg> version in either manifest's dep strings:
//   "jsr:@tundralibs/rapid@^1.2.3"  or  "npm:@jsr/tundralibs__rapid@^1.2.3"
const DENO_DEP = /(@tundralibs\/([a-z-]+)@\^?)(\d+\.\d+\.\d+)/g;
const NPM_DEP = /(@jsr\/tundralibs__([a-z-]+)@\^?)(\d+\.\d+\.\d+)/g;

// `init` writes this dependency into both manifests.
const RAPID_DEP = /jsr:@tundralibs\/rapid\b|@jsr\/tundralibs__rapid\b/;

async function dependsOnRapid(dir: string): Promise<boolean> {
  for (const file of [`${dir}/deno.json`, `${dir}/package.json`]) {
    if (await pathExists(file) && RAPID_DEP.test(await readTextFile(file))) {
      return true;
    }
  }
  return false;
}

async function bump(
  file: string,
  re: RegExp,
  cache: Map<string, string | null>,
  resolveVersion: (pkg: string) => Promise<string | null>,
): Promise<string[]> {
  if (!(await pathExists(file))) return [];
  const before = await readTextFile(file);
  const changed: string[] = [];
  const matches = [...before.matchAll(re)];
  let after = before;
  for (const m of matches) {
    const pkg = m[2]!;
    if (!cache.has(pkg)) cache.set(pkg, await resolveVersion(pkg));
    const latest = cache.get(pkg);
    // Never back to an older one: Deno waits a day before it installs a release.
    if (
      latest && latest.localeCompare(m[3]!, undefined, { numeric: true }) > 0
    ) {
      after = after.replace(m[0], `${m[1]}${latest}`);
      changed.push(`${pkg} ${m[3]} → ${latest}`);
    }
  }
  if (after !== before) await writeTextFile(file, after);
  return changed;
}

/** The `upgrade` command. Returns the process exit code. */
export async function upgradeCommand(
  dir = '.',
  resolveVersion: (pkg: string) => Promise<string | null> = latestVersion,
): Promise<number> {
  if (!(await dependsOnRapid(dir))) {
    console.error(
      `✗ '${dir}' is not a rapid project: neither deno.json nor package.json depends on @tundralibs/rapid`,
    );
    return 1;
  }

  const cache = new Map<string, string | null>();
  const changes = [
    ...await bump(`${dir}/deno.json`, DENO_DEP, cache, resolveVersion),
    ...await bump(`${dir}/package.json`, NPM_DEP, cache, resolveVersion),
  ];

  // No answers object here — detect which optional layers this project has
  // from what init already wrote for them.
  const [hasUi, hasNorm, rapidVersion] = await Promise.all([
    pathExists(`${dir}/views/mod.ts`),
    pathExists(`${dir}/configs/Norm.yaml`),
    resolveVersion('rapid'),
  ]);
  const { files, reference, claude } = agentDocs(rapidVersion, {
    ui: hasUi,
    norm: hasNorm,
  });
  for (const [rel, content] of Object.entries(files)) {
    await writeTextFile(`${dir}/${rel}`, content);
  }
  await ensureSection(`${dir}/AGENTS.md`, reference);
  await ensureSection(`${dir}/CLAUDE.md`, claude);
  await makeDir(`${dir}/.github`, { recursive: true });
  await ensureSection(
    `${dir}/.github/copilot-instructions.md`,
    COPILOT_BODY,
  );

  // Logged only after every async write above completes — a console.log()
  // immediately preceding a new async file-write call, repeated across
  // calls in the same process, has been observed to trigger a Node 22
  // `node:test` runner bug that corrupts the test-reporter IPC channel
  // ("Unable to deserialize cloned data due to invalid or unsupported
  // version"); Node 24, Deno, and Bun are unaffected.
  if (changes.length === 0) {
    console.log('✓ already up to date');
  } else {
    for (const c of [...new Set(changes)]) console.log(`↑ ${c}`);
  }
  return 0;
}
