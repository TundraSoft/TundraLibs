/**
 * @fileoverview How one invocation's `ctx.state` compares with the app's
 * default state — what the route cache asks before it keeps a reply built
 * from it, and before it hands that reply to another request.
 *
 * @module
 */

import { buildState, type StateMode } from './buildState.ts';
import { fingerprint } from './fingerprint.ts';

type Bag = Readonly<Record<string, unknown>>;

/** The app's default state and how an invocation's is made from it. */
export type StateDefaults = { values: Bag; mode: StateMode };

/**
 * One value against its default. `opaque`: a copy that cannot be compared
 * with its original. `shared`: the request holds the very object the default
 * is, so a write inside it changed both and only its content, given as text,
 * tells two requests apart.
 */
export type StateRead = 'default' | 'own' | 'opaque' | { shared: string };

/** The text of each copied default, taken once per object. */
const TEXTS = new WeakMap<object, string>();

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

/** Compare `state[key]` with the default under the same key. */
export function readState(
  state: Bag,
  { values, mode }: StateDefaults,
  key: string,
): StateRead {
  if (mode === 'SHARE') {
    return { shared: sharedText(state, { values, mode }, key) };
  }
  // CLONE copies own enumerable keys only; the rest is a plain object's.
  const from = mode === 'PROTOTYPE' ||
      Object.prototype.propertyIsEnumerable.call(values, key)
    ? values
    : Object.prototype as unknown as Bag;
  if (!(key in state)) return key in from ? 'own' : 'default';
  if (!(key in from)) return 'own';
  const value = state[key];
  const own = from[key];
  if (Object.is(value, own)) {
    if (!isObject(value)) return 'default';
    const text = fingerprint(value, 'app');
    return text === 'app' ? 'default' : { shared: text };
  }
  if (mode === 'PROTOTYPE' || !isObject(value) || !isObject(own)) return 'own';
  const text = fingerprint(value);
  if (text === TEXTS.get(own)) return 'default';
  // The first look at this default, or the app changed it since.
  const copy = () => fingerprint(buildState({ [key]: own }, 'CLONE')[key]);
  const now = copy();
  TEXTS.set(own, now);
  if (text === now) return 'default';
  return copy() === now ? 'own' : 'opaque';
}

/** The content of a `shared` value, `null` for the list of keys. */
export function sharedText(
  state: Bag,
  { values, mode }: StateDefaults,
  key: string | null,
): string {
  if (key === null) return JSON.stringify(Object.keys(state));
  if (!(key in state)) return '';
  const handle = mode !== 'SHARE' && state[key] === values[key]
    ? 'app'
    : undefined;
  return fingerprint(state[key], handle);
}

/** The keys `Object.keys(ctx.state)` has and an untouched state would not, and the other way round. */
export function strayKeys(
  state: Bag,
  { values, mode }: StateDefaults,
): string[] {
  const now = Object.keys(state);
  const untouched = mode === 'PROTOTYPE' ? [] : Object.keys(values);
  return [
    ...now.filter((key) => !untouched.includes(key)),
    ...untouched.filter((key) => !now.includes(key)),
  ];
}
