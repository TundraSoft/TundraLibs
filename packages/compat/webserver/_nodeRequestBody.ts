/**
 * @fileoverview The Node inbound request body as a web `ReadableStream`,
 * pulled from the `IncomingMessage` only as fast as the handler reads.
 *
 * The stream reads `req` in paused mode (`req.read()`), one read per pull,
 * with a `highWaterMark` of 0, so nothing is taken from `req` until the
 * handler asks for it. While nobody reads, `req`'s own buffer fills and Node
 * stops reading the socket: the client's writes stop draining and memory
 * stays bounded by Node's buffers.
 *
 * Leftover data is discarded the way Node's HTTP server discards an unread
 * body (`req.resume()` with no `data` listener), so Node's parser still
 * reaches the next request on a keep-alive connection:
 * - when the handler cancels the stream;
 * - when the response has been sent and the body is not fully read. The
 *   stream is then errored, so a late read fails instead of hanging or
 *   returning a truncated body.
 *
 * Node-only: Deno and Bun hand their runtime's native `Request` through.
 *
 * @module
 */

type IncomingMessage = InstanceType<
  typeof import('node:http').IncomingMessage
>;
type ServerResponse = InstanceType<typeof import('node:http').ServerResponse>;

/**
 * Build the body stream for `req`, discarding what is left of it once `res`
 * has been sent.
 *
 * @param req - The inbound request (method other than GET/HEAD).
 * @param res - The response for `req`; absent on the WebSocket upgrade
 *   path, where Node hands the socket over and no response follows.
 * @returns The request body as a byte stream.
 */
export function nodeRequestBody(
  req: IncomingMessage,
  res?: ServerResponse,
): ReadableStream<Uint8Array> {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  // Closed, errored, cancelled or discarded: no controller call after this.
  let done = false;
  let listening = false;
  let watching = false;
  let wake: (() => void) | undefined;

  const notify = (): void => {
    const resolve = wake;
    wake = undefined;
    resolve?.();
  };
  const finish = (): void => {
    done = true;
    if (listening) {
      req.off('readable', notify);
      req.off('close', notify);
    }
    notify();
  };
  const discard = (): void => {
    finish();
    req.resume();
  };
  const responseSent = (): void => {
    if (done) return;
    discard();
    controller.error(
      new Error('Request body discarded: the response was already sent'),
    );
  };

  const pull = (): void | Promise<void> => {
    if (done) return;
    // Until reading starts Node discards the body itself once the response
    // is sent; a first read after that must fail, not see an empty body.
    if (!watching && res?.writableFinished) return responseSent();
    const chunk = req.read() as Uint8Array | null;
    if (chunk !== null) controller.enqueue(chunk);
    if (req.complete && req.readableLength === 0) {
      finish();
      controller.close();
      return;
    }
    // Reading has started, so Node no longer discards the rest itself.
    if (!watching && res) {
      watching = true;
      res.once('finish', responseSent);
    }
    if (chunk !== null) return;
    if (req.destroyed) {
      finish();
      controller.error(req.errored ?? new Error('Request body aborted'));
      return;
    }
    // Listeners are added on the first wait, not up front: a `readable`
    // listener starts reading `req`, which would stop Node from discarding
    // an unread body. A failed `req` always emits `close`, and keeps the
    // cause in `req.errored`.
    if (!listening) {
      listening = true;
      req.on('readable', notify);
      req.on('close', notify);
    }
    return new Promise<void>((resolve) => (wake = resolve)).then(pull);
  };

  return new ReadableStream<Uint8Array>(
    {
      start(c) {
        controller = c;
      },
      pull,
      cancel: discard,
    },
    { highWaterMark: 0 },
  );
}
