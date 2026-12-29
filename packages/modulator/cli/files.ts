/**
 * @fileoverview What `init`, `add` and `upgrade` share: names, writing files
 * and the AI guide.
 * @module
 */
import { makeDir, writeTextFile } from '@tundralibs/compat/file';
import { dirname, join } from '@tundralibs/compat/path';
import { ensureSection } from './markdown.ts';
import {
  agentGuide,
  AGENTS_BODY,
  CLAUDE_BODY,
  COPILOT_BODY,
} from './templates.ts';

/**
 * A project or app name: one directory, and safe as it is in the YAML, JSON
 * and TypeScript it is put into.
 */
export const isName = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._-]*$/i.test(value);

/** Write `files` below `root`, making the directories they need. */
export async function writeFiles(
  root: string,
  files: Readonly<Record<string, string>>,
): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await makeDir(dirname(full), { recursive: true });
    await writeTextFile(full, content);
  }
}

/** Write `modulator.agent.md` and refresh the sections that point to it. */
export async function writeAgentDocs(
  root: string,
  version: string | null,
): Promise<void> {
  await writeFiles(root, { 'modulator.agent.md': agentGuide(version) });
  await ensureSection(join(root, 'AGENTS.md'), AGENTS_BODY);
  await ensureSection(join(root, 'CLAUDE.md'), CLAUDE_BODY);
  await makeDir(join(root, '.github'), { recursive: true });
  await ensureSection(
    join(root, '.github/copilot-instructions.md'),
    COPILOT_BODY,
  );
}
