import type { BaseModule } from '../BaseModule.ts';
import type { ModuleClass, ModuleOptions } from '../types/mod.ts';
import { recordModule } from './registry.ts';

/** Name and describe a module class. A host mounts only classes that carry it. */
export function Module(options: ModuleOptions): <T extends BaseModule>(
  target: ModuleClass<T>,
  context: ClassDecoratorContext,
) => void {
  return (target) => recordModule(target, options);
}
