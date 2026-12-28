import type { MethodName, ModuleClass } from '../../types/mod.ts';
import type { StubClass } from './StubClass.ts';

/** Some of `C`'s public methods; `this` in one is the stand-in. */
export type StubMethods<C extends ModuleClass> =
  & Partial<Pick<InstanceType<C>, MethodName<InstanceType<C>>>>
  & ThisType<InstanceType<StubClass<C>>>;
