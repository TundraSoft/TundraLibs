/**
 * @fileoverview Merge modulator's guide pointers into `AGENTS.md`, `CLAUDE.md`,
 * and `.github/copilot-instructions.md` using a delimited block so re-running
 * `init` or `upgrade` refreshes only what modulator generated.
 * @module
 */
import {
  pathExists,
  readTextFile,
  writeTextFile,
} from '@tundralibs/compat/file';

const START = '<!-- modulator:start -->';
const END = '<!-- modulator:end -->';

const wrap = (body: string): string => `${START}\n\n${body.trim()}\n\n${END}\n`;

const BLOCK = new RegExp(String.raw`${START}[\s\S]*?${END}\n?`);

/**
 * Write or update the delimited modulator section in `path`, leaving all user
 * content outside the markers untouched.
 */
export async function ensureSection(
  path: string,
  body: string,
): Promise<'created' | 'updated' | 'appended' | 'unchanged'> {
  const section = wrap(body);
  if (!(await pathExists(path))) {
    await writeTextFile(path, section);
    return 'created';
  }

  const existing = await readTextFile(path);
  const match = BLOCK.exec(existing);
  if (match !== null) {
    if (match[0] === section) return 'unchanged';
    await writeTextFile(path, existing.replace(BLOCK, section));
    return 'updated';
  }

  const sep = existing.endsWith('\n\n')
    ? ''
    : existing.endsWith('\n')
    ? '\n'
    : '\n\n';
  await writeTextFile(path, `${existing}${sep}${section}`);
  return 'appended';
}
