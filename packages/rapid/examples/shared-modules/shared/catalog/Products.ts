/**
 * `catalog.Products`: the product catalogue. It asks `Pricing` about every
 * price and publishes an event for every change.
 *
 * @module
 */

import { inject } from '@tundralibs/doctor';
import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  file,
  Job,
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
} from '@tundralibs/modulator';
import { FILES, TENANTS } from '../ports.ts';
import { ShopModule } from '../ShopModule.ts';
import { Pricing } from './Pricing.ts';
import {
  Imported,
  NewProduct,
  Product,
  ProductCreated,
  ProductEdited,
  ProductExpired,
  ProductFilter,
  ProductId,
  ProductPatch,
  ProductRemoved,
} from './schemas.ts';

const DRAFT_DAYS = 7;
const LINK_MINUTES = 5;

const ORDER = {
  sku: { '@sku': 'ASC' },
  name: { '@name': 'ASC' },
  price: { '@priceCents': 'ASC' },
  'price:desc': { '@priceCents': 'DESC' },
} as const;

type Row = Omit<Product, 'price'> & { priceCents: number };

const toProduct = (
  { id, sku, name, note, priceCents, status, version }: Row,
): Product => ({
  id,
  sku,
  name,
  note,
  price: priceCents / 100,
  status,
  version,
});

@Module({
  namespace: 'catalog',
  name: 'Products',
  description: 'The product catalogue',
  events: [ProductCreated, ProductEdited, ProductRemoved, ProductExpired],
  asks: [Pricing],
  paging: { size: 20, maxSize: 100 },
})
export class Products extends ShopModule {
  private readonly __files = inject(FILES);
  private readonly __tenants = inject(TENANTS);

  @AccessPoint({
    command: 'catalog.products.list',
    permission: 'products.view',
    effect: 'read',
    summary: 'List products; search looks in the SKU and the name',
    input: { window: paging(), filter: ProductFilter },
    output: page(Product),
  })
  async list(
    { page, size }: ModulePaging,
    { search, status, sort = 'sku' }: ProductFilter,
  ): Promise<ModulePage<Product>> {
    const { data, total } = await this.db.repo('Products').find({
      ...(status === undefined ? {} : { '@status': status }),
      ...(search === undefined ? {} : {
        $or: [
          { '@sku': { $contains: search } },
          { '@name': { $contains: search } },
        ],
      }),
    }, {
      orderBy: ORDER[sort],
      limit: size,
      offset: (page - 1) * size,
      total: true,
    });
    return { kind: 'page', rows: data.map(toProduct), page, size, total };
  }

  @AccessPoint({
    command: 'catalog.products.view',
    permission: 'products.view',
    effect: 'read',
    summary: 'Show one product',
    input: { id: ProductId },
    output: one(Product),
  })
  async view(id: string): Promise<Product> {
    return toProduct(await this.__find(id));
  }

  @AccessPoint({
    command: 'catalog.products.csv',
    permission: 'products.view',
    effect: 'read',
    summary: 'All products as a CSV file',
    input: {},
    output: file(),
  })
  async csv(): Promise<ModuleFile> {
    const rows = this.__all();
    const body = async function* () {
      yield 'sku,name,price,status\n';
      for await (const { sku, name, price, status } of rows) {
        yield `${sku},"${name.replaceAll('"', '""')}",${price},${status}\n`;
      }
    };
    return await Promise.resolve({
      kind: 'file',
      name: 'products.csv',
      type: 'text/csv; charset=utf-8',
      body: body(),
    });
  }

  @AccessPoint({
    command: 'catalog.products.everything',
    permission: 'products.view',
    effect: 'read',
    summary: 'Every product, one after another',
    input: {},
    output: stream(Product),
  })
  async everything(): Promise<ModuleStream<Product>> {
    return await Promise.resolve({ kind: 'stream', rows: this.__all() });
  }

  @AccessPoint({
    command: 'catalog.products.create',
    permission: 'products.create',
    effect: 'change',
    summary: 'Add a draft product',
    input: { product: NewProduct },
    output: one(Product),
  })
  async create(
    { sku, name, price, note = null }: NewProduct,
  ): Promise<Product> {
    const priceCents = await this.ask(Pricing).quote(price);
    const table = this.db.repo('Products');
    // Asked first: a failed insert would end a PostgreSQL transaction.
    if ((await table.count({ '@sku': sku })).count > 0) {
      throw new ModuleError('CONFLICT', 'SKU_TAKEN', `${sku} is taken`, {
        fields: { sku: 'Already in use' },
      });
    }
    const { data } = await table.insert({ sku, name, note, priceCents });
    await this.emit(ProductCreated, { subject: sku });
    return toProduct(data[0]!);
  }

  @AccessPoint({
    command: 'catalog.products.import',
    permission: 'products.create',
    effect: 'change',
    summary: 'Add many products; each one is taken or refused by itself',
    input: { products: Guardian.array(NewProduct).minLength(1).maxLength(100) },
    output: many(Imported),
  })
  async import(products: NewProduct[]): Promise<Imported[]> {
    const results: Imported[] = [];
    for (const product of products) {
      const { sku } = product;
      try {
        results.push({ sku, id: (await this.create(product)).id });
      } catch (error) {
        if (!(error instanceof ModuleError)) throw error;
        results.push({ sku, problem: error.message });
      }
    }
    return results;
  }

  @AccessPoint({
    command: 'catalog.products.edit',
    permission: 'products.edit',
    effect: 'change',
    summary: 'Change some fields of a product',
    input: { id: ProductId, patch: ProductPatch },
    output: one(Product),
  })
  async edit(
    id: string,
    { price, version, ...fields }: ProductPatch,
  ): Promise<Product> {
    const { sku, version: current } = await this.__find(id);
    const set = {
      ...fields,
      ...(price === undefined
        ? {}
        : { priceCents: await this.ask(Pricing).quote(price) }),
      version: current + 1,
    };
    const { count } = await this.db.repo('Products').update(set, {
      '@id': id,
      '@version': version ?? current,
    });
    if (count === 0) {
      throw new ModuleError(
        'CONFLICT',
        'PRODUCT_CHANGED',
        `${sku} is at version ${current} now. Look at it again`,
      );
    }
    await this.emit(ProductEdited, { subject: sku });
    return await this.view(id);
  }

  @AccessPoint({
    command: 'catalog.products.remove',
    permission: 'products.remove',
    effect: 'remove',
    summary: 'Delete a product',
    input: { id: ProductId },
    output: nothing(),
  })
  async remove(id: string): Promise<void> {
    const { sku } = await this.__find(id);
    await this.db.repo('Products').delete({ '@id': id });
    await this.emit(ProductRemoved, { subject: sku });
  }

  @AccessPoint({
    command: 'catalog.products.setPhoto',
    permission: 'products.edit',
    effect: 'change',
    summary: 'Give a product a photo, a PNG or JPEG of at most 1 MB',
    input: {
      id: ProductId,
      photo: upload({ maxSize: 1_000_000, types: ['image/png', 'image/jpeg'] }),
    },
    output: nothing(),
  })
  async setPhoto(id: string, photo: ModuleUpload): Promise<void> {
    await this.__find(id);
    await this.__files.put(`${id}.photo`, photo.body);
    await this.db.repo('Products').update({ photo: photo.type }, { '@id': id });
  }

  @AccessPoint({
    command: 'catalog.products.photo',
    permission: 'products.view',
    effect: 'read',
    summary: "A product's photo",
    input: { id: ProductId },
    output: file(),
  })
  async photo(id: string): Promise<ModuleFile> {
    const { sku, type } = await this.__photo(id);
    return {
      kind: 'file',
      name: `${sku}.${type === 'image/png' ? 'png' : 'jpg'}`,
      type,
      body: await this.__files.get(`${id}.photo`),
    };
  }

  @AccessPoint({
    command: 'catalog.products.photoLink',
    permission: 'products.view',
    effect: 'read',
    summary: `Where to fetch the photo, for ${LINK_MINUTES} minutes`,
    input: { id: ProductId },
    output: link(),
  })
  async photoLink(id: string): Promise<ModuleLink> {
    const { type } = await this.__photo(id);
    const expiresAt = new Date(Date.now() + LINK_MINUTES * 60_000);
    const url = await this.__files.link(`${id}.photo`, expiresAt);
    return { kind: 'link', url, type, expiresAt };
  }

  @Job({ name: 'catalog.expireDrafts', schedule: '0 2 * * *' })
  async expireDrafts(): Promise<{ expired: string[] }> {
    const expired: string[] = [];
    for (const tenant of this.__tenants) {
      expired.push(...await this.askAsSystem(Products, { tenant }).expireOld());
    }
    return { expired };
  }

  /** The drafts of one shop. No access point: only the job calls it. */
  async expireOld(): Promise<string[]> {
    const table = this.db.repo('Products');
    const { data } = await table.find({
      '@status': 'draft',
      '@createdAt': { $lt: new Date(Date.now() - DRAFT_DAYS * 86_400_000) },
    }, { limit: 0 });
    for (const { id, sku } of data) {
      await table.update({ status: 'expired' }, { '@id': id });
      await this.emit(ProductExpired, { subject: sku });
    }
    return data.map(({ sku }) => sku);
  }

  /** What `sku` costs, for a module that sells it. No access point. */
  async costOf(sku: string): Promise<number> {
    const { data } = await this.db.repo('Products').findOne({
      '@sku': sku,
      '@status': 'active',
    });
    if (data) return data.priceCents;
    throw new ModuleError('NOT_FOUND', 'NOT_FOR_SALE', `No ${sku} for sale`);
  }

  private async __find(id: string) {
    const { data } = await this.db.repo('Products').findOne({ '@id': id });
    if (data) return data;
    throw new ModuleError(
      'NOT_FOUND',
      'PRODUCT_NOT_FOUND',
      `There is no product '${id}'`,
    );
  }

  private async __photo(id: string): Promise<{ sku: string; type: string }> {
    const { sku, photo } = await this.__find(id);
    if (photo !== null) return { sku, type: photo };
    throw new ModuleError('NOT_FOUND', 'NO_PHOTO', `${sku} has no photo`);
  }

  /** Read a hundred at a time, as they are asked for. */
  private async *__all(): AsyncGenerator<Product> {
    let after = '';
    while (true) {
      const { data } = await this.db.repo('Products').find(
        { '@sku': { $gt: after } },
        { orderBy: { '@sku': 'ASC' }, limit: 100 },
      );
      yield* data.map(toProduct);
      if (data.length < 100) return;
      after = data.at(-1)!.sku;
    }
  }
}
