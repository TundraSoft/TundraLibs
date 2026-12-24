/**
 * The modules of a manager's map, as a union of their instance types, e.g.
 * `moduleEvents<ModulesOf<typeof modules>>()`.
 *
 * @typeParam R - The map of name to module class.
 */
export type ModulesOf<R> = {
  [K in keyof R]: R[K] extends new (...args: never[]) => infer M ? M : never;
}[keyof R];
