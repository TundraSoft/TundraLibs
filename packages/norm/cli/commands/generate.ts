/**
 * @fileoverview `norm generate <design.json> [--out ./models] [--force]` —
 * turn a design file into norm model files. The design is read, checked
 * against norm, and only then written; any error writes nothing.
 * @module
 */
import {
  makeDir,
  pathExists,
  readDir,
  readTextFile,
  writeTextFile,
} from '@tundralibs/compat/file';
import { join } from '@tundralibs/compat/path';
import type { ParsedArgs } from '@tundralibs/compat/cli';
import {
  checkDesign,
  type DesignIssue,
  generatedState,
  generateModels,
  parseDesign,
} from '../../design/mod.ts';

const DEFAULT_OUT = './models';

const formatIssue = (i: DesignIssue): string =>
  `${i.severity === 'error' ? '✗' : '!'} ${
    i.path || '(design)'
  }: ${i.message}` +
  (i.code !== undefined ? ` [${i.code}]` : '');

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * The `generate` command. Returns the process exit code: 1 when the design
 * cannot be read or holds an error, 0 otherwise.
 *
 * A file already in the output directory is replaced only when it is
 * untouched generator output (its header hash matches its body); any
 * other file is kept and reported, unless `--force`. Nothing is deleted:
 * generated files for entities the design no longer holds are listed.
 *
 * `log` and `logError` print the result, after every write; tests pass
 * no-ops. Node 22's test runner corrupts its reporter channel when console
 * output and async file writes interleave in one process.
 */
export async function generateCommand(
  args: ParsedArgs,
  log: (message: string) => void = console.log,
  logError: (message: string) => void = console.error,
): Promise<number> {
  // `--force design.json` parses as force: 'design.json'.
  let designPath = args._[0] as string | undefined;
  if (designPath === undefined && typeof args.force === 'string') {
    designPath = args.force;
  }
  const force = args.force !== undefined && args.force !== false;
  const out = String(args.out ?? DEFAULT_OUT);
  if (designPath === undefined) {
    logError('✗ usage: norm generate <design.json> [--out ./models] [--force]');
    return 1;
  }
  designPath = String(designPath);

  let input: unknown;
  try {
    input = JSON.parse(await readTextFile(designPath));
  } catch (e) {
    logError(`✗ could not read ${designPath}: ${messageOf(e)}`);
    return 1;
  }
  const parsed = parseDesign(input);
  const issues = parsed.design === undefined
    ? parsed.issues
    : [...parsed.issues, ...checkDesign(parsed.design)];
  if (
    parsed.design === undefined || issues.some((i) => i.severity === 'error')
  ) {
    logError(`✗ ${designPath} has problems; nothing was written`);
    for (const i of issues) logError(formatIssue(i));
    return 1;
  }

  const { files, notes } = generateModels(parsed.design);
  const written: string[] = [];
  const kept: string[] = [];
  const stale: string[] = [];
  try {
    await makeDir(out, { recursive: true });
    for (const [name, text] of Object.entries(files)) {
      const path = join(out, name);
      if (await pathExists(path)) {
        const existing = await readTextFile(path);
        if (existing === text) continue;
        if (!force && generatedState(existing) !== 'generated') {
          kept.push(name);
          continue;
        }
      }
      await writeTextFile(path, text);
      written.push(name);
    }
    for await (const entry of readDir(out, { exts: ['.ts'] })) {
      if (!entry.isFile || entry.name in files) continue;
      if (generatedState(await readTextFile(entry.path)) !== 'foreign') {
        stale.push(entry.name);
      }
    }
  } catch (e) {
    logError(`✗ could not write ${out}: ${messageOf(e)}`);
    return 1;
  }

  for (const i of issues) log(formatIssue(i));
  log(
    `✓ ${written.length} file${written.length === 1 ? '' : 's'} written to ` +
      `${out}${written.length > 0 ? `: ${written.join(', ')}` : ''}`,
  );
  if (kept.length > 0) {
    log(
      `! kept ${kept.join(', ')}: changed by hand since generated; ` +
        `run with --force to replace`,
    );
  }
  if (stale.length > 0) {
    log(
      `! ${stale.sort().join(', ')}: generated for an entity the design no ` +
        `longer holds; not deleted`,
    );
  }
  for (const note of notes) log(`- ${note}`);
  return 0;
}
