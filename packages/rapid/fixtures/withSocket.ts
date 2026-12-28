/**
 * @fileoverview `withSocket` — start an app, call its socket commands over a
 * real connection, stop it.
 * @module
 */
import { Client } from '@tundralibs/rpc';
import type { Application } from '../Application.ts';

/** One command's outcome: its content, or the code it was refused with. */
export type Called = { ok: boolean; content?: unknown; code?: string };

export async function withSocket<T>(
  app: Application,
  run: (call: (command: string, data?: unknown) => Promise<Called>) => T,
): Promise<Awaited<T>> {
  await app.start();
  const ws = new Client({
    url: `ws://localhost:${app.port}/ws`,
    reconnect: { enabled: false },
  });
  try {
    await ws.connect();
    return await run(async (command, data) => {
      try {
        return { ok: true, content: await ws.command<unknown>(command, data) };
      } catch (error) {
        return { ok: false, code: (error as { code?: string }).code };
      }
    });
  } finally {
    await ws.close();
    await app.stop();
  }
}
