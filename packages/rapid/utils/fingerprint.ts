/**
 * @fileoverview {@link fingerprint} — a value as text, so the route cache can
 * tell whether a request's state still says what a stored reply was built
 * from. Plain data and the built-in collections compare by content, anything
 * that cannot be copied as data (a function, a pool) by reference.
 *
 * @module
 */

/** One id per object compared by reference; it means nothing in another process. */
const IDS = new WeakMap<object, string>();

const idOf = (value: object): string => {
  let id = IDS.get(value);
  if (id === undefined) IDS.set(value, id = crypto.randomUUID());
  return `@${id}`;
};

const isPlain = (value: object): boolean => {
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
};

/**
 * `value` as text: equal text means equal content.
 *
 * @param handle What stands for `value` itself when it only compares by
 *   reference, for a caller who knows it is the same object everywhere.
 */
export function fingerprint(value: unknown, handle?: string): string {
  const seen = new Map<object, number>();
  const list = (values: Iterable<unknown>): string =>
    Array.from(values, (v) => walk(v)).join();
  const walk = (value: unknown, handle?: string): string => {
    if (typeof value === 'string') return JSON.stringify(value);
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'function') return handle ?? idOf(value);
    if (typeof value !== 'object' || value === null) return String(value);
    const at = seen.get(value);
    if (at !== undefined) return `#${at}`;
    seen.set(value, seen.size);
    if (Array.isArray(value)) return `[${list(value)}]`;
    if (value instanceof Date) return `Date(${value.getTime()})`;
    if (value instanceof RegExp) return `RegExp(${value})`;
    if (value instanceof Map) return `Map(${list([...value].flat(1))})`;
    if (value instanceof Set) return `Set(${list(value)})`;
    if (value instanceof ArrayBuffer) {
      return `Bytes(${new Uint8Array(value).join()})`;
    }
    if (ArrayBuffer.isView(value)) {
      const { buffer, byteOffset, byteLength } = value;
      return `Bytes(${new Uint8Array(buffer, byteOffset, byteLength).join()})`;
    }
    if (isPlain(value)) {
      return `{${
        Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}:${walk(v)}`)
          .join()
      }}`;
    }
    // A class instance: its data when it can be copied, itself when not.
    try {
      const copy = structuredClone(value);
      if (isPlain(copy)) return walk(copy);
    } catch {
      // holds a function or another handle — compared by reference below
    }
    return handle ?? idOf(value);
  };
  return walk(value, handle);
}
