/**
 * @fileoverview {@link ModuleArgsMatch} — the compile-time check between an
 * access point's `input` and its method's parameters.
 *
 * @module
 */

import type { ModuleSchema } from './Schema.ts';

type Fits<P, I extends Record<string, ModuleSchema>> = true extends {
  [K in keyof I]: [ReturnType<I[K]['parse']>] extends [P] ? true : never;
}[keyof I] ? true
  : false;

/**
 * `unknown` (no constraint) when every parameter in `A` accepts the output
 * of some schema in `I`. TypeScript does not expose the key order of `I`, so
 * two swapped parameters of the same type are not caught.
 */
export type ModuleArgsMatch<
  A extends readonly unknown[],
  I extends Record<string, ModuleSchema>,
> = false extends { [N in keyof A]: Fits<A[N], I> }[number]
  ? { readonly 'a parameter has no matching schema in `input`': never }
  : unknown;
