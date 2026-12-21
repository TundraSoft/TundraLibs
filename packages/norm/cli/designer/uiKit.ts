/**
 * @fileoverview The `@tundralibs/ui` files the designer page loads: the
 * pinned version, where each comes from, its sha384 hash, and the loader
 * that fetches and verifies them once at startup. norm never imports the
 * kit's TypeScript: the kit depends on rapid, which depends on norm.
 * @module
 */
import { digest } from '@tundralibs/crypt/digest';

/** The kit version the page is written against. */
export const UI_KIT_VERSION = '0.40.0';

/** One kit file: its name under `/ui/`, its pinned URL and hash. */
export type UiKitFile = {
  readonly file: string;
  readonly url: string;
  readonly integrity: string;
  readonly contentType: string;
};

const CDN =
  `https://cdn.jsdelivr.net/npm/@tundralibs/ui@${UI_KIT_VERSION}/dist`;

/** The three files, hashed from the published jsDelivr copies. */
export const UI_KIT_FILES: readonly UiKitFile[] = [
  {
    file: 'ui.css',
    url: `${CDN}/ui.css`,
    integrity:
      'sha384-nxyH3ie+QqatOJU8d6UsiG0diV8+CFKCaQmOY550Ozf7eeQ1sC4IjFOZUIq/5kLA',
    contentType: 'text/css; charset=utf-8',
  },
  {
    file: 'ui.js',
    url: `${CDN}/ui.js`,
    integrity:
      'sha384-11O7FOt8qhdVNii7loNVbFdtN63Gj/u0uasSl6sUJZJvwprDFasMJDolcRB7lFTU',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    file: 'icons.svg',
    url: `${CDN}/icons.svg`,
    integrity:
      'sha384-nbEcxaYEgIuHqaTmtm9MDRy2e+xVqAILzXbI1uxlTfXIJvbWrM959rw9nWM+LxrG',
    contentType: 'image/svg+xml',
  },
];

/** A loaded kit file, kept in memory for the life of the server. */
export type LoadedUiKitFile = {
  readonly body: Uint8Array;
  readonly contentType: string;
};

/** The fetch the loader calls; injectable so tests need no network. */
export type FetchLike = (url: string) => Promise<Response>;

/**
 * Fetch every kit file and check it against its pinned hash. `files`
 * replaces the pins in tests, which have no network to fetch the real
 * files from.
 *
 * @returns The files by name (`ui.css`, `ui.js`, `icons.svg`).
 * @throws {Error} When a fetch fails, answers other than 200, or a file's
 *   sha384 differs from the pinned one. The message says the designer
 *   needs network access to load the UI kit.
 */
export async function loadUiKit(
  fetchFn: FetchLike = (url) => fetch(url),
  files: readonly UiKitFile[] = UI_KIT_FILES,
): Promise<Map<string, LoadedUiKitFile>> {
  const loaded = new Map<string, LoadedUiKitFile>();
  for (const f of files) {
    let body: Uint8Array;
    try {
      const res = await fetchFn(f.url);
      if (res.status !== 200) {
        await res.body?.cancel();
        throw new Error(`HTTP ${res.status}`);
      }
      body = new Uint8Array(await res.arrayBuffer());
    } catch (e) {
      throw new Error(
        `the designer needs network access to load the UI kit: could not ` +
          `fetch ${f.url} (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    const hash = `sha384-${await digest(body, {
      algorithm: 'SHA-384',
      encoding: 'base64',
    })}`;
    if (hash !== f.integrity) {
      throw new Error(
        `the designer needs network access to load the UI kit: ${f.url} ` +
          `does not match its pinned hash (got ${hash})`,
      );
    }
    loaded.set(f.file, { body, contentType: f.contentType });
  }
  return loaded;
}
