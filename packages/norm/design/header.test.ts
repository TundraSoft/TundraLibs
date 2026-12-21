/**
 * @fileoverview Tests for {@link generatedState}: what decides whether
 * `norm generate` may replace a file.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { generatedState, withGeneratedHeader } from './header.ts';

const FILE = withGeneratedHeader("export const a = 'a';\n");

describe('norm.design header', () => {
  it('tells an untouched file from an edited one and one without the header', () => {
    asserts.assertEquals(generatedState(FILE), 'generated');
    asserts.assertEquals(generatedState(FILE.replace("'a'", "'b'")), 'edited');
    asserts.assertEquals(generatedState("export const a = 'a';\n"), 'foreign');
    asserts.assertEquals(generatedState(''), 'foreign');
  });

  it('needs the hash line under the header lines', () => {
    const lines = FILE.split('\n');
    lines[2] = '// norm-generate-hash: not-a-hash';
    asserts.assertEquals(generatedState(lines.join('\n')), 'foreign');
    asserts.assertEquals(
      generatedState(lines.slice(0, 2).join('\n')),
      'foreign',
    );
  });

  it('reads a file checked out with CRLF line endings as untouched', () => {
    asserts.assertEquals(
      generatedState(FILE.replace(/\n/g, '\r\n')),
      'generated',
    );
  });
});
