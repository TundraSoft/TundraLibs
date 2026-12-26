/**
 * @fileoverview The one connection a `RedisEngine` holds for its channel
 * subscriptions, outside the pool.
 *
 * @module
 */

import { withDeadline } from '../../deadline.ts';
import { EngineError } from '../../errors/mod.ts';
import type { RedisConnection } from './RedisConnection.ts';
import type { RespError } from './resp.ts';
import type { RedisSubscription, RespValue } from './types/mod.ts';

/** Wait before the first reconnect attempt; doubles after each failure. */
const RECONNECT_MIN_MS = 100;
/** Longest wait between reconnect attempts. */
const RECONNECT_MAX_MS = 10_000;

/** What the subscriber needs from its engine. */
type SubscriberHost = {
  instanceId: string;
  commandTimeoutMs: number | undefined;
  /** Open a connection and run the handshake on it. */
  open(): Promise<RedisConnection>;
  /** The typed error for an error reply to `operation`. */
  refused(operation: string, reply: RespError): EngineError;
  /** Report an error no caller is waiting for. */
  report(error: EngineError): void;
};

type Channel = {
  /** One entry per `subscribe` call, so a function used twice counts twice. */
  handlers: Set<{ handler: (message: string) => void }>;
  /** Settles with the current connection's `SUBSCRIBE`; unset when not sent. */
  confirmed?: Promise<void>;
  /** Redis has confirmed it at least once, so a drop must restore it. */
  live: boolean;
};

/** @internal */
export class RedisSubscriber {
  private readonly __channels: Map<string, Channel> = new Map();
  private __conn: RedisConnection | undefined;
  private __connecting: Promise<void> | undefined;
  /**
   * Commands awaiting an answer. Redis answers each `SUBSCRIBE` or
   * `UNSUBSCRIBE` of one channel once and in order, and an error reply does
   * not name its channel, so answers match by position.
   */
  private __pending: PromiseWithResolvers<void>[] = [];
  /** Tail of the write queue: concurrent writes could interleave. */
  private __writes: Promise<void> = Promise.resolve();
  private __retryTimer: ReturnType<typeof setTimeout> | undefined;
  private __retryMs = RECONNECT_MIN_MS;
  private __ended = false;

  constructor(private readonly __host: SubscriberHost) {}

  async subscribe(
    name: string,
    handler: (message: string) => void,
  ): Promise<RedisSubscription> {
    let channel = this.__channels.get(name);
    if (!channel) {
      channel = { handlers: new Set(), live: false };
      this.__channels.set(name, channel);
    }
    const entry = { handler };
    channel.handlers.add(entry);
    try {
      await this.__connect();
      await this.__confirm(name, channel);
      if (this.__ended) throw this.__draining();
    } catch (e) {
      channel.handlers.delete(entry);
      if (channel.handlers.size === 0) this.__channels.delete(name);
      this.__closeIfUnused();
      throw e;
    }
    let left: Promise<void> | undefined;
    return {
      unsubscribe: () => left ??= this.__leave(name, channel, entry),
    };
  }

  /** End every subscription and close the connection, for good. */
  end(): void {
    this.__ended = true;
    this.__channels.clear();
    clearTimeout(this.__retryTimer);
    this.__close(this.__draining());
  }

  private async __leave(
    name: string,
    channel: Channel,
    entry: { handler: (message: string) => void },
  ): Promise<void> {
    if (this.__ended) return;
    channel.handlers.delete(entry);
    if (channel.handlers.size > 0) return;
    this.__channels.delete(name);
    const conn = this.__conn;
    try {
      if (channel.confirmed) await this.__send('UNSUBSCRIBE', name);
    } catch (e) {
      // A connection that closed took the subscription with it.
      if (this.__conn === conn) throw e;
    } finally {
      this.__closeIfUnused();
    }
  }

  /** Have an open connection carrying every live channel. */
  private async __connect(): Promise<void> {
    if (this.__connecting) return await this.__connecting;
    if (!this.__conn) await (this.__connecting = this.__establish());
  }

  private async __establish(): Promise<void> {
    try {
      const conn = await this.__open();
      if (this.__ended) {
        _closeSocket(conn);
        throw this.__draining();
      }
      this.__conn = conn;
      this.__writes = Promise.resolve();
      void this.__read(conn);
      await Promise.all(
        [...this.__channels].filter(([, channel]) => channel.live).map(
          async ([name, channel]) => {
            try {
              await this.__confirm(name, channel);
            } catch (e) {
              if (this.__conn !== conn) throw e;
              // Refused, by an ACL changed since: the other channels go on.
              this.__host.report(e as EngineError);
            }
          },
        ),
      );
      if (this.__conn !== conn) throw this.__lost();
      clearTimeout(this.__retryTimer);
      this.__retryTimer = undefined;
      this.__retryMs = RECONNECT_MIN_MS;
    } finally {
      this.__connecting = undefined;
      this.__closeIfUnused();
    }
  }

  private async __open(): Promise<RedisConnection> {
    try {
      return await this.__host.open();
    } catch (e) {
      throw e instanceof EngineError ? e : new EngineError(
        'CONNECTION_FAILED',
        {
          instanceId: this.__host.instanceId,
          reason: e instanceof Error ? e.message : String(e),
        },
        e as Error,
      );
    }
  }

  /** `SUBSCRIBE` to `name` once per connection, whoever asks. */
  private __confirm(name: string, channel: Channel): Promise<void> {
    return channel.confirmed ??= this.__send('SUBSCRIBE', name).then(
      () => {
        channel.live = true;
      },
      (e) => {
        channel.confirmed = undefined;
        throw e;
      },
    );
  }

  private async __send(verb: string, name: string): Promise<void> {
    const conn = this.__conn;
    if (!conn) throw this.__ended ? this.__draining() : this.__lost();
    const answer = Promise.withResolvers<void>();
    this.__pending.push(answer);
    this.__writes = this.__writes
      .then(() => conn.write([verb, name]))
      .catch((e) => this.__drop(conn, e));
    try {
      await withDeadline(
        this.__host.commandTimeoutMs,
        answer.promise,
        () => {
          const error = new EngineError('QUERY_TIMEOUT', {
            instanceId: this.__host.instanceId,
            operation: verb,
            timeoutMs: this.__host.commandTimeoutMs,
          });
          this.__drop(conn, error);
          return error;
        },
      );
    } catch (e) {
      throw e instanceof EngineError
        ? e
        : this.__host.refused(verb, e as RespError);
    }
  }

  private async __read(conn: RedisConnection): Promise<void> {
    try {
      while (true) this.__receive(await conn.readFrame());
    } catch (e) {
      this.__drop(conn, e);
    }
  }

  private __receive(frame: RespValue): void {
    if (frame.kind === 'error') {
      this.__pending.shift()?.reject(frame.value);
      return;
    }
    // RESP3 pushes these frames; RESP2 sends them as plain arrays.
    if (frame.kind !== 'push' && frame.kind !== 'array') return;
    const [type, name, message] = frame.value ?? [];
    switch (type?.value) {
      case 'subscribe':
      case 'unsubscribe':
        this.__pending.shift()?.resolve();
        break;
      case 'message':
        this.__deliver(String(name?.value), String(message?.value));
        break;
    }
  }

  private __deliver(name: string, message: string): void {
    const failed = (e: unknown) =>
      this.__host.report(
        new EngineError('OPERATION_FAILED', {
          instanceId: this.__host.instanceId,
          operation: `message handler on ${name}`,
          reason: e instanceof Error ? e.message : String(e),
        }, e as Error),
      );
    for (const { handler } of this.__channels.get(name)?.handlers ?? []) {
      try {
        // An async handler is assignable to `=> void`.
        const out = handler(message) as unknown;
        if (out instanceof Promise) out.catch(failed);
      } catch (e) {
        failed(e);
      }
    }
  }

  /** `conn` failed: fail what waits on it, then restore the live channels. */
  private __drop(conn: RedisConnection, cause: unknown): void {
    if (this.__conn !== conn) return;
    const error = cause instanceof EngineError ? cause : this.__lost(cause);
    this.__close(error);
    // While connecting, whoever started the attempt sees it fail.
    if (this.__connecting || !this.__hasLive()) return;
    // Armed first: a listener that disconnects the engine must stop it.
    this.__retryLater();
    this.__host.report(error);
  }

  private __retryLater(): void {
    if (this.__retryTimer !== undefined) return;
    this.__retryTimer = setTimeout(async () => {
      this.__retryTimer = undefined;
      try {
        await this.__connect();
      } catch (e) {
        if (!this.__hasLive()) return;
        this.__retryLater();
        this.__host.report(e as EngineError);
      }
    }, this.__retryMs);
    this.__retryMs = Math.min(this.__retryMs * 2, RECONNECT_MAX_MS);
  }

  private __hasLive(): boolean {
    return [...this.__channels.values()].some((channel) => channel.live);
  }

  private __closeIfUnused(): void {
    if (this.__channels.size > 0 || this.__connecting) return;
    clearTimeout(this.__retryTimer);
    this.__retryTimer = undefined;
    this.__retryMs = RECONNECT_MIN_MS;
    if (this.__pending.length === 0) this.__close(this.__lost());
  }

  /** Close the connection and fail every command still waiting on it. */
  private __close(error: EngineError): void {
    const conn = this.__conn;
    if (!conn) return;
    this.__conn = undefined;
    _closeSocket(conn);
    for (const channel of this.__channels.values()) {
      channel.confirmed = undefined;
    }
    for (const answer of this.__pending.splice(0)) answer.reject(error);
  }

  private __draining(): EngineError {
    return new EngineError('POOL_DRAINING', {
      instanceId: this.__host.instanceId,
    });
  }

  private __lost(cause?: unknown): EngineError {
    return new EngineError('CONNECTION_LOST', {
      instanceId: this.__host.instanceId,
      reason: cause instanceof Error
        ? cause.message
        : 'the subscriber connection closed',
    }, cause instanceof Error ? cause : undefined);
  }
}

/**
 * Close the socket itself: `RedisConnection.close()` does nothing once the
 * server has closed its side, and Deno then keeps the socket open.
 */
function _closeSocket(conn: RedisConnection): void {
  conn.close();
  try {
    conn.conn.close();
  } catch {
    // already closed
  }
}
