/**
 * @fileoverview `assertHeader` — refuse an outbound header where it is set,
 * so it fails inside the request's error path instead of at `new Response`.
 *
 * @module
 */
import { RapidError } from '../errors/mod.ts';

/** RFC 9110 `token`: what a header name may be made of. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** What a `Headers` value cannot hold, after its outer whitespace is trimmed. */
const BAD_VALUE = /[\0\r\n\u0100-\uffff]/;
const OUTER_WHITESPACE = /^[\t\n\r ]+|[\t\n\r ]+$/g;

/**
 * Check one outbound header. The message names the header, never its value.
 *
 * @throws {RapidError} RAPID_RESPONSE_INVALID for a name or a value HTTP
 *   cannot carry.
 */
export function assertHeader(name: string, value: string): void {
  if (
    HEADER_NAME.test(name) &&
    (!BAD_VALUE.test(value) ||
      !BAD_VALUE.test(String(value).replace(OUTER_WHITESPACE, '')))
  ) {
    return;
  }
  throw new RapidError('RAPID_RESPONSE_INVALID', {
    message: `response header ${
      JSON.stringify(name)
    } holds a CR, LF, NUL or a character above U+00FF, or is not a header name`,
  });
}
