/**
 * What a partner may reach, and the payment provider's webhook.
 *
 * @module
 */

import { DELETE, GET, PATCH, POST, rawBody } from '@tundralibs/rapid/bridge';
import { header } from '@tundralibs/rapid/binders';
import { rateLimit } from '@tundralibs/rapid/middlewares';
import { Products } from '../../shared/catalog/mod.ts';
import { Orders, Payments } from '../../shared/sales/mod.ts';
import { PartnerCatalog } from './PartnerCatalog.ts';

export const routesOf = () => [
  // One answer for each caller for ten seconds; the bridge fills in the key.
  GET('/offers', PartnerCatalog, 'offers', { cache: { seconds: 10 } }),
  GET('/offers', PartnerCatalog, 'pricedOffers', { version: 'v2' }),
  GET('/products/:id:', Products, 'view', {
    middleware: [
      rateLimit({
        max: 10,
        window: 60,
        key: (ctx) => (ctx.auth as { id?: string })?.id ?? 'nobody',
      }),
    ],
  }),
  PATCH('/products/:id:', PartnerCatalog, 'reword'),
  // Added by mistake: no partner holds the permission, so it answers 403.
  DELETE('/products/:id:', Products, 'remove'),

  POST('/orders', Orders, 'place', { status: 201 }),
  GET('/orders', Orders, 'list'),
  GET('/orders/:id:', Orders, 'view'),

  POST('/hooks/payments', Payments, 'receive', {
    from: { body: rawBody(), signature: header('x-signature') },
  }),
];
