/**
 * @fileoverview The name someone probably meant.
 *
 * @module
 */

/** How many letters to add, drop or change to get from `a` to `b`. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(
        next[j - 1]! + 1,
        row[j]! + 1,
        row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    row = next;
  }
  return row[b.length]!;
}

/** The closest of `names`, unless more than half of `given` is different. */
export function nearest(
  given: string,
  names: readonly string[],
): string | undefined {
  let best: string | undefined;
  let least = Math.floor(given.length / 2) + 1;
  for (const name of names) {
    const steps = distance(given.toLowerCase(), name.toLowerCase());
    if (steps < least) [best, least] = [name, steps];
  }
  return best;
}
