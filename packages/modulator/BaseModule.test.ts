import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { BaseModule } from './BaseModule.ts';
import { ModuleError } from './errors/mod.ts';

class Named extends BaseModule {
  public constructor(public readonly name: string) {
    super();
  }

  public fire(): void {
    this._emit('fired');
  }

  public fireAndWait(): Promise<this> {
    return this._emitSync('fired');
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

  it('refuses a name with an empty part when it is used', async () => {
    for (const name of ['', ':Notes', 'Notes:', 'a::b']) {
      const module = new Named(name);
      const uses = [
        () => module.namespace,
        () => module.moduleName,
        () => module.fire(),
      ];
      for (const use of uses) {
        const error = asserts.assertThrows(use, ModuleError);
        asserts.assertStrictEquals(error.code, 'INVALID_MODULE_NAME');
        asserts.assertStrictEquals(error.module, name);
      }
      await asserts.assertRejects(() => module.fireAndWait(), ModuleError);
    }
  });
});
