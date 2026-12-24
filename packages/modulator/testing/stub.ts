import { BaseModule } from '../BaseModule.ts';
import type { ModuleClass } from '../types/mod.ts';
import type { StubClass, StubMethods } from './types/mod.ts';

/**
 * A module class that stands in for `C` in a harness. Give `C` as a type
 * argument, from a type-only import: the real module is then not loaded.
 *
 * Only the own properties of `methods` are copied, so pass a plain object.
 * A method not given is not there: `call` refuses it with `METHOD_NOT_FOUND`,
 * and calling it on the instance is a `TypeError`, though it type-checks.
 *
 * @typeParam C - The class stood in for, as `typeof Quota`.
 * @param name - `C`'s `static module`.
 * @param methods - The methods the test needs, copied onto the instance.
 */
export function stub<C extends ModuleClass = never>(
  name: C['module'],
  methods: StubMethods<C>,
): StubClass<C> {
  class Stub extends BaseModule {
    public static readonly module: string = name;

    public constructor(app: ConstructorParameters<typeof BaseModule>[0]) {
      super(app);
      Object.assign(this, methods);
    }
  }
  return Stub as unknown as StubClass<C>;
}
