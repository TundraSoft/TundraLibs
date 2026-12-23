/**
 * The catalogue's inputs, rows and events.
 *
 * @module
 */

import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import { event } from '@tundralibs/modulator';

const text = Guardian.string().trim();
const Name = text.minLength(1, 'Give it a name').maxLength(120);

export const Sku = text.toUpperCase().pattern(
  /^[A-Z0-9-]{3,32}$/,
  'Use 3 to 32 letters, digits or dashes',
);

/** A UUID, so that no other text ever reaches a norm filter. */
export const ProductId = Guardian.string().uuid();
export const ProductName = Name;

export const NewProduct = Guardian.object({
  sku: Sku,
  name: Name,
  price: Guardian.number(),
  note: text.nullable().optional(),
});
export type NewProduct = GuardianInfer<typeof NewProduct>;

/** A field that is left out stays; `note: null` clears the note. */
export const ProductPatch = Guardian.object({
  name: Name.optional(),
  price: Guardian.number().optional(),
  note: text.nullable().optional(),
  status: Guardian.enum(['draft', 'active']).optional(),
  /** The version the change was made from. Left out, the last change wins. */
  version: Guardian.number().integer().optional(),
});
export type ProductPatch = GuardianInfer<typeof ProductPatch>;

export const ProductFilter = Guardian.object({
  search: text.maxLength(60).optional(),
  status: Guardian.enum(['draft', 'active', 'expired']).optional(),
  sort: Guardian.enum(['sku', 'name', 'price', 'price:desc']).optional(),
});
export type ProductFilter = GuardianInfer<typeof ProductFilter>;

export const Product = Guardian.object({
  id: ProductId,
  sku: Guardian.string(),
  name: Guardian.string(),
  note: Guardian.string().nullable(),
  price: Guardian.number(),
  status: Guardian.enum(['draft', 'active', 'expired']),
  version: Guardian.number(),
});
export type Product = GuardianInfer<typeof Product>;

export const Imported = Guardian.object({
  sku: Guardian.string(),
  id: ProductId.optional(),
  problem: Guardian.string().optional(),
});
export type Imported = GuardianInfer<typeof Imported>;

export const StockLevel = Guardian.object({
  sku: Guardian.string(),
  onHand: Guardian.number(),
});
export type StockLevel = GuardianInfer<typeof StockLevel>;

/** What changed. Whose it is and who did it come with the event. */
const Change = Guardian.object({ subject: Guardian.string() });
export const ProductCreated = event('catalog.ProductCreated', Change);
export const ProductEdited = event('catalog.ProductEdited', Change);
export const ProductRemoved = event('catalog.ProductRemoved', Change);
export const ProductExpired = event('catalog.ProductExpired', Change);
export const StockMoved = event('catalog.StockMoved', Change);
