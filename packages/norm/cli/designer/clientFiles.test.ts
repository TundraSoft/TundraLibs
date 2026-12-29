/**
 * @fileoverview The drift guard for clientFiles.ts: the embedded copy must
 * hold exactly the files under client/, byte for byte. When it fails, run
 * `deno task norm:designer:embed`.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { fromFileUrl, readDir, readTextFile } from '@tundralibs/compat/file';
import { CLIENT_FILES } from './clientFiles.ts';

const CLIENT = fromFileUrl(new URL('./client/', import.meta.url));

describe('CLIENT_FILES', () => {
  it('matches the files under client/ (run deno task norm:designer:embed when not)', async () => {
    const names: string[] = [];
    for await (const e of readDir(CLIENT)) if (e.isFile) names.push(e.name);
    asserts.assertEquals(
      Object.keys(CLIENT_FILES).sort((a, b) => a.localeCompare(b)),
      names.sort((a, b) => a.localeCompare(b)),
    );
    for (const name of names) {
      asserts.assertEquals(
        CLIENT_FILES[name],
        await readTextFile(`${CLIENT}/${name}`),
        `${name} differs from its embedded copy`,
      );
    }
  });

  it('holds the page, its stylesheet and its modules', () => {
    for (
      const name of [
        'index.html',
        'app.css',
        'app.js',
        'model.js',
        'kit.js',
        'editor.js',
        'diagram.js',
        'layout.js',
        'history.js',
        'jsonText.js',
      ]
    ) {
      asserts.assert(Object.hasOwn(CLIENT_FILES, name), name);
    }
  });
});
