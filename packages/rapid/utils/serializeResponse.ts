/**
 * @fileoverview `serializeResponse` — turn interpreted response content
 * into a Fetch `Response`, decoupled from the HTTP context. The request
 * half is `parseBody`; this is its outbound mirror.
 *
 * @module
 */

import type { StatusCode } from '@tundralibs/compat/http';
import { RapidError } from '../errors/mod.ts';
import type { RapidContextResponse } from '../types/mod.ts';
import { isStreamBody, toReadableStream } from './streams.ts';

const TEXT_ENCODER = new TextEncoder();

/**
 * Serialise `content` into a `Response` with `status` and `headers`.
 *
 * - `null` content → an empty body (`204 No Content` when the status is
 *   the default 200, else the given status with no body).
 * - `string` → `text/plain`, `Uint8Array` → `application/octet-stream`,
 *   any object → JSON (serialised exactly once here). A content type
 *   already on `headers` is never overwritten.
 * - NULL-BODY statuses (204, 205, and 304) carry no body and no
 *   content-type: the content is DROPPED rather than throwing, since
 *   the status is what the caller explicitly asked for.
 * - a STREAM body (`ReadableStream` / async iterable) is handed to the
 *   `Response` as-is — streamed, never buffered, so no `content-length` is
 *   set (chunked transfer) and the content-type defaults to
 *   `application/octet-stream`. On a HEAD the stream is cancelled, unread.
 *
 * `headers` is mutated in place (content-type defaulting) — pass the
 * live outbound headers.
 *
 * `head` (a HEAD request): the body is computed exactly as for GET — so
 * the `content-type` and a correct `content-length` are set — then dropped,
 * yielding a bodiless response with GET's headers, per HTTP semantics.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID for status 101 or 103.
 */
export function serializeResponse(
  content: RapidContextResponse['content'] | null,
  status: StatusCode,
  headers: Headers | Record<string, string>,
  head = false,
): Response {
  if (status === 101 || status === 103) {
    throw new RapidError('RAPID_RESPONSE_INVALID', {
      message:
        `status ${status} cannot be represented by a Response on every runtime (Node rejects 101, every runtime rejects 103) — 1xx informational responses are not supported`,
      details: { status },
    });
  }
  if (content === null) {
    const emptyStatus = status === 200 ? 204 : status;
    return new Response(null, { status: emptyStatus, headers });
  }

  const isHeaders = headers instanceof Headers;
  if (isStreamBody(content)) {
    if (isHeaders) {
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/octet-stream');
      }
    } else if (headers['content-type'] === undefined) {
      headers['content-type'] = 'application/octet-stream';
    }
    const stream = toReadableStream(content);
    if (status === 204 || status === 205 || status === 304 || head) {
      // Bodiless: release the source (a generator's `finally` runs) and
      // send headers only. A stream has no knowable length, so HEAD carries
      // no content-length — chunked semantics, same as the GET would.
      void stream.cancel();
      if (!head) {
        if (isHeaders) headers.delete('content-type');
        else delete headers['content-type'];
      }
      return new Response(null, { status, headers });
    }
    return new Response(stream, { status, headers });
  }

  let body: BodyInit;
  let defaultMime: string;
  if (typeof content === 'string') {
    body = content;
    defaultMime = 'text/plain; charset=utf-8';
  } else if (content instanceof Uint8Array) {
    body = content as unknown as BodyInit;
    defaultMime = 'application/octet-stream';
  } else {
    body = JSON.stringify(content);
    defaultMime = 'application/json';
  }

  if (status === 204 || status === 205 || status === 304) {
    if (isHeaders) headers.delete('content-type');
    else delete headers['content-type'];
    return new Response(null, { status, headers });
  }

  if (isHeaders) {
    if (!headers.has('content-type')) headers.set('content-type', defaultMime);
  } else if (headers['content-type'] === undefined) {
    headers['content-type'] = defaultMime;
  }

  if (head) {
    // Same headers a GET would send — content-type (above) + the exact
    // content-length — but no body. `body` is already the serialized form.
    const length = typeof body === 'string'
      ? TEXT_ENCODER.encode(body).byteLength
      : (body as Uint8Array).byteLength;
    if (isHeaders) headers.set('content-length', String(length));
    else headers['content-length'] = String(length);
    return new Response(null, { status, headers });
  }
  return new Response(body, { status, headers });
}
