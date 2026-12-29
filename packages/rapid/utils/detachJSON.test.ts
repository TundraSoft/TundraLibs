/**
 * @fileoverview detachJSON — the copy encodes to the same text, exact numbers
 * included, and shares nothing with the original.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { detachJSON } from './detachJSON.ts';

describe('rapid.detachJSON', () => {
  it('returns a copy that encodes to the same text and is not touched by an edit', () => {
    const value = { at: new Date(0), list: [{ n: 1 }], gone: undefined };
    const text = JSON.stringify(value);
    const copy = detachJSON(value);
    value.list[0]!.n = 2;
    asserts.assertEquals(JSON.stringify(copy), text);
  });

  it('keeps every digit of a JSON.rawJSON number', () => {
    const { rawJSON } = JSON as unknown as {
      rawJSON(text: string): unknown;
    };
    const value = { id: rawJSON('9007199254740993'), n: 1 };
    const copy = detachJSON(value);
    value.n = 2;
    asserts.assertEquals(
      JSON.stringify(copy),
      '{"id":9007199254740993,"n":1}',
    );
  });

  it('passes on what JSON sends as nothing, and what has no parts to edit', () => {
    asserts.assertEquals(detachJSON({ toJSON: () => undefined }), undefined);
    for (const value of ['text', null, undefined]) {
      asserts.assertStrictEquals(detachJSON(value), value);
    }
  });
});
