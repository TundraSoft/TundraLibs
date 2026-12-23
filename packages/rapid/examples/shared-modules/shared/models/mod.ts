/**
 * The tables, in one norm schema. One transaction can only cover the tables
 * of one handle, so modules that change things together share this one.
 *
 * @module
 */

import { Column, type DbOf, Entity, Schema } from '@tundralibs/norm';
import { Guardian } from '@tundralibs/guardian';

const id = () => Column.uuid().default(() => crypto.randomUUID());
const now = () => Column.timestamp().default(() => new Date());
const tenant = () => Column.varchar(16);

/** Prices are whole cents here and decimals outside. */
const Products = Entity('products', {
  id: id(),
  tenant: tenant(),
  sku: Column.varchar(32),
  name: Column.varchar(120),
  note: Column.text().nullable(),
  priceCents: Column.integer(),
  status: Column.enum(['draft', 'active', 'expired']).default('draft'),
  version: Column.integer().default(1),
  photo: Column.varchar(40).nullable(),
  createdAt: now(),
}, { pk: ['id'], unique: { sku: ['tenant', 'sku'] } });

const Stock = Entity('stock', {
  tenant: tenant(),
  sku: Column.varchar(32),
  onHand: Column.integer(),
}, { pk: ['tenant', 'sku'] });

const Orders = Entity('orders', {
  id: id(),
  tenant: tenant(),
  customer: Column.varchar(64),
  basket: Column.json(Guardian.object({
    lines: Guardian.array(Guardian.object({
      sku: Guardian.string(),
      quantity: Guardian.number(),
    })),
  })),
  totalCents: Column.integer(),
  status: Column.enum(['open', 'paid']).default('open'),
  placedAt: now(),
}, { pk: ['id'] });

const AuditEntries = Entity('audit_entries', {
  id: id(),
  at: now(),
  tenant: tenant(),
  event: Column.varchar(64),
  subject: Column.varchar(64),
  actor: Column.varchar(64),
  app: Column.varchar(32),
}, { pk: ['id'] });

const Reports = Entity('reports', {
  ticket: id(),
  tenant: tenant(),
  askedBy: Column.varchar(64),
  body: Column.text().nullable(),
  askedAt: now(),
}, { pk: ['ticket'] });

/** One row for each job that is running somewhere. Belongs to no tenant. */
const JobLocks = Entity('job_locks', {
  name: Column.varchar(64),
  owner: Column.uuid(),
  expiresAt: Column.timestamp(),
}, { pk: ['name'] });

export const ShopSchema = Schema('Shop', {
  Products,
  Stock,
  Orders,
  AuditEntries,
  Reports,
  JobLocks,
});

/** The connected database, or one transaction of it. */
export type ShopDb = DbOf<typeof ShopSchema>;
