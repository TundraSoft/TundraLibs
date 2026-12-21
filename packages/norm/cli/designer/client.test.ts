/**
 * @fileoverview The page's DOM modules load on every runtime: importing
 * them parses them and touches no DOM (app.js starts only where a
 * `document` exists).
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';

describe('client modules', () => {
  it('parse and import without a DOM', async () => {
    const app = await import('./client/app.js');
    const kit = await import('./client/kit.js');
    const editor = await import('./client/editor.js');
    const diagram = await import('./client/diagram.js');
    asserts.assertEquals(typeof app.start, 'function');
    asserts.assertEquals(typeof kit.select, 'function');
    asserts.assertEquals(typeof editor.renderEditor, 'function');
    asserts.assertEquals(typeof diagram.renderDiagram, 'function');
  });
});
