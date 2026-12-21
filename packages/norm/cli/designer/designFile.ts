/**
 * @fileoverview The one file the designer reads and writes: where it
 * really is, its current bytes with an etag, and an atomic,
 * pretty-printed write that keeps its permission bits.
 * @module
 */
import {
  deleteFile,
  FileAccessDenied,
  FileNotFound,
  isDirectory,
  moveFile,
  openFile,
  readFile,
  realPath,
  stat,
  writeTextFile,
} from '@tundralibs/compat/file';
import { basename, dirname, join } from '@tundralibs/compat/path';
import { digest } from '@tundralibs/crypt/digest';
import { secretGenerator } from '@tundralibs/crypt/generators';

/** The etag of a design file that does not exist yet. */
export const MISSING_ETAG = 'missing';

/**
 * The design file as it is on disk: `text` is `undefined` when absent.
 * `utf8` is `false` when the bytes are not valid UTF-8; `text` then holds
 * them decoded with U+FFFD for each bad sequence.
 */
export type DesignFileState = {
  readonly text: string | undefined;
  readonly etag: string;
  readonly utf8?: false;
};

/** The etag of a file's bytes: their SHA-256, hex. */
export const etagOf = (bytes: Uint8Array): Promise<string> =>
  digest(bytes, { algorithm: 'SHA-256' });

/**
 * The real path of the design file at `path`, symlinks followed, for a
 * file that may not exist yet.
 *
 * @throws {Error} When the folder it would live in does not exist or is
 *   not a folder; nothing is created.
 */
export async function resolveDesignPath(path: string): Promise<string> {
  try {
    return await realPath(path);
  } catch (e) {
    if (!(e instanceof FileNotFound)) throw e;
  }
  const folder = dirname(path);
  if (!(await isDirectory(folder))) {
    throw new Error(`the folder ${folder} does not exist`);
  }
  return join(await realPath(folder), basename(path));
}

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
  const etag = await etagOf(bytes);
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      etag,
    };
  } catch {
    return { text: new TextDecoder().decode(bytes), etag, utf8: false };
  }
}

/** `design` as the file holds it: two-space indent, trailing newline. */
export const designText = (design: unknown): string =>
  `${JSON.stringify(design, null, 2)}\n`;

/** Why a save failed, without the temporary file's name. */
function saveFailure(path: string, e: unknown): Error {
  const reason = e instanceof FileAccessDenied
    ? 'permission denied'
    : e instanceof FileNotFound
    ? `the folder ${dirname(path)} no longer exists`
    : 'the write failed';
  return new Error(`cannot save ${path}: ${reason}`, { cause: e });
}

/**
 * Write `design` to `path` atomically: a temporary file in the same
 * directory, then a rename over the target. An existing file must be
 * writable, and its permission bits are given to the new file (the
 * process umask still applies to them).
 *
 * @returns The etag of what was written.
 * @throws {Error} When the file cannot be written; the file is left as it
 *   was and the temporary file is removed.
 */
export async function writeDesignFile(
  path: string,
  design: unknown,
): Promise<string> {
  const text = designText(design);
  let mode: number | undefined;
  try {
    mode = (await stat(path)).mode ?? undefined;
    // Opening for write without truncating proves the user may write it.
    (await openFile(path, { write: true })).close();
  } catch (e) {
    if (!(e instanceof FileNotFound)) throw saveFailure(path, e);
  }
  const temp = join(
    dirname(path),
    `.${basename(path)}.${secretGenerator(6)}.tmp`,
  );
  try {
    await writeTextFile(
      temp,
      text,
      mode === undefined ? {} : { mode: mode & 0o777 },
    );
    await moveFile(temp, path);
  } catch (e) {
    await deleteFile(temp).catch(() => {});
    throw saveFailure(path, e);
  }
  return etagOf(new TextEncoder().encode(text));
}
