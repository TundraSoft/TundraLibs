/**
 * @fileoverview Tests for the design file layer: a missing file, etags
 * that follow the bytes, a failed write that leaves no temp file, the
 * launch path resolved through a symlink, a read-only file, kept
 * permission bits, and bytes that are not UTF-8.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { chmodSync, lstatSync, symlinkSync } from 'node:fs'; // cross-runtime; compat has none of these
import {
  makeDir,
  makeTempDir,
  readDir,
  readTextFile,
  removeDir,
  stat,
  writeFile,
  writeTextFile,
} from '@tundralibs/compat/file';
import {
  MISSING_ETAG,
  readDesignFile,
  resolveDesignPath,
  writeDesignFile,
} from './designFile.ts';

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await makeTempDir({ prefix: 'norm-design-file-' });
  try {
    await fn(dir);
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

const names = async (dir: string): Promise<string[]> => {
  const out: string[] = [];
  for await (const e of readDir(dir)) out.push(e.name);
  return out.sort((a, b) => a.localeCompare(b));
};

describe('design file', () => {
  it('reads a missing file as no text with the missing etag', async () => {
    await withDir(async (dir) => {
      asserts.assertEquals(await readDesignFile(`${dir}/none.json`), {
        text: undefined,
        etag: MISSING_ETAG,
      });
    });
  });

  it('writes two-space JSON with a trailing newline; the etag follows the bytes', async () => {
    await withDir(async (dir) => {
      const path = `${dir}/d.json`;
      const first = await writeDesignFile(path, { a: [1] });
      asserts.assertEquals(
        await readTextFile(path),
        '{\n  "a": [\n    1\n  ]\n}\n',
      );
      asserts.assertEquals((await readDesignFile(path)).etag, first);
      const second = await writeDesignFile(path, { a: [2] });
      asserts.assertNotEquals(second, first);
      asserts.assertEquals(await names(dir), ['d.json']);
    });
  });

  it('removes its temp file when the rename fails', async () => {
    await withDir(async (dir) => {
      const path = `${dir}/taken`;
      await makeDir(`${path}/inside`, { recursive: true });
      await asserts.assertRejects(() => writeDesignFile(path, { a: 1 }));
      asserts.assertEquals(await names(dir), ['taken']);
    });
  });

  it('names no temp file when a save fails', async () => {
    await withDir(async (dir) => {
      const path = `${dir}/gone/d.json`;
      const error = await asserts.assertRejects(() =>
        writeDesignFile(path, { a: 1 })
      );
      asserts.assertStringIncludes(
        (error as Error).message,
        'no longer exists',
      );
      asserts.assert(!(error as Error).message.includes('.tmp'));
    });
  });

  it('refuses a launch path whose folder does not exist, creating nothing', async () => {
    await withDir(async (dir) => {
      await asserts.assertRejects(
        () => resolveDesignPath(`${dir}/missing/deeper/n.json`),
        Error,
        `the folder ${dir}/missing/deeper does not exist`,
      );
      asserts.assertEquals(await names(dir), []);
      const real = await resolveDesignPath(`${dir}/n.json`);
      asserts.assert(real.endsWith('/n.json'));
    });
  });

  it({
    name:
      'follows a symlinked launch path, so a save writes the target and keeps the link',
    windows: false,
    fn: async () => {
      await withDir(async (dir) => {
        await makeDir(`${dir}/real`);
        await writeTextFile(`${dir}/real/d.json`, '{}\n');
        symlinkSync(`${dir}/real/d.json`, `${dir}/link.json`);
        const path = await resolveDesignPath(`${dir}/link.json`);
        await writeDesignFile(path, { a: 1 });
        asserts.assertEquals(
          await readTextFile(`${dir}/real/d.json`),
          '{\n  "a": 1\n}\n',
        );
        asserts.assertEquals(
          await readTextFile(`${dir}/link.json`),
          '{\n  "a": 1\n}\n',
        );
        asserts.assert(lstatSync(`${dir}/link.json`).isSymbolicLink());
        asserts.assertEquals(await names(`${dir}/real`), ['d.json']);
      });
    },
  });

  it({
    name: 'refuses to save over a read-only file and changes nothing',
    windows: false,
    fn: async () => {
      await withDir(async (dir) => {
        const path = `${dir}/d.json`;
        await writeTextFile(path, '{}\n');
        chmodSync(path, 0o444);
        const error = await asserts.assertRejects(() =>
          writeDesignFile(path, { a: 1 })
        );
        asserts.assertStringIncludes(
          (error as Error).message,
          'permission denied',
        );
        asserts.assertEquals(await readTextFile(path), '{}\n');
        asserts.assertEquals(await names(dir), ['d.json']);
        chmodSync(path, 0o644);
      });
    },
  });

  it({
    name: 'keeps the permission bits of the file it replaces',
    windows: false,
    fn: async () => {
      await withDir(async (dir) => {
        const path = `${dir}/d.json`;
        await writeTextFile(path, '{}\n');
        chmodSync(path, 0o600);
        await writeDesignFile(path, { a: 1 });
        asserts.assertEquals((await stat(path)).mode! & 0o777, 0o600);
      });
    },
  });

  it('flags bytes that are not UTF-8 instead of replacing them silently', async () => {
    await withDir(async (dir) => {
      const path = `${dir}/d.json`;
      await writeFile(path, new Uint8Array([0x7b, 0xff, 0x7d]));
      const file = await readDesignFile(path);
      asserts.assertEquals(file.utf8, false);
      asserts.assertEquals(file.text, '{\uFFFD}');
      asserts.assertEquals(
        (await readDesignFile(`${dir}/none`)).utf8,
        undefined,
      );
    });
  });
});
