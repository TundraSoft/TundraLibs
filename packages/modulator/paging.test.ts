/**
 * @fileoverview Page sizes: the default, the maximum, and the host's override.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  createHost,
  HostError,
  Module,
  ModuleError,
  type ModulePage,
  type ModulePageSizes,
  type ModulePaging,
  page,
  paging,
} from './mod.ts';

const Row = Guardian.string();

@Module({
  namespace: 't',
  name: 'List',
  description: '',
  paging: { size: 5, maxSize: 50 },
})
class List extends BaseModule {
  @AccessPoint({
    command: 't.list',
    open: true,
    effect: 'read',
    summary: '',
    input: { window: paging() },
    output: page(Row),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<string>> {
    return await Promise.resolve({ kind: 'page', rows: [], page, size });
  }
}

@Module({ namespace: 't', name: 'Plain', description: '' })
class Plain extends List {}

const served = async (
  input: Record<string, unknown>,
  sizes?: ModulePageSizes,
  target = List,
) => {
  const host = createHost({ modules: [target], paging: sizes });
  const { page, size } = await host.command('t.list', input) as ModulePage<
    string
  >;
  return [page, size];
};

const refused = async (input: unknown, sizes?: ModulePageSizes) =>
  (await asserts.assertRejects(
    () => served({ window: input }, sizes),
    ModuleError,
  )).fields;

describe('paging', () => {
  it('fills what the caller leaves out from the module', async () => {
    asserts.assertEquals(await served({}), [1, 5]);
    asserts.assertEquals(await served({ window: { page: '3' } }), [3, 5]);
    asserts.assertEquals(await served({ window: { size: 50 } }), [1, 50]);
  });

  it('is 20 rows, at most 100, for a module that says nothing', async () => {
    asserts.assertEquals(await served({}, undefined, Plain), [1, 20]);
    asserts.assertEquals(await served({}, { maxSize: 7 }, Plain), [1, 7]);
  });

  it('serves the maximum to who asks for more', async () => {
    asserts.assertEquals(await served({ window: { size: 51 } }), [1, 50]);
    asserts.assertEquals(
      await served({ window: { page: 2, size: '9000' } }, { maxSize: 10 }),
      [2, 10],
    );
  });

  it('refuses what is no page', async () => {
    asserts.assertEquals(await refused({ size: 0 }), { size: 'Start at 1' });
    asserts.assertEquals(await refused({ page: 1.5 }), {
      page: 'Use a whole number',
    });
  });

  it('takes the host over the module', async () => {
    asserts.assertEquals(await served({}, { size: 2 }), [1, 2]);
  });

  it('shows the sizes in the spec, and no maximum a client would enforce', () => {
    const host = createHost({ modules: [List], paging: { maxSize: 10 } });
    const { paging, input } = host.spec().modules[0]!.points[0]!;
    asserts.assertEquals(paging, { input: 'window', size: 5, maxSize: 10 });
    const { properties: { window } } = input as {
      properties: { window: { properties: { size: Record<string, unknown> } } };
    };
    asserts.assertEquals(window.properties.size, {
      type: 'integer',
      minimum: 1,
      description: 'More than 10 is served as 10',
      hasDefault: true,
    });
  });

  it('refuses sizes that cannot work, and a page() without paging()', () => {
    for (const sizes of [{ size: 51 }, { size: 0 }, { maxSize: Infinity }]) {
      asserts.assertThrows(
        () => createHost({ modules: [List], paging: sizes }),
        HostError,
        'cannot work',
      );
    }
    @Module({ namespace: 't', name: 'Endless', description: '' })
    class Endless extends BaseModule {
      @AccessPoint({
        command: 't.endless',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: page(Row),
      })
      async list(): Promise<ModulePage<string>> {
        return await Promise.resolve({
          kind: 'page',
          rows: [],
          page: 1,
          size: 1,
        });
      }
    }
    asserts.assertThrows(
      () => createHost({ modules: [Endless] }),
      HostError,
      'needs a paging() input',
    );
  });

  it('operation() describes an access point, and only an access point', () => {
    const host = createHost({ modules: [List] });
    const { command, module, pagingInput } = host.operation(List, 'list')!;
    asserts.assertEquals([command, module, pagingInput], [
      't.list',
      't.List',
      'window',
    ]);
    asserts.assertEquals(host.operation(List, 'as'), undefined);
  });
});
