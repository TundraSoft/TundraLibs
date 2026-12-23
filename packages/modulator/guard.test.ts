/**
 * @fileoverview The checks in front of an access point, called directly.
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
  link,
  Module,
  ModuleError,
  type ModuleLink,
  type ModuleUpload,
  nothing,
  one,
  stream,
  upload,
} from './mod.ts';

const Id = Guardian.string().minLength(2);
const Patch = Guardian.object({
  name: Guardian.string().trim().minLength(1).optional(),
  price: Guardian.number().optional(),
});
type Patch = { name?: string; price?: number };

const calls: unknown[][] = [];

@Module({ namespace: 't', name: 'Items', description: 'Under test' })
class Items extends BaseModule {
  @AccessPoint({
    command: 't.items.edit',
    open: true,
    effect: 'change',
    summary: 'Change one',
    input: { id: Id, patch: Patch },
    output: nothing(),
  })
  async edit(id: string, patch: Patch): Promise<void> {
    calls.push([id, patch]);
    await Promise.resolve();
  }

  @AccessPoint({
    command: 't.items.remove',
    permission: 'items.remove',
    effect: 'remove',
    summary: 'Delete one',
    input: { id: Id },
    output: one(Id),
  })
  async remove(id: string): Promise<string> {
    calls.push([id]);
    return await Promise.resolve(id);
  }
}

/** Overrides a published method without decorating it again. */
@Module({ namespace: 't', name: 'LoudItems', description: 'A subclass' })
class LoudItems extends Items {
  override async remove(id: string): Promise<string> {
    return (await super.remove(id)).toUpperCase();
  }
}

const refusal = async (call: () => Promise<unknown>): Promise<ModuleError> =>
  await asserts.assertRejects(call, ModuleError);

describe('access point checks', () => {
  it('hands the method what the schemas return, not what was sent', async () => {
    calls.length = 0;
    const items = createHost({ modules: [Items] }).get(Items);
    await items.edit('id1', { name: '  Mug ', price: '7.5' as never });
    asserts.assertEquals(calls, [['id1', { name: 'Mug', price: 7.5 }]]);
  });

  it('names each problem after its field and does not run the method', async () => {
    calls.length = 0;
    const items = createHost({ modules: [Items] }).get(Items);
    const error = await refusal(() =>
      items.edit('x', { name: ' ', price: 'dear' as never })
    );
    asserts.assertEquals(error.category, 'INVALID');
    asserts.assertEquals(error.code, 'INPUT_INVALID');
    asserts.assertEquals(Object.keys(error.fields!).sort(), [
      'id',
      'name',
      'price',
    ]);
    asserts.assertEquals(calls, []);
  });

  it('names a problem in full when an argument has the same name', async () => {
    @Module({ namespace: 't', name: 'Twice', description: '' })
    class Twice extends BaseModule {
      @AccessPoint({
        command: 't.twice',
        open: true,
        effect: 'read',
        summary: '',
        input: { name: Id, patch: Patch },
        output: nothing(),
      })
      async run(_name: string, _patch: Patch): Promise<void> {}
    }
    const { fields } = await refusal(() =>
      createHost({ modules: [Twice] }).get(Twice).run('ok', { name: '' })
    );
    asserts.assertEquals(Object.keys(fields!), ['patch.name']);
  });

  it('judges the permission before the input', async () => {
    const items = createHost({ modules: [Items] }).get(Items);
    const unscoped = await refusal(() => items.remove(''));
    asserts.assertEquals(unscoped.category, 'UNPROVEN');
    const forbidden = await refusal(() =>
      items.as({ id: 'bob', permissions: ['items.edit'] }).remove('')
    );
    asserts.assertEquals(forbidden.category, 'FORBIDDEN');
    const invalid = await refusal(() =>
      items.as({ id: 'ada', permissions: ['items.remove'] }).remove('')
    );
    asserts.assertEquals(invalid.category, 'INVALID');
  });

  it('keeps the checks on an override that is not decorated again', async () => {
    const items = createHost({ modules: [LoudItems] }).get(LoudItems);
    asserts.assertEquals(
      (await refusal(() => items.remove('ab'))).category,
      'UNPROVEN',
    );
    asserts.assertEquals(
      await items.as({ id: 'ada', permissions: ['items.remove'] }).remove('ab'),
      'AB',
    );
  });

  it('refuses an input that cannot describe the method', () => {
    @Module({ namespace: 't', name: 'Short', description: '' })
    class Short extends BaseModule {
      @AccessPoint({
        command: 't.short',
        open: true,
        effect: 'read',
        summary: '',
        input: { a: Id },
        output: nothing(),
      })
      async both(_a: string, _b: string): Promise<void> {}
    }
    @Module({ namespace: 't', name: 'Numbered', description: '' })
    class Numbered extends BaseModule {
      @AccessPoint({
        command: 't.numbered',
        open: true,
        effect: 'read',
        summary: '',
        input: { b: Id, 1: Id },
        output: nothing(),
      })
      async both(_b: string, _one: string): Promise<void> {}
    }
    asserts.assertThrows(
      () => createHost({ modules: [Short] }),
      HostError,
      'takes 2 arguments',
    );
    asserts.assertThrows(
      () => createHost({ modules: [Numbered] }),
      HostError,
      'cannot be a number',
    );
  });

  it('refuses a point with no permission, or with both, unless told not to', async () => {
    @Module({ namespace: 't', name: 'Forgot', description: '' })
    class Forgot extends BaseModule {
      @AccessPoint({
        command: 't.forgot',
        effect: 'read',
        summary: '',
        input: {},
        output: nothing(),
      })
      async run(): Promise<void> {}
    }
    @Module({ namespace: 't', name: 'Both', description: '' })
    class Both extends BaseModule {
      @AccessPoint({
        command: 't.both',
        permission: 'x',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: nothing(),
      })
      async run(): Promise<void> {}
    }
    asserts.assertThrows(
      () => createHost({ modules: [Forgot] }),
      HostError,
      't.forgot has no permission',
    );
    await createHost({ modules: [Forgot], requirePermission: false })
      .get(Forgot).run();
    asserts.assertThrows(
      () => createHost({ modules: [Both] }),
      HostError,
      'both a permission and open',
    );
  });

  it('judges a declared permission even when none is required', async () => {
    const items = createHost({ modules: [Items], requirePermission: false })
      .get(Items);
    asserts.assertEquals(
      (await refusal(() => items.remove('ab'))).category,
      'UNPROVEN',
    );
  });

  it('checks parameters and the answer at compile time', () => {
    class Typed extends BaseModule {
      // @ts-expect-error -- no schema in `input` returns a number
      @AccessPoint({
        command: 't.a',
        open: true,
        effect: 'read',
        summary: '',
        input: { id: Id },
        output: nothing(),
      })
      async a(_id: number): Promise<void> {}

      // @ts-expect-error -- the output promises a string
      @AccessPoint({
        command: 't.b',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: one(Id),
      })
      async b(): Promise<number> {
        return await Promise.resolve(1);
      }

      // @ts-expect-error -- a stream gives rows, not a list
      @AccessPoint({
        command: 't.c',
        open: true,
        effect: 'read',
        summary: '',
        input: {},
        output: stream(Id),
      })
      async c(): Promise<string[]> {
        return await Promise.resolve([]);
      }

      // @ts-expect-error -- an optional upload can be missing
      @AccessPoint({
        command: 't.d',
        open: true,
        effect: 'change',
        summary: '',
        input: {
          photo: upload({ maxSize: 1, types: ['image/*'], optional: true }),
        },
        output: nothing(),
      })
      async d(_photo: ModuleUpload): Promise<void> {}

      @AccessPoint({
        command: 't.e',
        open: true,
        effect: 'change',
        summary: '',
        input: { photo: upload({ maxSize: 1, types: ['image/*'] }) },
        output: link(),
      })
      async e(photo: ModuleUpload): Promise<ModuleLink> {
        return await Promise.resolve({ kind: 'link', url: photo.name });
      }
    }
    asserts.assertThrows(() => createHost({ modules: [Typed] }), HostError);
  });
});
