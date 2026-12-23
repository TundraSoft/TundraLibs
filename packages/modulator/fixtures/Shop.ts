/**
 * @fileoverview One module with an operation of every kind, for the tests of
 * both deliveries.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  bytesOf,
  file,
  link,
  many,
  Module,
  ModuleError,
  type ModuleFile,
  type ModuleLink,
  type ModulePage,
  type ModulePaging,
  type ModuleStream,
  type ModuleUpload,
  nothing,
  one,
  page,
  paging,
  stream,
  upload,
} from '../mod.ts';

const text = Guardian.string();
const Patch = Guardian.object({
  name: text.minLength(2).optional(),
  note: text.nullable().optional(),
  price: Guardian.number().min(0).optional(),
  live: Guardian.boolean().optional(),
  tags: Guardian.array(text).optional(),
});
type Patch = {
  name?: string;
  note?: string | null;
  price?: number;
  live?: boolean;
  tags?: string[];
};
const Row = Guardian.object({ sku: text });

/** Everyone who may do everything in {@link Shop}. */
export const STAFF = { id: 'ada', permissions: ['shop.edit', 'shop.remove'] };

@Module({ namespace: 'shop', name: 'Shop', description: 'Everything' })
export class Shop extends BaseModule {
  /** Every `remove` so far. */
  readonly removed: string[] = [];

  /** Whether the export stream breaks after its first row. */
  readonly faults = new Set<'export'>();

  @AccessPoint({
    command: 'shop.edit',
    permission: 'shop.edit',
    effect: 'change',
    summary: 'Change a product',
    input: { id: text, patch: Patch },
    output: one(Guardian.unknown()),
  })
  async edit(id: string, patch: Patch): Promise<unknown> {
    if (id === 'busy') {
      throw new ModuleError('LIMITED', 'BUSY', 'Too many edits', {
        retryAfter: 2.5,
      });
    }
    if (id === 'broken') throw new Error('a fault');
    return await Promise.resolve({ id, patch });
  }

  @AccessPoint({
    command: 'shop.create',
    open: true,
    effect: 'change',
    summary: 'Add a product',
    input: {
      product: Guardian.object({ sku: text, name: text }),
      name: text.optional(),
      yes: Guardian.boolean().optional(),
    },
    output: one(Guardian.unknown()),
  })
  async create(
    product: { sku: string; name: string },
    name?: string,
    yes?: boolean,
  ): Promise<unknown> {
    return await Promise.resolve({ product, name, yes });
  }

  @AccessPoint({
    command: 'shop.remove',
    permission: 'shop.remove',
    effect: 'remove',
    summary: 'Delete a product',
    input: { id: text },
    output: nothing(),
  })
  async remove(id: string): Promise<void> {
    this.removed.push(id);
    await Promise.resolve();
  }

  @AccessPoint({
    command: 'shop.list',
    open: true,
    effect: 'read',
    summary: 'List products',
    input: { window: paging() },
    output: page(Row),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<{ sku: string }>> {
    const rows = [{ sku: 'A' }, { sku: 'B' }].slice(0, size);
    return await Promise.resolve({ kind: 'page', rows, page, size, total: 5 });
  }

  @AccessPoint({
    command: 'shop.names',
    open: true,
    effect: 'read',
    summary: 'The names',
    input: {},
    output: many(text),
  })
  async names(): Promise<string[]> {
    return await Promise.resolve(['Mug', 'Cup']);
  }

  @AccessPoint({
    command: 'shop.export',
    open: true,
    effect: 'read',
    summary: 'Every product',
    input: {},
    output: stream(Row),
  })
  async export(): Promise<ModuleStream<{ sku: string }>> {
    const { faults } = this;
    const rows = async function* () {
      yield await Promise.resolve({ sku: 'A' });
      if (faults.has('export')) throw new Error('a fault');
      yield { sku: 'B' };
    };
    return await Promise.resolve({ kind: 'stream', rows: rows() });
  }

  @AccessPoint({
    command: 'shop.file',
    open: true,
    effect: 'read',
    summary: 'A file of some type',
    input: { type: text },
    output: file(),
  })
  async file(type: string): Promise<ModuleFile> {
    const body = new Uint8Array([104, 105]);
    return await Promise.resolve({ kind: 'file', name: 'a b.bin', type, body });
  }

  @AccessPoint({
    command: 'shop.photo',
    open: true,
    effect: 'read',
    summary: 'Where the photo is',
    input: {},
    output: link(),
  })
  async photo(): Promise<ModuleLink> {
    return await Promise.resolve({
      kind: 'link',
      url: 'https://files.example/a.png',
      type: 'image/png',
    });
  }

  @AccessPoint({
    command: 'shop.photo.set',
    open: true,
    effect: 'change',
    summary: 'Send a photo',
    input: { photo: upload({ maxSize: 5, types: ['text/plain'] }) },
    output: one(text),
  })
  async setPhoto({ name, type, body }: ModuleUpload): Promise<string> {
    return `${name} ${type} ${new TextDecoder().decode(await bytesOf(body))}`;
  }
}
