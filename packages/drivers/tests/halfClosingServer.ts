/**
 * A local server that ends a connection the way a database closing its side
 * does: it sends end-of-stream but keeps its own socket, so it can still see
 * whether the client closes too.
 *
 * On `node:net`, which Deno and Bun also run, because it can close one
 * direction only; compat's `Connection` closes both.
 *
 * @module
 */

import { type AddressInfo, createServer, type Socket } from 'node:net';

/** A running {@link halfClosingServer}. */
export type HalfClosingServer = {
  port: number;
  /** Connections this server has ended its side of. */
  ended(): number;
  /** Of those, how many the client has closed too. */
  released(): number;
  /** Close the listener and every connection. */
  close(): void;
};

/**
 * Start the server on a free port. `answer` gets each chunk a client sends
 * and returns the reply, or `null` to end the server's side.
 */
export async function halfClosingServer(
  answer: (chunk: Uint8Array) => Uint8Array | string | null,
): Promise<HalfClosingServer> {
  const sockets = new Set<Socket>();
  const ended = new Set<Socket>();
  const released = new Set<Socket>();
  // Without `allowHalfOpen` the server's socket would close itself.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    const clientClosed = () => {
      if (ended.has(socket)) released.add(socket);
    };
    socket.on('data', (chunk) => {
      const reply = answer(chunk as Uint8Array);
      if (reply !== null) {
        socket.write(reply);
        return;
      }
      ended.add(socket);
      socket.end();
    });
    socket.on('end', clientClosed);
    // A client that closes with bytes unread resets instead.
    socket.on('error', clientClosed);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  return {
    port: (server.address() as AddressInfo).port,
    ended: () => ended.size,
    released: () => released.size,
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
