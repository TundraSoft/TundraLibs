/**
 * @fileoverview A stand-in for the UI kit in tests: three small files,
 * pins hashed from them, and a fetch that serves them, so no test needs
 * the network.
 * @module
 */
import { digest } from '@tundralibs/crypt/digest';
import { UI_KIT_FILES, type UiKitFile } from '../uiKit.ts';

/** The fake bodies, by file name. */
export const FAKE_BODIES: Readonly<Record<string, string>> = {
  'ui.css': ':root { --color-accent: red; }\n',
  'ui.js': 'globalThis.fakeKit = true;\n',
  'icons.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n',
};

/** The real pins with each hash replaced by the fake body's. */
export async function fakePins(): Promise<UiKitFile[]> {
  return await Promise.all(UI_KIT_FILES.map(async (f) => ({
    ...f,
    integrity: `sha384-${await digest(FAKE_BODIES[f.file]!, {
      algorithm: 'SHA-384',
      encoding: 'base64',
    })}`,
  })));
}

/** A fetch serving the fake bodies at the real URLs; `requested` records
 * each URL asked for. */
export function fakeFetch(requested: string[] = []): (
  url: string,
) => Promise<Response> {
  return (url) => {
    requested.push(url);
    const f = UI_KIT_FILES.find((k) => k.url === url);
    return Promise.resolve(
      f === undefined
        ? new Response('missing', { status: 404 })
        : new Response(FAKE_BODIES[f.file]),
    );
  };
}
