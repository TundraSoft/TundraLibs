import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { ModuleManager } from './ModuleManager.ts';

describe('modulator.BaseModule', () => {
  it('reads name from the class and splits it at its last colon', () => {
    const cases = [
      ['Notes', undefined, 'Notes'],
      ['demo:Notes', 'demo', 'Notes'],
      ['brevily:billing:Invoices', 'brevily:billing', 'Invoices'],
    ] as const;
    for (const [name, namespace, moduleName] of cases) {
      class Named extends BaseModule {
        public static readonly module: typeof name = name;
      }
      const module = ModuleManager.from([Named]).getModule(name);
      asserts.assertStrictEquals(module.name, name);
      asserts.assertStrictEquals(module.namespace, namespace);
      asserts.assertStrictEquals(module.moduleName, moduleName);
    }
  });
});
