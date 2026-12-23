/**
 * @fileoverview Reading the bodies of files and uploads.
 *
 * @module
 */

import type { ModuleFile } from './types/mod.ts';

/** `body` in pieces. Reads a stream through its reader: not every browser can iterate one. */
export async function* chunksOf(
  body: ModuleFile['body'],
): AsyncGenerator<Uint8Array> {
  if (typeof body === 'string') yield new TextEncoder().encode(body);
  else if (body instanceof Uint8Array) yield body;
  else if (body instanceof ReadableStream) {
    const reader = body.getReader();
    try {
      for (
        let next = await reader.read();
        !next.done;
        next = await reader.read()
      ) yield next.value;
    } finally {
      // A reader that stopped early frees the source, such as an open file.
      await reader.cancel().catch(() => {});
    }
  } else {
    const encoder = new TextEncoder();
    for await (const chunk of body) {
      yield typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    }
  }
}

/** Read all of a file's or an upload's `body` into memory. */
export async function bytesOf(body: ModuleFile['body']): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunksOf(body)) {
    chunks.push(chunk);
    size += chunk.byteLength;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return all;
}
