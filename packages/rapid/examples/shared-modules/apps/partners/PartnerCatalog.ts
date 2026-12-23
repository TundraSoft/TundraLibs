/**
 * `partners.Catalog`: the part of the catalogue only this app offers, in the
 * shape partners want it. Partners hold `partner.reword` and not
 * `products.edit`; this module asks `Products` for the edit, and decides what
 * goes into it.
 *
 * @module
 */

import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import {
  AccessPoint,
  BaseModule,
  many,
  Module,
  one,
} from '@tundralibs/modulator';
import {
  Product,
  ProductId,
  ProductName,
  Products,
} from '../../shared/catalog/mod.ts';

const Offer = Guardian.object({
  sku: Guardian.string(),
  name: Guardian.string(),
  price: Guardian.number(),
});
type Offer = GuardianInfer<typeof Offer>;

const PricedOffer = Guardian.object({
  sku: Guardian.string(),
  name: Guardian.string(),
  price: Guardian.object({
    amount: Guardian.number(),
    currency: Guardian.string(),
  }),
});
type PricedOffer = GuardianInfer<typeof PricedOffer>;

@Module({
  namespace: 'partners',
  name: 'Catalog',
  description: 'What a partner sees of the catalogue and may change in it',
  asks: [Products],
})
export class PartnerCatalog extends BaseModule {
  @AccessPoint({
    command: 'partners.catalog.offers',
    permission: 'products.view',
    effect: 'read',
    summary: 'What is for sale',
    input: {},
    output: many(Offer),
  })
  async offers(): Promise<Offer[]> {
    const { rows } = await this.ask(Products).list(
      { page: 1, size: 100 },
      { status: 'active' },
    );
    return rows.map(({ sku, name, price }) => ({ sku, name, price }));
  }

  @AccessPoint({
    command: 'partners.catalog.pricedOffers',
    permission: 'products.view',
    effect: 'read',
    summary: 'What is for sale, each price with its currency',
    input: {},
    output: many(PricedOffer),
  })
  async pricedOffers(): Promise<PricedOffer[]> {
    return (await this.offers()).map((offer) => ({
      ...offer,
      price: { amount: offer.price, currency: 'EUR' },
    }));
  }

  @AccessPoint({
    command: 'partners.catalog.reword',
    permission: 'partner.reword',
    effect: 'change',
    summary: 'Rename a product, back to draft for staff to see',
    input: { id: ProductId, name: ProductName },
    output: one(Product),
  })
  async reword(id: string, name: string): Promise<Product> {
    return await this.ask(Products).edit(id, { name, status: 'draft' });
  }
}
