/**
 * @fileoverview Tests for {@link loadUiKit}: a failed fetch, a non-200 and
 * a hash mismatch all stop with the network-access message; matching
 * files load; the pins name 0.40.0 on jsDelivr.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { loadUiKit, UI_KIT_FILES, UI_KIT_VERSION } from './uiKit.ts';
import { FAKE_BODIES, fakeFetch, fakePins } from './test-fixtures/fakeKit.ts';

const MESSAGE = 'the designer needs network access to load the UI kit';

describe('loadUiKit', () => {
  it('pins ui.css, ui.js and icons.svg of 0.40.0 on jsDelivr by sha384', () => {
    asserts.assertEquals(UI_KIT_VERSION, '0.40.0');
    asserts.assertEquals(UI_KIT_FILES.map((f) => f.file), [
      'ui.css',
      'ui.js',
      'icons.svg',
    ]);
    for (const f of UI_KIT_FILES) {
      asserts.assertEquals(
        f.url,
        `https://cdn.jsdelivr.net/npm/@tundralibs/ui@0.40.0/dist/${f.file}`,
      );
      asserts.assertMatch(f.integrity, /^sha384-[A-Za-z0-9+/]{64}$/);
    }
  });

  it('loads files that match their pins, with their content types', async () => {
    const requested: string[] = [];
    const kit = await loadUiKit(fakeFetch(requested), await fakePins());
    asserts.assertEquals(requested, UI_KIT_FILES.map((f) => f.url));
    asserts.assertEquals(
      new TextDecoder().decode(kit.get('ui.js')!.body),
      FAKE_BODIES['ui.js'],
    );
    asserts.assertEquals(kit.get('icons.svg')!.contentType, 'image/svg+xml');
  });

  it('stops on a file that does not match its pin', async () => {
    // The real pins against the fake bodies: every hash differs.
    const err = await asserts.assertRejects(() => loadUiKit(fakeFetch()));
    asserts.assertStringIncludes((err as Error).message, MESSAGE);
    asserts.assertStringIncludes(
      (err as Error).message,
      'does not match its pinned hash',
    );
  });

  it('stops when a fetch fails or answers other than 200', async () => {
    const offline = await asserts.assertRejects(() =>
      loadUiKit(() => Promise.reject(new TypeError('network down')))
    );
    asserts.assertStringIncludes((offline as Error).message, MESSAGE);
    asserts.assertStringIncludes((offline as Error).message, 'network down');
    const missing = await asserts.assertRejects(() =>
      loadUiKit(() => Promise.resolve(new Response('gone', { status: 404 })))
    );
    asserts.assertStringIncludes((missing as Error).message, 'HTTP 404');
  });
});
