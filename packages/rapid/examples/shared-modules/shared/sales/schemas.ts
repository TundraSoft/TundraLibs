/**
 * The orders' inputs, rows and events.
 *
 * @module
 */

import { Guardian, type GuardianInfer } from '@tundralibs/guardian';
import { event } from '@tundralibs/modulator';
import { Sku } from '../catalog/mod.ts';

const Line = Guardian.object({
  sku: Sku,
  quantity: Guardian.number().integer().min(1).max(100),
});
export const Lines = Guardian.array(Line).minLength(1, 'Order something')
  .maxLength(20);
export type Lines = GuardianInfer<typeof Lines>;

export const OrderId = Guardian.string().uuid();
export const Order = Guardian.object({
  id: OrderId,
  customer: Guardian.string(),
  lines: Lines,
  total: Guardian.number(),
  status: Guardian.enum(['open', 'paid']),
});
export type Order = GuardianInfer<typeof Order>;

const Change = Guardian.object({ subject: OrderId });
export const OrderPlaced = event('sales.OrderPlaced', Change);
export const OrderPaid = event('sales.OrderPaid', Change);
