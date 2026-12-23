/**
 * Who may do what: what a real app would keep in a table.
 *
 * @module
 */

import type { ModuleCaller } from '@tundralibs/modulator';

const VIEW = ['products.view', 'stock.view', 'orders.view'];
const ALL = [
  ...VIEW,
  'products.create',
  'products.edit',
  'products.remove',
  'stock.move',
  'orders.place',
  'orders.all',
  'audit.view',
  'reports.use',
];

/** Staff of the two shops. A demo: whoever names themself is believed. */
export const STAFF: ReadonlyMap<string, ModuleCaller> = new Map([
  ['ada', {
    id: 'ada',
    tenant: 'north',
    permissions: ALL,
    locale: 'en-GB',
    timeZone: 'Europe/London',
  }],
  ['ben', { id: 'ben', tenant: 'north', permissions: VIEW }],
  ['sue', {
    id: 'sue',
    tenant: 'south',
    permissions: ALL,
    locale: 'fr-FR',
    timeZone: 'Asia/Kolkata',
  }],
]);

/** Partners by the key they send. */
export const PARTNERS: ReadonlyMap<string, ModuleCaller> = new Map([
  ['demo-acme', {
    id: 'partner:acme',
    tenant: 'north',
    permissions: [
      'products.view',
      'partner.reword',
      'orders.place',
      'orders.view',
    ],
  }],
  ['demo-globex', {
    id: 'partner:globex',
    tenant: 'north',
    permissions: ['products.view', 'orders.place', 'orders.view'],
  }],
  ['demo-initech', {
    id: 'partner:initech',
    tenant: 'south',
    permissions: ['products.view'],
  }],
]);

/** An agent holds a key like a partner, with rights of its own. */
export const AGENTS: ReadonlyMap<string, ModuleCaller> = new Map([
  ['demo-agent', {
    id: 'agent:helper',
    tenant: 'north',
    permissions: ['products.view', 'products.create', 'stock.view'],
  }],
]);
