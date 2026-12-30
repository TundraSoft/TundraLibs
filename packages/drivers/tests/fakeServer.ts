/**
 * A local TCP server for deadline tests: it accepts every connection and
 * hands it to `serve`. The default `serve` never writes a byte — a database
 * that took the dial and then hung.
 *
 * @module
 */

import { type Connection, listen } from '@tundralibs/compat/net';
import { getFreePort } from '@tundralibs/utils';

/** A running {@link fakeServer}. */
export type FakeServer = {
  port: number;
  /** Connections accepted so far. */
  accepted(): number;
  /** Connections the client has closed so far. */
  hungUp(): number;
  /** Send `last` on every connection and close it, but keep listening. */
  hangUp(last?: Uint8Array): Promise<void>;
  /** Close the listener and every connection. */
  close(): void;
};

/** Read and discard until the client closes. */
export async function drain(conn: Connection): Promise<void> {
  while (await conn.read() !== null) { /* discard */ }
}

/** Start a server on a free port; `serve` runs once per connection. */
export async function fakeServer(
  serve: (conn: Connection) => Promise<void> = drain,
): Promise<FakeServer> {
  const port = await getFreePort();
  const listener = await listen({ port, hostname: '127.0.0.1' });
  const conns: Connection[] = [];
  let hungUp = 0;
  void (async () => {
    while (true) {
      let conn: Connection;
      try {
        conn = await listener.accept();
      } catch {
        return; // listener closed
      }
      conns.push(conn);
      void serve(conn).catch(() => {}).finally(() => hungUp++);
    }
  })();
  return {
    port,
    accepted: () => conns.length,
    hungUp: () => hungUp,
    async hangUp(last) {
      for (const conn of conns) {
        if (last) await conn.write(last);
        conn.close();
      }
    },
    close() {
      for (const conn of conns) {
        try {
          conn.close();
        } catch { /* already closed */ }
      }
      listener.close();
    },
  };
}

/** Reject with a plain `Error` if `promise` has not settled in `ms`. */
export async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`hung past ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Resolve once `check()` holds, polling every 10 ms for up to `ms`. */
export async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`condition not met in ${ms}ms`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
