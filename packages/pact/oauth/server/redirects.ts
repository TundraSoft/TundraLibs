/**
 * @fileoverview Which address a person may be sent back to, and what is
 * added to it.
 *
 * @module
 */
import { readAddress } from './resourceMetadata.ts';

/** A program on this machine picks its port when it starts (RFC 8252). */
const LOOPBACK_PORT = /^(http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)):\d+/;

/**
 * Whether `asked` is one of `registered` and an address pact redirects to:
 * the same characters, except for the port of plain `http` on this machine.
 */
export function isRegistered(
  registered: readonly string[],
  asked: string,
): boolean {
  const portless = (uri: string) => uri.replace(LOOPBACK_PORT, '$1');
  return readAddress(asked) !== null &&
    registered.some((uri) => portless(uri) === portless(asked));
}

/**
 * `uri` with `answer` added. Its own query stays as it was written, as OAuth
 * 2.1 requires, so it is not parsed and written again.
 */
export function withAnswer(
  uri: string,
  answer: Readonly<Record<string, string | undefined>>,
): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(answer)) {
    if (value !== undefined) query.append(name, value);
  }
  const joint = !uri.includes('?') ? '?' : /[?&]$/.test(uri) ? '' : '&';
  return `${uri}${joint}${query}`;
}
