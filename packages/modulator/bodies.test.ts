/**
 * @fileoverview Reading a body of every kind.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { bytesOf, chunksOf } from './bodies.ts';

describe('bodies', () => {
  it('reads text, bytes, a stream and an iterable as the same bytes', async () => {
    const bytes = new TextEncoder().encode('héllo');
    async function* mixed() {
      yield 'hé';
      yield await Promise.resolve(new TextEncoder().encode('llo'));
    }
    for (
      const body of ['héllo', bytes, new Blob([bytes]).stream(), mixed()]
    ) asserts.assertEquals(await bytesOf(body), bytes);
  });

  it('cancels a stream it stops reading', async () => {
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => controller.enqueue(new Uint8Array(1)),
      cancel: () => void (cancelled = true),
    });
    for await (const _ of chunksOf(endless)) break;
    asserts.assert(cancelled);
  });
});
