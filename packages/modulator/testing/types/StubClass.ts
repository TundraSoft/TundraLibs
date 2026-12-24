import type { BaseModule } from '../../BaseModule.ts';
import type { MethodName, ModuleClass } from '../../types/mod.ts';

/**
 * A stand-in for the module class `C`: its name, its events and the types of
 * all its public methods, given or not.
 */
export type StubClass<C extends ModuleClass> =
  & (abstract new (
    // deno-lint-ignore no-explicit-any
    app: any,
  ) =>
    & (InstanceType<C> extends BaseModule<infer E> ? BaseModule<E>
      : BaseModule)
    & Pick<InstanceType<C>, MethodName<InstanceType<C>>>)
  & { readonly module: C['module'] };
