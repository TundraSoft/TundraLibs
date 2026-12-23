/**
 * @fileoverview The upload input: what is refused before the method runs,
 * and what is refused while it reads.
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  bytesOf,
  createHost,
  HostError,
  Module,
  ModuleError,
  type ModuleUpload,
  type ModuleUploadLimits,
  one,
  upload,
} from './mod.ts';

const reached: string[] = [];

@Module({ namespace: 't', name: 'Photos', description: '' })
class Photos extends BaseModule {
  @AccessPoint({
    command: 't.photos.add',
    open: true,
    effect: 'change',
    summary: '',
    input: {
      photo: upload({ maxSize: 4, types: ['image/*', 'text/csv'] }),
      thumb: upload({ maxSize: 4, types: ['*/*'], optional: true }),
    },
    output: one(Guardian.string()),
  })
  async add(photo: ModuleUpload, thumb?: ModuleUpload): Promise<string> {
    reached.push(photo.name);
    const bytes = await bytesOf(photo.body);
    return `${photo.name} ${photo.size} ${bytes.join('')} ${thumb?.name}`;
  }

  @AccessPoint({
    command: 't.photos.twice',
    open: true,
    effect: 'change',
    summary: '',
    input: { photo: upload({ maxSize: 4, types: ['*/*'] }) },
    output: one(Guardian.string()),
  })
  async twice(photo: ModuleUpload): Promise<string> {
    await bytesOf(photo.body);
    return `${await bytesOf(photo.body)}`;
  }
}

const host = createHost({ modules: [Photos] });
const add = (photo: unknown, thumb?: unknown) =>
  host.command('t.photos.add', { photo, thumb });
const problem = async (photo: unknown) => {
  const { category, fields } = await asserts.assertRejects(
    () => add(photo),
    ModuleError,
  );
  asserts.assertEquals(category, 'INVALID');
  return fields;
};
const png = (body: unknown, size?: number) => ({
  name: 'a.png',
  type: 'image/png',
  size,
  body,
});
async function* pieces(...sizes: number[]) {
  for (const size of sizes) yield await Promise.resolve(new Uint8Array(size));
}

describe('upload', () => {
  it('hands over a web File, bytes or a stream', async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    asserts.assertEquals(
      await add(new File([bytes], 'a.png', { type: 'image/png' })),
      'a.png 3 123 undefined',
    );
    asserts.assertEquals(await add(png(bytes)), 'a.png 3 123 undefined');
    asserts.assertEquals(
      await add(png(new Blob([bytes]).stream()), png(bytes)),
      'a.png undefined 123 a.png',
    );
  });

  it('refuses a type that is not listed, whatever its case or parameters', async () => {
    asserts.assertEquals(
      await problem({ ...png(''), type: 'application/pdf' }),
      { photo: 'Send one of these types: image/*, text/csv' },
    );
    asserts.assertEquals(
      await problem({ ...png(''), type: 'imagery/png' }),
      { photo: 'Send one of these types: image/*, text/csv' },
    );
    await add({ ...png(''), type: 'Text/CSV; charset=utf-8' });
  });

  it('refuses a declared or known size above the maximum before the method runs', async () => {
    reached.length = 0;
    const tooLarge = { photo: 'Send at most 4 bytes' };
    asserts.assertEquals(await problem(png(pieces(1), 5)), tooLarge);
    asserts.assertEquals(await problem(png(new Uint8Array(5), 1)), tooLarge);
    asserts.assertEquals(reached, []);
  });

  it('refuses while reading a body longer than the maximum or than it said', async () => {
    reached.length = 0;
    asserts.assertEquals(await problem(png(pieces(3, 3))), {
      photo: 'Send at most 4 bytes',
    });
    asserts.assertEquals(await problem(png(pieces(1, 2), 2)), {
      photo: 'The file is longer than the 2 bytes it said',
    });
    asserts.assertEquals(reached, ['a.png', 'a.png']);
  });

  it('refuses what is no file, and a missing one unless it is optional', async () => {
    for (const bad of [undefined, null, 'a.png', {}, png(7), png('', -1)]) {
      asserts.assertEquals(await problem(bad), { photo: 'Send a file' });
    }
  });

  it('is read once', async () => {
    await asserts.assertRejects(
      () => host.command('t.photos.twice', { photo: png('a') }),
      HostError,
      "The upload 'photo' was read before",
    );
  });

  it('is in the spec with its limits', () => {
    const { input, uploads } = host.spec().modules[0]!.points[0]!;
    asserts.assertEquals(uploads, {
      photo: { maxSize: 4, types: ['image/*', 'text/csv'] },
      thumb: { maxSize: 4, types: ['*/*'] },
    });
    asserts.assertEquals(input, {
      type: 'object',
      properties: {
        photo: { type: 'string', format: 'binary' },
        thumb: { type: 'string', format: 'binary' },
      },
      required: ['photo'],
      additionalProperties: false,
    });
  });

  it('refuses limits that cannot work when the host is made', () => {
    const limits: ModuleUploadLimits[] = [
      { maxSize: 0, types: ['image/*'] },
      { maxSize: 1.5, types: ['image/*'] },
      { maxSize: 1, types: [] },
      { maxSize: 1, types: ['png'] },
    ];
    for (const bad of limits) {
      @Module({ namespace: 't', name: 'Bad', description: '' })
      class Bad extends BaseModule {
        @AccessPoint({
          command: 't.bad',
          open: true,
          effect: 'change',
          summary: '',
          input: { photo: upload(bad) },
          output: one(Guardian.string()),
        })
        async run(photo?: ModuleUpload): Promise<string> {
          return await Promise.resolve(photo!.name);
        }
      }
      asserts.assertThrows(
        () => createHost({ modules: [Bad] }),
        HostError,
        "t.bad: 'photo'",
      );
    }
  });
});
