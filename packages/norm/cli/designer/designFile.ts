/**
 * @fileoverview The one file the designer reads and writes: its current
 * bytes with an etag, and an atomic, pretty-printed write.
 * @module
 */
import {
  deleteFile,
  FileNotFound,
  moveFile,
  readFile,
  writeTextFile,
} from '@tundralibs/compat/file';
import { basename, dirname, join } from '@tundralibs/compat/path';
import { digest } from '@tundralibs/crypt/digest';
import { secretGenerator } from '@tundralibs/crypt/generators';

/** The etag of a design file that does not exist yet. */
export const MISSING_ETAG = 'missing';

/** The design file as it is on disk: `text` is `undefined` when absent. */
export type DesignFileState = {
  readonly text: string | undefined;
  readonly etag: string;
};

/** The etag of a file's bytes: their SHA-256, hex. */
export const etagOf = (bytes: Uint8Array): Promise<string> =>
  digest(bytes, { algorithm: 'SHA-256' });

/**
 * Read the design file.
 *
 * @throws Whatever the compat file layer throws for a file that exists
 *   and cannot be read.
 */
export async function readDesignFile(path: string): Promise<DesignFileState> {
  let bytes: Uint8Array;
  try {
    bytes = await readFile(path);
  } catch (e) {
    if (e instanceof FileNotFound) {
      return { text: undefined, etag: MISSING_ETAG };
    }
    throw e;
  }
  return { text: new TextDecoder().decode(bytes), etag: await etagOf(bytes) };
}

/** `design` as the file holds it: two-space indent, trailing newline. */
export const designText = (design: unknown): string =>
  `${JSON.stringify(design, null, 2)}\n`;

/**
 * Write `design` to `path` atomically: a temporary file in the same
 * directory, then a rename over the target.
 *
 * @returns The etag of what was written.
 * @throws Whatever the compat file layer throws when the write or the
 *   rename fails; the temporary file is removed first.
 */
export async function writeDesignFile(
  path: string,
  design: unknown,
): Promise<string> {
  const text = designText(design);
  const temp = join(
    dirname(path),
    `.${basename(path)}.${secretGenerator(6)}.tmp`,
  );
  try {
    await writeTextFile(temp, text);
    await moveFile(temp, path);
  } catch (e) {
    await deleteFile(temp).catch(() => {});
    throw e;
  }
  return etagOf(new TextEncoder().encode(text));
}
