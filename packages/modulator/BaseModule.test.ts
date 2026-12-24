import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { ModuleManager } from './ModuleManager.ts';

class Named extends BaseModule {
  public constructor(public readonly name: string) {
    super(new ModuleManager({}));
  }
}

describe('modulator.BaseModule', () => {
  it('splits name at its last colon', () => {
    const cases = [
      ['Notes', undefined, 'Notes'],
      ['demo:Notes', 'demo', 'Notes'],
      ['brevily:billing:Invoices', 'brevily:billing', 'Invoices'],
    ] as const;
    for (const [name, namespace, moduleName] of cases) {
      const module = new Named(name);
      asserts.assertStrictEquals(module.namespace, namespace);
      asserts.assertStrictEquals(module.moduleName, moduleName);
    }
  });
});
