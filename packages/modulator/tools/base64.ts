/**
 * @fileoverview Bytes as base64 text and back.
 *
 * @module
 */

/** `bytes` as base64. */
export function encode(bytes: Uint8Array): string {
  let text = '';
  // In parts: an argument list has a limit.
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

/** @throws {DOMException} When `text` is not base64. */
export const decode = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
