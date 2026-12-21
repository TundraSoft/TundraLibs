/**
 * @fileoverview Tests for the design file layer: a missing file, etags
 * that follow the bytes, and a failed write that leaves no temp file.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import {
  makeDir,
  makeTempDir,
  readDir,
  readTextFile,
  removeDir,
} from '@tundralibs/compat/file';
import { MISSING_ETAG, readDesignFile, writeDesignFile } from './designFile.ts';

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
  return out.sort();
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
});
