/**
 * Files in a folder, handed out by `apps/storage` under signed addresses. It
 * stands in for an object store such as S3.
 *
 * @module
 */

import { makeDir, readFileStream, writeFile } from '@tundralibs/compat/file';
import { bytesOf } from '@tundralibs/modulator';
import { hmacSign, hmacVerify } from './hmac.ts';
import type { FileStore } from './ports.ts';

export const STORAGE_PORT = 47535;
/** A demo value, like every secret in this folder. */
const SECRET = 'demo-storage-secret';

export const fileStore = (dir: string): FileStore => ({
  put: async (key, body) => {
    await makeDir(dir, { recursive: true });
    await writeFile(`${dir}/${key}`, await bytesOf(body));
  },
  get: async (key) => await readFileStream(`${dir}/${key}`),
  link: async (key, expiresAt) => {
    const until = expiresAt.getTime();
    const sig = await hmacSign(SECRET, `${key} ${until}`);
    return `http://localhost:${STORAGE_PORT}/${key}?until=${until}&sig=${sig}`;
  },
});

/** Whether a link of {@link fileStore} is genuine and still good. */
export const linkHolds = async (
  key: string,
  until: string,
  sig: string,
): Promise<boolean> =>
  Number(until) > Date.now() &&
  await hmacVerify(SECRET, `${key} ${until}`, sig);
