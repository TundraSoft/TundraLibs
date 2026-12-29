/**
 * @fileoverview `detachJSON` — a copy of a value that encodes to the same
 * JSON and shares no object with it.
 *
 * @module
 */

/** The reviver's third argument and `rawJSON` are one feature: both or neither. */
const { rawJSON } = JSON as unknown as { rawJSON?: (text: string) => unknown };

/** A `JSON.parse` reviver that keeps a number's own digits when a double cannot. */
const keepDigits = (
  _key: string,
  value: unknown,
  context?: { source?: string },
): unknown => {
  const source = context?.source;
  return typeof value === 'number' && source !== undefined &&
      source !== String(value) && rawJSON !== undefined
    ? rawJSON(source)
    : value;
};

/**
 * `value` as its JSON describes it: what a socket frame sends when
 * `app.onFinish` hooks can still reach, and edit, the original.
 */
export function detachJSON(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const text = JSON.stringify(value);
  if (text === undefined) return undefined; // its `toJSON()` returned nothing
  const copy = JSON.parse(text);
  // They differ when `value` holds a `JSON.rawJSON` number, a 64-bit id for
  // one. The reviver is several times slower, so only then.
  return JSON.stringify(copy) === text ? copy : JSON.parse(text, keepDigits);
}
