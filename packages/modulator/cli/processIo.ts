/**
 * @fileoverview The process's own standard streams.
 *
 * @module
 */

import { isTTY, prompt } from '@tundralibs/compat/cli';
import type { ModuleCliIo } from '../types/mod.ts';

/** Part of `process`, which Deno, Bun and Node all have. */
type Process = {
  stdout: {
    write(
      chunk: string | Uint8Array,
      done: (error?: Error | null) => void,
    ): unknown;
  };
};

/** Standard output, standard error, and a question on a terminal. */
export const processIo: ModuleCliIo = {
  // Waits for each write, so a slow reader slows the command down.
  out: (chunk) =>
    new Promise((resolve, reject) =>
      (globalThis as unknown as { process: Process }).process.stdout.write(
        chunk,
        (error) => error ? reject(error) : resolve(),
      )
    ),
  err: (line) => console.error(line),
  confirm: async (question) =>
    isTTY('stdin')
      ? /^y(es)?$/i.test((await prompt(`${question} [y/N]`)).trim())
      : undefined,
};
