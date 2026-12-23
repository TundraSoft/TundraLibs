/**
 * @fileoverview `attachment` — the `content-disposition` of a download.
 *
 * @module
 */

/**
 * A header value must be Latin-1 (`Headers.set` THROWS on a code point
 * > U+00FF — a CJK/emoji filename would 500). Emit an ASCII-safe
 * `filename=` (non-ASCII → '_', quotes/backslashes dropped) AND an RFC
 * 5987 `filename*` carrying the real UTF-8 name for modern clients.
 */
export function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${
    encodeURIComponent(name)
  }`;
}
