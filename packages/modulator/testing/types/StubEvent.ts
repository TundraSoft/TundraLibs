import type { BaseModule } from '../../BaseModule.ts';
import type { ModuleClass } from '../../types/mod.ts';

/** The name of an event the module class `C` can emit. */
export type StubEvent<C extends ModuleClass> = InstanceType<C> extends
  BaseModule<infer E> ? Exclude<keyof E & string, `${string}:${string}` | '*'>
  : never;
