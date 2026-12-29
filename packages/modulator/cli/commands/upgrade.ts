/**
 * @fileoverview `modulator upgrade [--dir .]` — bump `@tundralibs/*` versions
 * in `deno.json` and `package.json` and refresh `modulator.agent.md` plus its
 * delimited pointers in `AGENTS.md`, `CLAUDE.md`, and
 * `.github/copilot-instructions.md`.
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

const DENO_DEP = /(@tundralibs\/([a-z-]+)@\^?)(\d+\.\d+\.\d+)/g;
const NPM_DEP = /(@jsr\/tundralibs__([a-z-]+)@\^?)(\d+\.\d+\.\d+)/g;
const MODULATOR_DEP =
  /jsr:@tundralibs\/modulator\b|@jsr\/tundralibs__modulator\b/;

async function dependsOnModulator(dir: string): Promise<boolean> {
  for (const file of [`${dir}/deno.json`, `${dir}/package.json`]) {
    if (
      await pathExists(file) && MODULATOR_DEP.test(await readTextFile(file))
    ) {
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
  let after = before;
  for (const m of before.matchAll(re)) {
    const pkg = m[2]!;
    if (!cache.has(pkg)) cache.set(pkg, await resolveVersion(pkg));
    const latest = cache.get(pkg);
    if (latest && latest !== m[3]) {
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
  log: (line: string) => void = console.log,
): Promise<number> {
  if (!(await dependsOnModulator(dir))) {
    console.error(
      `✗ '${dir}' is not a modulator project: neither deno.json nor package.json depends on @tundralibs/modulator`,
    );
    return 1;
  }

  const cache = new Map<string, string | null>();
  const changes = [
    ...await bump(`${dir}/deno.json`, DENO_DEP, cache, resolveVersion),
    ...await bump(`${dir}/package.json`, NPM_DEP, cache, resolveVersion),
  ];

  const [hasNorm, hasRapid, hasWorker, modulatorVersion] = await Promise.all([
    pathExists(`${dir}/core/norm.design.json`),
    pathExists(`${dir}/apps/_shared/createApp.ts`),
    pathExists(`${dir}/apps/worker/main.ts`),
    cache.has('modulator')
      ? Promise.resolve(cache.get('modulator') ?? null)
      : resolveVersion('modulator'),
  ]);

  const { files, agents, claude } = agentDocs(modulatorVersion, {
    norm: hasNorm,
    rapid: hasRapid,
    worker: hasWorker,
  });
  for (const [rel, content] of Object.entries(files)) {
    await writeTextFile(`${dir}/${rel}`, content);
  }
  await ensureSection(`${dir}/AGENTS.md`, agents);
  await ensureSection(`${dir}/CLAUDE.md`, claude);
  await makeDir(`${dir}/.github`, { recursive: true });
  await ensureSection(`${dir}/.github/copilot-instructions.md`, COPILOT_BODY);

  if (changes.length === 0) {
    log('✓ already up to date');
  } else {
    for (const c of [...new Set(changes)]) log(`↑ ${c}`);
  }
  return 0;
}
