/**
 * @fileoverview Tests for {@link run} — the CLI's arg-parsing dispatcher.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import {
  makeTempDir,
  pathExists,
  readDir,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { isDeno } from '@tundralibs/compat/runtime';
import { run } from './mod.ts';

const withTempDir = async (
  fn: (dir: string) => Promise<void>,
): Promise<void> => {
  const dir = await makeTempDir({ prefix: 'norm-cli-dispatch-' });
  try {
    await fn(dir);
  } finally {
    await removeDir(dir, { recursive: true });
  }
};

/** Run the CLI as typed: `run` reads and parses the runtime's own argv. */
async function norm(...tokens: string[]) {
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  const [host, key, value] = isDeno
    ? [g.Deno, 'args', tokens]
    : [g.process, 'argv', ['node', 'norm', ...tokens]];
  const real = Object.getOwnPropertyDescriptor(host, key)!;
  const { log, error } = console;
  const lines: string[] = [];
  console.log = console.error = (line: unknown) =>
    void lines.push(String(line));
  try {
    Object.defineProperty(host, key, { value, configurable: true });
    const running = run();
    Object.defineProperty(host, key, real);
    return { code: await running, out: lines.join('\n') };
  } finally {
    Object.assign(console, { log, error });
  }
}

describe('norm.cli dispatcher', () => {
  it('prints help and exits 0 for a bare/help invocation', async () => {
    asserts.assertEquals(await run({ _: [] }), 0);
    asserts.assertEquals(await run({ _: ['help'] }), 0);
  });

  it('exits 1 for an unknown command', async () => {
    asserts.assertEquals(await run({ _: ['nope'] }), 1);
  });

  it('dispatches upgrade, ping and generate to their commands', async () => {
    await withTempDir(async (dir) => {
      asserts.assertEquals(await run({ _: ['upgrade'], dir }), 0);
      asserts.assertEquals(await run({ _: ['ping', dir] }), 1);
      asserts.assertEquals(
        await run({ _: ['generate', `${dir}/missing.json`] }),
        1,
      );
    });
  });

  it('every command answers --help and -h with its own usage and does nothing else', async () => {
    await withTempDir(async (dir) => {
      // First: it is the one that would write into `dir`.
      const upgrade = await norm('upgrade', '--dir', dir, '--help');
      asserts.assert(upgrade.out.startsWith('norm upgrade'), upgrade.out);
      for await (const e of readDir(dir)) asserts.fail(`wrote ${e.name}`);
      for (const command of ['upgrade', 'ping', 'generate', 'design', 'init']) {
        for (const flag of ['--help', '-h']) {
          const { code, out } = await norm(command, flag);
          asserts.assertEquals(code, 0, `${command} ${flag}`);
          asserts.assert(out.startsWith(`norm ${command}`), out);
        }
      }
    });
  });

  it('a switch never takes the word after it, wherever it stands', async () => {
    await withTempDir(async (dir) => {
      const design = `${dir}/shop.json`;
      const out = `${dir}/models`;
      await writeTextFile(
        design,
        JSON.stringify({
          format: 1,
          name: 'Shop',
          entities: [{
            key: 'Items',
            name: 'items',
            columns: [{ name: 'id', use: 'ulid' }],
            pk: ['id'],
          }],
        }),
      );
      const first = await norm('--force', 'generate', design, '--out', out);
      asserts.assertEquals(first.code, 0, first.out);
      const again = await norm('generate', '--force', design, '--out', out);
      asserts.assertEquals(again.code, 0, again.out);
      asserts.assert(await pathExists(`${out}/Items.ts`));
      asserts.assertStringIncludes(
        (await norm('--help')).out,
        'norm <command>',
      );
    });
  });
});
