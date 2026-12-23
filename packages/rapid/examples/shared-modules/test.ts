/**
 * Run the demo's tests on Deno. The repository's Deno configuration leaves
 * `examples/` out of `deno test`, so this points it at a file that imports
 * them.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/test.ts
 * ```
 *
 * Bun and Node need no help: see the README.
 *
 * @module
 */

import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  makeTempDir,
  readDir,
  remove,
  writeTextFile,
} from '@tundralibs/compat/file';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const dir = await makeTempDir({ prefix: 'shared-modules-tests-' });
const imports: string[] = [];
for await (const { name } of readDir(here('tests'))) {
  if (name.endsWith('.test.ts')) {
    imports.push(
      `import ${
        JSON.stringify(new URL(`tests/${name}`, import.meta.url).href)
      };`,
    );
  }
}
await writeTextFile(`${dir}/all.test.ts`, imports.sort().join('\n'));
const { status } = spawnSync(process.execPath, [
  'test',
  '-A',
  '--config',
  here('../../../../deno.json'),
  `${dir}/all.test.ts`,
], { stdio: 'inherit' });
await remove(dir);
process.exitCode = status ?? 1;
