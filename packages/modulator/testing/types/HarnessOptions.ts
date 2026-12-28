import type { ModuleClass } from '../../types/mod.ts';

/** What `harness` takes beside the classes `C`. */
export type HarnessOptions<C extends ModuleClass> = {
  /**
   * Classes that take the place of those of `C` with the same name: a `stub`, or
   * any module class, such as a fake that extends the real one. The events of
   * the class replaced are kept beside the replacement's own, so they need not
   * be listed. What it hears is not: only a `static hears` of the replacement
   * counts, inherited or its own, and a `stub` hears nothing.
   */
  readonly replace?: readonly (
    & ModuleClass
    & { readonly module: C['module'] }
  )[];
};
