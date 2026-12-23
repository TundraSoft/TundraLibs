/**
 * @fileoverview Writing a command's result to the terminal or a file.
 *
 * @module
 */

import {
  deleteFile,
  move,
  openFile,
  pathExists,
} from '@tundralibs/compat/file';
import { chunksOf } from '../bodies.ts';
import type {
  ModuleCliIo,
  ModuleFile,
  ModuleLink,
  ModuleOutput,
  ModulePage,
  ModuleStream,
} from '../types/mod.ts';

/** Text stays as it is; anything else is JSON. */
const show = (value: unknown, indent?: number): string =>
  typeof value === 'string'
    ? value
    : JSON.stringify(value ?? null, null, indent);

async function* linesOf(
  rows: AsyncIterable<unknown> | Iterable<unknown>,
): AsyncGenerator<string> {
  for await (const row of rows) yield `${show(row)}\n`;
}

/** Write beside `path` first, so a failure half way leaves what was there. */
async function save(path: string, body: ModuleFile['body']): Promise<void> {
  const part = `${path}.part`;
  const file = await openFile(part, {
    write: true,
    create: true,
    truncate: true,
  });
  try {
    try {
      for await (const chunk of chunksOf(body)) await file.write(chunk);
    } finally {
      file.close();
    }
    if (await pathExists(path)) await deleteFile(path);
    await move(part, path);
  } catch (error) {
    await deleteFile(part).catch(() => {});
    throw error;
  }
}

/** Print `result`, or write it to `path` when it is a file or a stream. */
export async function writeResult(
  kind: ModuleOutput['kind'],
  result: unknown,
  path: string | undefined,
  { out, err }: ModuleCliIo,
): Promise<void> {
  switch (kind) {
    case 'nothing':
      return;
    case 'one':
      return await out(`${show(result, 2)}\n`);
    case 'link':
      return await out(`${(result as ModuleLink).url}\n`);
    case 'many':
    case 'page': {
      const rows = kind === 'many'
        ? result as readonly unknown[]
        : (result as ModulePage<unknown>).rows;
      for await (const line of linesOf(rows)) await out(line);
      if (kind === 'page') {
        const { page, size, total } = result as ModulePage<unknown>;
        err(
          total === undefined
            ? `Page ${page}, ${rows.length} rows`
            : `Page ${page} of ${
              Math.max(1, Math.ceil(total / size))
            }, ${rows.length} of ${total} rows`,
        );
      }
      return;
    }
    case 'file':
    case 'stream': {
      const body = kind === 'file'
        ? (result as ModuleFile).body
        : linesOf((result as ModuleStream<unknown>).rows);
      if (path !== undefined) return await save(path, body);
      for await (const chunk of chunksOf(body)) await out(chunk);
    }
  }
}
