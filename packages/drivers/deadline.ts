/**
 * @fileoverview Deadlines for the engines that speak their wire protocol
 * from scratch (Postgres, Redis, Memcached): one around opening a
 * connection, one around a single command.
 *
 * @module
 */

import {
  connect,
  type Connection,
  type ConnectOptions,
} from '@tundralibs/compat/net';
import { EngineError } from './errors/mod.ts';

/** `connectTimeoutMs` when the option is unset. */
export const CONNECT_TIMEOUT_MS = 10_000;

/**
 * Settle with `work`, or reject with what `expire()` returns once
 * `timeoutMs` passes first. `expire` is where the caller closes the socket
 * `work` waits on, so the abandoned work fails too instead of holding the
 * socket open. `0` or `undefined` sets no deadline.
 */
export async function withDeadline<T>(
  timeoutMs: number | undefined,
  work: Promise<T>,
  expire: () => Error,
): Promise<T> {
  if (!timeoutMs) return await work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(expire()), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Open a connection within `timeoutMs` (`0` waits indefinitely). `open`
 * gets the deadline's signal and opens its sockets with {@link dial} (and
 * any socket it derives, such as a TLS upgrade, through {@link closeOnAbort}),
 * so a hung dial aborts and a stalled TLS or protocol handshake fails
 * without leaving a socket open.
 *
 * @throws {@link EngineError} `CONNECTION_FAILED` when the deadline passes.
 */
export function withConnectTimeout<T>(
  instanceId: string,
  timeoutMs: number,
  open: (signal: AbortSignal | undefined) => Promise<T>,
): Promise<T> {
  const controller = timeoutMs ? new AbortController() : undefined;
  return withDeadline(timeoutMs, open(controller?.signal), () => {
    controller!.abort();
    return new EngineError('CONNECTION_FAILED', {
      instanceId,
      timeoutMs,
      reason: `no connection within ${timeoutMs}ms (connectTimeoutMs)`,
    });
  });
}

/** Close `socket` when `signal` aborts, or now if it already has. */
export function closeOnAbort(
  signal: AbortSignal | undefined,
  socket: { close(): void },
): void {
  if (!signal) return;
  const close = () => {
    try {
      socket.close();
    } catch {
      // already closed
    }
  };
  if (signal.aborted) close();
  else signal.addEventListener('abort', close, { once: true });
}

/**
 * `compat.connect` under a connect deadline: the dial aborts with `signal`,
 * and the socket closes when it does.
 */
export async function dial(
  options: ConnectOptions,
  signal: AbortSignal | undefined,
): Promise<Connection> {
  signal?.throwIfAborted();
  const socket = await connect({ ...options, signal });
  closeOnAbort(signal, socket);
  return socket;
}
