import type { GuardianMetaData } from '../types/mod.ts';

/** What one rule allows, in schema terms. */
type Limits = {
  minimum?: number | bigint;
  maximum?: number | bigint;
  exclusiveMinimum?: number | bigint;
  exclusiveMaximum?: number | bigint;
  multipleOf?: number | bigint;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  minProperties?: number;
  maxProperties?: number;
  pattern?: RegExp;
  integer?: boolean;
};

const SIZE_KEYS = [
  ['minLength', Math.max],
  ['maxLength', Math.min],
  ['minItems', Math.max],
  ['maxItems', Math.min],
  ['minProperties', Math.max],
  ['maxProperties', Math.min],
] as const;

/** `value` as a finite number, or `undefined` when no number holds it. */
const exact = (value: number | bigint | undefined): number | undefined => {
  const n = Number(value);
  // `==` compares a number with a bigint exactly.
  return Number.isFinite(n) && n == value ? n : undefined;
};

const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);

/** Bounds keep the OpenAPI 3.0 form: a number plus a boolean `exclusive…`. */
const bound = (
  meta: GuardianMetaData,
  key: 'minimum' | 'maximum',
  value: number | bigint | undefined,
  exclusive: boolean,
): void => {
  const n = exact(value);
  if (n === undefined) return;
  const flag = key === 'minimum' ? 'exclusiveMinimum' : 'exclusiveMaximum';
  const current = meta[key];
  if (typeof current === 'number') {
    const tighter = key === 'minimum' ? n > current : n < current;
    if (!tighter && !(exclusive && n === current)) return;
  }
  meta[key] = n;
  if (exclusive) meta[flag] = true;
  else delete meta[flag];
};

/**
 * Add one rule's limits to a guardian's metadata. The tightest limit wins,
 * and one a schema keyword cannot state exactly is left out.
 *
 * @param meta - Metadata so far. It is not mutated.
 * @param limits - What the new rule allows.
 * @returns The merged copy.
 */
export const mergeLimits = (
  meta: GuardianMetaData | undefined,
  limits: Limits,
): GuardianMetaData => {
  const merged: GuardianMetaData = { ...meta };
  bound(merged, 'minimum', limits.minimum, false);
  bound(merged, 'minimum', limits.exclusiveMinimum, true);
  bound(merged, 'maximum', limits.maximum, false);
  bound(merged, 'maximum', limits.exclusiveMaximum, true);

  for (const [key, tightest] of SIZE_KEYS) {
    const size = limits[key];
    if (size === undefined || !Number.isInteger(size) || size < 0) continue;
    const current = merged[key];
    merged[key] = typeof current === 'number' ? tightest(current, size) : size;
  }

  const step = Math.abs(exact(limits.multipleOf) ?? 0);
  if (step !== 0) {
    const current = merged.multipleOf;
    if (typeof current !== 'number') {
      merged.multipleOf = step;
    } else if (Number.isInteger(current) && Number.isInteger(step)) {
      const lcm = current / gcd(current, step) * step;
      if (Number.isSafeInteger(lcm)) merged.multipleOf = lcm;
    }
  }

  // `g`, `y` and `u` do not change what a pattern matches here; the others do.
  if (limits.pattern && !/[imsv]/.test(limits.pattern.flags)) {
    merged.pattern = limits.pattern.source;
  }
  if (limits.integer) merged.format ??= 'integer';
  return merged;
};
