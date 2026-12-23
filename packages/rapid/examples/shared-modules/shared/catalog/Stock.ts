/**
 * `catalog.Stock`: how many of each product are on the shelf.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  many,
  Module,
  ModuleError,
  one,
} from '@tundralibs/modulator';
import { ShopModule } from '../ShopModule.ts';
import { Sku, StockLevel, StockMoved } from './schemas.ts';

const Quantity = Guardian.number().integer().min(1).max(10_000);

@Module({
  namespace: 'catalog',
  name: 'Stock',
  description: 'How many of each product are on the shelf',
  events: [StockMoved],
})
export class Stock extends ShopModule {
  @AccessPoint({
    command: 'catalog.stock.list',
    permission: 'stock.view',
    effect: 'read',
    summary: 'What is on the shelf, by SKU',
    input: {},
    output: many(StockLevel),
  })
  async list(): Promise<StockLevel[]> {
    const { data } = await this.db.repo('Stock').find({}, {
      orderBy: { '@sku': 'ASC' },
      limit: 0,
    });
    return data.map(({ sku, onHand }) => ({ sku, onHand }));
  }

  @AccessPoint({
    command: 'catalog.stock.receive',
    permission: 'stock.move',
    effect: 'change',
    summary: 'Put more of a product on the shelf',
    input: { sku: Sku, quantity: Quantity },
    output: one(StockLevel),
  })
  async receive(sku: string, quantity: number): Promise<StockLevel> {
    return await this.__move(sku, quantity);
  }

  @AccessPoint({
    command: 'catalog.stock.reserve',
    permission: 'stock.move',
    effect: 'change',
    summary: 'Take some of a product off the shelf',
    input: { sku: Sku, quantity: Quantity },
    output: one(StockLevel),
  })
  async reserve(sku: string, quantity: number): Promise<StockLevel> {
    return await this.__move(sku, -quantity);
  }

  private async __move(sku: string, by: number): Promise<StockLevel> {
    const table = this.db.repo('Stock');
    const { data } = await table.findOne({ '@sku': sku });
    const onHand = (data?.onHand ?? 0) + by;
    if (onHand < 0) {
      throw new ModuleError(
        'CONFLICT',
        'OUT_OF_STOCK',
        `Only ${data?.onHand ?? 0} of ${sku} left`,
      );
    }
    if (data === undefined || data === null) {
      await table.insert({ sku, onHand });
    } else await table.update({ onHand }, { '@sku': sku });
    await this.emit(StockMoved, { subject: sku });
    return { sku, onHand };
  }
}
