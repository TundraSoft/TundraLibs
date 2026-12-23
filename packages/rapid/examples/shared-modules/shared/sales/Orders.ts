/**
 * `sales.Orders`: takes stock off the shelf and remembers who ordered it.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import {
  AccessPoint,
  Module,
  ModuleError,
  type ModulePage,
  type ModulePaging,
  one,
  page,
  paging,
  permits,
} from '@tundralibs/modulator';
import { Products, Stock } from '../catalog/mod.ts';
import { ShopModule } from '../ShopModule.ts';
import { Lines, Order, OrderId, OrderPaid, OrderPlaced } from './schemas.ts';

/** What one customer may order in a day, whichever app it comes through. */
const DAILY_ORDERS = 5;

type Row = {
  id: string;
  customer: string;
  basket: { lines: Lines };
  totalCents: number;
  status: Order['status'];
};

const toOrder = (
  { id, customer, basket, totalCents, status }: Row,
): Order => ({
  id,
  customer,
  lines: basket.lines,
  total: totalCents / 100,
  status,
});

@Module({
  namespace: 'sales',
  name: 'Orders',
  description: 'Orders and who placed them',
  events: [OrderPlaced, OrderPaid],
  asks: [Products, Stock],
})
export class Orders extends ShopModule {
  @AccessPoint({
    command: 'sales.orders.place',
    permission: 'orders.place',
    effect: 'change',
    summary: 'Order products; all lines or none',
    input: { lines: Lines },
    output: one(Order),
  })
  async place(lines: Lines): Promise<Order> {
    await this.__checkQuota();
    let totalCents = 0;
    for (const { sku, quantity } of lines) {
      totalCents += quantity * await this.ask(Products).costOf(sku);
      // Another module's write. A later line may still fail.
      await this.ask(Stock).reserve(sku, quantity);
    }
    const { data } = await this.db.repo('Orders').insert({
      customer: this.caller!.id,
      basket: { lines },
      totalCents,
    });
    const order = toOrder(data[0]!);
    await this.emit(OrderPlaced, { subject: order.id });
    return order;
  }

  @AccessPoint({
    command: 'sales.orders.list',
    permission: 'orders.view',
    effect: 'read',
    summary: 'Your own orders, or all of them for who may see all',
    input: { window: paging() },
    output: page(Order),
  })
  async list({ page, size }: ModulePaging): Promise<ModulePage<Order>> {
    const { data, total } = await this.db.repo('Orders').find(this.__visible, {
      orderBy: { '@placedAt': 'DESC' },
      limit: size,
      offset: (page - 1) * size,
      total: true,
    });
    return { kind: 'page', rows: data.map(toOrder), page, size, total };
  }

  @AccessPoint({
    command: 'sales.orders.view',
    permission: 'orders.view',
    effect: 'read',
    summary: 'Show one order',
    input: { id: OrderId },
    output: one(Order),
  })
  async view(id: string): Promise<Order> {
    return toOrder(await this.__find(id));
  }

  @AccessPoint({
    command: 'sales.orders.receipt',
    permission: 'orders.view',
    effect: 'read',
    summary: "One line about an order, in the reader's language and time",
    input: { id: OrderId },
    output: one(Guardian.string()),
  })
  async receipt(id: string): Promise<string> {
    const { totalCents, placedAt } = await this.__find(id);
    const { locale = 'en', timeZone = 'UTC' } = this.caller!;
    const total = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'EUR',
    }).format(totalCents / 100);
    const placed = new Intl.DateTimeFormat(locale, {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone,
    }).format(placedAt);
    return `${total} · ${placed}`;
  }

  /** An order was paid for. No access point: only `Payments` calls it. */
  async settle(id: string): Promise<void> {
    const { count } = await this.db.repo('Orders').update(
      { status: 'paid' },
      { '@id': id },
    );
    if (count === 0) {
      throw new ModuleError('NOT_FOUND', 'ORDER_NOT_FOUND', `No order '${id}'`);
    }
    await this.emit(OrderPaid, { subject: id });
  }

  /** Someone else's order looks like one that does not exist. */
  private get __visible() {
    const { caller } = this;
    return permits(caller!, 'orders.all') ? {} : { '@customer': caller!.id };
  }

  private async __find(id: string) {
    const { data } = await this.db.repo('Orders').findOne({
      '@id': id,
      ...this.__visible,
    });
    if (data) return data;
    throw new ModuleError('NOT_FOUND', 'ORDER_NOT_FOUND', `No order '${id}'`);
  }

  private async __checkQuota(): Promise<void> {
    const today = new Date();
    const midnight = today.setUTCHours(0, 0, 0, 0);
    const { count: placed } = await this.db.repo('Orders').count({
      '@customer': this.caller!.id,
      '@placedAt': { $gte: new Date(midnight) },
    });
    if (placed < DAILY_ORDERS) return;
    throw new ModuleError(
      'LIMITED',
      'DAILY_ORDERS',
      `${DAILY_ORDERS} orders a day is the most`,
      { retryAfter: (midnight + 86_400_000 - Date.now()) / 1000 },
    );
  }
}
