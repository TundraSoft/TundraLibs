/**
 * @fileoverview Single-socket RESP3/RESP2 connection wrapper.
 *
 * Each pooled `RedisEngine` resource is one of these. The wrapper
 * carries the receive buffer between successive commands on the same
 * connection, so partial frames split across `read()` calls are
 * reassembled correctly.
 *
 * @module
 */

import type { Connection } from '@tundralibs/compat/net';
import { withDeadline } from '../../deadline.ts';
import { EngineError } from '../../errors/mod.ts';
import { ReadAheadConnection } from '../../ReadAheadConnection.ts';
import { encodeCommand, parseReply } from './resp.ts';
import type { RespValue } from './types/mod.ts';

/**
 * Wrapper around a single TCP connection that handles RESP framing.
 *
 * @internal
 */
export class RedisConnection {
  /**
   * Growable receive buffer. `__readOff` and `__writeOff` track the live
   * window; we compact in place when readOff catches up. Avoids the
   * O(n²) reallocate-and-copy of `new Uint8Array(old.length + chunk)`
   * per chunk on big replies.
   */
  private __buffer = new Uint8Array(8192);
  private __readOff = 0;
  private __writeOff = 0;
  private __closed = false;
  private __ready = false;

  constructor(
    public readonly conn: Connection,
    private readonly __maxBufferBytes: number,
    private readonly __instanceId: string,
    /** Per-command deadline (`commandTimeoutMs`); unset or `0`: none. */
    private readonly __timeoutMs?: number,
  ) {}

  get closed(): boolean {
    return this.__closed;
  }

  /**
   * Whether the socket has ended, known before a command uses it. Always
   * `false` on a socket that is not a `ReadAheadConnection`.
   *
   * @internal
   */
  get ended(): boolean {
    return this.conn instanceof ReadAheadConnection && this.conn.ended;
  }

  /**
   * Mark the handshake done. From then on a socket read or write that
   * rejects throws `CONNECTION_LOST`; before it, the transport's own error,
   * so a failed connect stays `CONNECTION_FAILED`.
   */
  markReady(): void {
    this.__ready = true;
  }

  /**
   * Send a RESP command and return the parsed reply (skipping push frames).
   *
   * @throws {EngineError} `QUERY_TIMEOUT` when no reply arrives within the
   *   command deadline; the connection is closed first, so a late reply is
   *   never read as another command's.
   */
  async send(parts: ReadonlyArray<string | number>): Promise<RespValue> {
    if (this.__closed) {
      throw new EngineError('NO_CONNECTION', { instanceId: this.__instanceId });
    }
    return await withDeadline(this.__timeoutMs, this.__exchange(parts), () => {
      this.close();
      return new EngineError('QUERY_TIMEOUT', {
        instanceId: this.__instanceId,
        operation: String(parts[0] ?? ''),
        timeoutMs: this.__timeoutMs,
      });
    });
  }

  /** Write one command and read its reply. */
  private async __exchange(
    parts: ReadonlyArray<string | number>,
  ): Promise<RespValue> {
    await this.write(parts);
    return await this.readReply();
  }

  /** Write one command without reading its reply. @internal */
  async write(parts: ReadonlyArray<string | number>): Promise<void> {
    try {
      await this.conn.write(encodeCommand(parts));
    } catch (e) {
      // A rejected write (ECONNRESET, EPIPE, broken TLS) leaves this socket
      // unusable — on Node/Bun permanently so, since compat's
      // `wrapNodeSocket` stores the error and rejects every later call. Close
      // it so `_validateResource` rejects it and the pool destroys it, also
      // for a caller that releases rather than destroys, as
      // `BaseEngine.ping()` always does.
      this.close();
      throw this.__lost(e);
    }
  }

  /** Read the next command reply, skipping push frames. */
  async readReply(): Promise<RespValue> {
    while (true) {
      const frame = await this.readFrame();
      if (frame.kind !== 'push') return frame;
    }
  }

  /** Read until a complete frame is available, push frames included. @internal */
  async readFrame(): Promise<RespValue> {
    while (true) {
      if (this.__writeOff > this.__readOff) {
        const window = this.__buffer.subarray(this.__readOff, this.__writeOff);
        const result = parseReply(window);
        if (result) {
          this.__readOff += result.consumed;
          if (this.__readOff === this.__writeOff) {
            this.__readOff = 0;
            this.__writeOff = 0;
          }
          return result.value;
        }
      }
      let chunk: Uint8Array | null;
      try {
        chunk = await this.conn.read();
      } catch (e) {
        // A rejected read (transport reset, aborted timeout) — same reasoning
        // as the write above: close it so the poisoned connection fails
        // validation and is destroyed instead of being handed back out
        // mid-protocol.
        this.close();
        throw this.__lost(e);
      }
      if (chunk === null) {
        this.close();
        throw new EngineError('CONNECTION_LOST', {
          instanceId: this.__instanceId,
          reason: 'Redis connection closed mid-reply',
        });
      }
      this.__appendChunk(chunk);
      if (this.__writeOff - this.__readOff > this.__maxBufferBytes) {
        // The reply outgrew the cap. The frame is only partially received (or
        // fully buffered but unconsumable) and the tail is still streaming in,
        // so this socket is permanently desynced — there is no buffer-reset
        // path. Close it BEFORE throwing so `closed` reflects reality: the
        // pool's `_validateResource` then rejects it and it is destroyed
        // instead of being recycled mid-frame, which would hand
        // the leftover bytes to the next command as its own reply (silent
        // cross-request data leakage).
        this.close();
        throw new EngineError('OPERATION_FAILED', {
          instanceId: this.__instanceId,
          operation: 'readReply',
          reason:
            `reply exceeds max buffer size (${this.__maxBufferBytes} bytes)`,
        });
      }
    }
  }

  /**
   * `CONNECTION_LOST` for a failed socket read or write, once ready. A
   * command whose write failed never reached the server, since each goes
   * out in one write; one whose read failed may have run. On Deno a write
   * to a closed socket succeeds, so every case shows as a failed read. The
   * error does not say which; Drivers-Errors.md does.
   */
  private __lost(cause: unknown): unknown {
    if (!this.__ready) return cause;
    return new EngineError('CONNECTION_LOST', {
      instanceId: this.__instanceId,
      reason: cause instanceof Error ? cause.message : String(cause),
    }, cause instanceof Error ? cause : undefined);
  }

  /**
   * Close the socket, once. The only place that sets `__closed`: a server
   * that closed its side leaves this side open on Deno, so a connection
   * found dead must be closed too, not only marked.
   */
  close(): void {
    if (this.__closed) return;
    this.__closed = true;
    try {
      this.conn.close();
    } catch {
      // already closed at the socket level — ignore
    }
  }

  private __appendChunk(chunk: Uint8Array): void {
    const live = this.__writeOff - this.__readOff;
    const needed = live + chunk.length;
    if (needed > this.__buffer.length) {
      let cap = this.__buffer.length;
      while (cap < needed) cap *= 2;
      const grown = new Uint8Array(cap);
      grown.set(this.__buffer.subarray(this.__readOff, this.__writeOff), 0);
      this.__buffer = grown;
      this.__writeOff = live;
      this.__readOff = 0;
    } else if (this.__readOff > 0) {
      this.__buffer.copyWithin(0, this.__readOff, this.__writeOff);
      this.__writeOff = live;
      this.__readOff = 0;
    }
    this.__buffer.set(chunk, this.__writeOff);
    this.__writeOff += chunk.length;
  }
}
