/**
 * @fileoverview A connection that is always being read, so the pool knows
 * when the server closed it while it sat idle.
 *
 * @module
 */

import type { Connection } from '@tundralibs/compat/net';
import { isDeno } from '@tundralibs/compat/runtime';

/** Unread bytes held before reading stops, so TCP slows the server down. */
const MAX_UNREAD_BYTES = 64 * 1024;

/**
 * Wraps a connection whose TLS is settled and keeps one read waiting on it.
 * Nothing else may read the wrapped connection.
 *
 * @internal
 */
export class ReadAheadConnection implements Connection {
  private readonly __chunks: Uint8Array[] = [];
  private __unread = 0;
  private __ended = false;
  /** Why the socket failed; unset when the stream ended cleanly. */
  private __error: unknown;
  private __pumping = false;
  /** Settles at the next chunk or at the end; set while a `read()` waits. */
  private __arrival: PromiseWithResolvers<void> | undefined;

  constructor(private readonly __conn: Connection) {
    // On Deno a waiting read keeps the process running, which an idle
    // connection must not do. On Bun and Node the open socket already does.
    if (isDeno) __conn.unref?.();
    void this.__pump();
  }

  /**
   * Whether the socket is closed or failed. What the server sent before that
   * may still be unread.
   */
  get ended(): boolean {
    return this.__ended;
  }

  /**
   * The next chunk received. After the last one, `null`, or a rejection with
   * the socket's error, on every call.
   */
  async read(): Promise<Uint8Array | null> {
    while (this.__chunks.length === 0) {
      if (this.__ended) {
        if (this.__error !== undefined) throw this.__error;
        return null;
      }
      this.__arrival ??= Promise.withResolvers();
      if (isDeno) this.__conn.ref?.();
      await this.__arrival.promise;
      if (isDeno) this.__conn.unref?.();
    }
    const chunk = this.__chunks.shift()!;
    this.__unread -= chunk.length;
    void this.__pump();
    return chunk;
  }

  write(data: Uint8Array | string): Promise<number> {
    return this.__conn.write(data);
  }

  close(): void {
    this.__conn.close();
  }

  /** Read until the end, or until {@link MAX_UNREAD_BYTES} wait. */
  private async __pump(): Promise<void> {
    if (this.__pumping || this.__ended) return;
    this.__pumping = true;
    try {
      while (this.__unread < MAX_UNREAD_BYTES) {
        const chunk = await this.__conn.read();
        if (chunk === null) {
          this.__ended = true;
          break;
        }
        this.__chunks.push(chunk);
        this.__unread += chunk.length;
        this.__wake();
      }
    } catch (e) {
      this.__ended = true;
      this.__error = e;
    }
    this.__pumping = false;
    this.__wake();
  }

  private __wake(): void {
    this.__arrival?.resolve();
    this.__arrival = undefined;
  }
}
