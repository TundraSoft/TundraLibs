/**
 * @fileoverview Reading a date back out of a stored record, which may have
 * been through JSON on its way.
 *
 * @module
 */

/** ISO-8601 timestamp with an explicit timezone (never local-time ambiguous). */
const ISO_TZ_DATE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Parse a `Date` or explicit-timezone ISO-8601 string into a valid
 * `Date`, or `null` for NaN, timezone-less strings, or corrupt values.
 */
export function parseStoredDate(raw: unknown): Date | null {
  const at = raw instanceof Date
    ? raw.getTime()
    : typeof raw === 'string' && ISO_TZ_DATE.test(raw)
    ? Date.parse(raw)
    : Number.NaN;
  return Number.isFinite(at) ? new Date(at) : null;
}
