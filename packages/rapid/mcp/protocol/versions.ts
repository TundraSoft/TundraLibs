/**
 * @fileoverview The protocol versions served, and which of them are the older
 * kind that opens with `initialize`.
 *
 * @module
 */

/** The version whose every request says which version it speaks. */
export const MODERN_VERSION = '2026-07-28';

/**
 * The versions that open with `initialize`, newest first. 2025-03-26 is not
 * one: it obliges a server to take batches.
 */
export const LEGACY_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18'];

/** Every version served, newest first. */
export const SUPPORTED_VERSIONS: readonly string[] = [
  MODERN_VERSION,
  ...LEGACY_VERSIONS,
];
