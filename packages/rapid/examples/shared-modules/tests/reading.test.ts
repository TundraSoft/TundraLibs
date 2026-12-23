/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { buildConsole } from '../apps/console/app.ts';
import { buildPartners } from '../apps/partners/app.ts';
import { acme, ada, idOf, send, withShop } from './withShop.ts';

const skus = (rows: { sku: string }[]) => rows.map(({ sku }) => sku);

describe('reading', () => {
  it('one record', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const id = await idOf(shop, 'CHAIR-01');
      const { json } = await send(app, 'GET', `/api/products/${id}`, {
        as: ada,
      });
      asserts.assertEquals(json, {
        id,
        sku: 'CHAIR-01',
        name: 'Chair number 1',
        note: null,
        price: 10,
        status: 'active',
        version: 1,
      });
    }));

  it('a paged list, with a size above the maximum lowered to it', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const page = async (query: string) => {
        const { headers, json } = await send(
          app,
          'GET',
          `/api/products${query}`,
          { as: ada },
        );
        return [
          json.length,
          ...['x-page-number', 'x-page-size', 'x-total-rows']
            .map((name) => headers.get(name)),
        ];
      };
      asserts.assertEquals(await page(''), [5, '1', '5', '12']);
      asserts.assertEquals(await page('?page=3'), [2, '3', '5', '12']);
      asserts.assertEquals(await page('?limit=500'), [12, '1', '100', '12']);
    }));

  it('sort, filter and search', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const list = async (query: string) =>
        skus(
          (await send(app, 'GET', `/api/products?${query}`, { as: ada })).json,
        );
      asserts.assertEquals(await list('sort=price:desc&limit=2'), [
        'CHAIR-12',
        'CHAIR-11',
      ]);
      asserts.assertEquals(await list('status=draft'), ['CHAIR-12']);
      asserts.assertEquals(await list('search=number%201&sort=price'), [
        'CHAIR-01',
        'CHAIR-10',
        'CHAIR-11',
        'CHAIR-12',
      ]);
      // A wildcard that was typed is only a character.
      await shop.db.repo('Products').update(
        { name: '50% wool' },
        { '@sku': 'CHAIR-03' },
      );
      asserts.assertEquals(await list('search=%25'), ['CHAIR-03']);
    }));

  it('a whole list as a stream', () =>
    withShop(async ({ shop }) => {
      await shop.db.repo('Products').insert(
        Array.from({ length: 250 }, (_, i) => ({
          tenant: 'north',
          sku: `BULK-${String(i).padStart(3, '0')}`,
          name: 'Bulk',
          priceCents: 100,
        })),
      );
      const app = await buildConsole(shop);
      const { headers, text } = await send(app, 'GET', '/api/products.ndjson', {
        as: ada,
      });
      asserts.assertEquals(headers.get('content-type'), 'application/x-ndjson');
      const rows = text.trimEnd().split('\n').map((line) => JSON.parse(line));
      asserts.assertEquals(new Set(skus(rows)).size, 262);
    }));

  it('a different shape for another app', () =>
    withShop(async ({ shop }) => {
      const partners = await buildPartners(shop);
      const { json } = await send(partners, 'GET', '/offers', { as: acme });
      asserts.assertEquals(json.length, 11);
      asserts.assertEquals(json[0], {
        sku: 'CHAIR-01',
        name: 'Chair number 1',
        price: 10,
      });
    }));
});
