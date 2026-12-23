/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { buildConsole } from '../apps/console/app.ts';
import { buildPartners } from '../apps/partners/app.ts';
import {
  acme,
  ada,
  ben,
  browser,
  idOf,
  PNG,
  send,
  withShop,
} from './withShop.ts';

describe('pages', () => {
  it('a page from one operation, which is JSON under /api', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const go = await browser(app, 'ada');
      const { headers, text } = await go('GET', '/products?page=3');
      asserts.assertStringIncludes(headers.get('content-type')!, 'text/html');
      asserts.assertStringIncludes(text, '<title>Shop</title>');
      asserts.assertStringIncludes(text, 'Page 3, 12 products');
      asserts.assertStringIncludes(text, 'CHAIR-11');
      asserts.assertFalse(text.includes('CHAIR-10'));
    }));

  it('a refused form comes back with what was typed', () =>
    withShop(async ({ shop }) => {
      const go = await browser(await buildConsole(shop), 'ada');
      await go('GET', '/products/new');
      const { status, text } = await go('POST', '/products', {
        sku: 'chair-01',
        name: 'Mine',
        price: '5',
      });
      asserts.assertEquals(status, 200);
      asserts.assertStringIncludes(text, 'role="alert">CHAIR-01 is taken');
      asserts.assertStringIncludes(text, '<em>Already in use</em>');
      asserts.assertStringIncludes(text, 'value="Mine"');
    }));

  it('a post redirects, and the next page says what happened', () =>
    withShop(async ({ shop }) => {
      const go = await browser(await buildConsole(shop), 'ada');
      await go('GET', '/products/new');
      const made = await go('POST', '/products', {
        sku: 'stool-1',
        name: 'Stool',
        price: '5',
      });
      asserts.assertEquals([made.status, made.headers.get('location')], [
        302,
        '/products',
      ]);
      const next = await go('GET', '/products');
      asserts.assertStringIncludes(next.text, 'role="status">STOOL-1 created');
      const again = await go('GET', '/products');
      asserts.assertFalse(again.text.includes('STOOL-1 created'));

      const id = await idOf(shop, 'STOOL-1');
      const removed = await go('POST', `/products/${id}/remove`, {});
      asserts.assertEquals(
        [removed.status, removed.headers.get('location')],
        [302, '/products'],
      );
      asserts.assertStringIncludes(
        (await go('GET', '/products')).text,
        'Removed',
      );
    }));

  it('a cache header', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}/photo`;
      const photo = new File([PNG], 'a.png', { type: 'image/png' });
      await send(app, 'POST', path, { as: ada, form: { photo } });
      const { headers } = await send(app, 'GET', path, { as: ada });
      asserts.assertEquals(
        headers.get('cache-control'),
        'private, max-age=60',
      );
    }));

  it('a header made from the result', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}`;
      const version = async () =>
        (await send(app, 'GET', path, { as: ada })).headers
          .get('x-product-version');
      asserts.assertEquals(await version(), '1');
      await send(app, 'PATCH', path, { as: ada, body: { price: 11 } });
      asserts.assertEquals(await version(), '2');
    }));

  it('two versions of one path', () =>
    withShop(async ({ shop }) => {
      const app = await buildPartners(shop);
      const price = async (version: Record<string, string>) =>
        (await send(app, 'GET', '/offers', { as: { ...acme, ...version } }))
          .json[0].price;
      asserts.assertEquals(await price({}), 10);
      asserts.assertEquals(await price({ 'x-api-version': 'v2' }), {
        amount: 10,
        currency: 'EUR',
      });
    }));

  it('a page composed from several operations', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      await send(app, 'POST', '/api/orders', {
        as: ada,
        body: { lines: [{ sku: 'CHAIR-01', quantity: 2 }] },
      });
      const ask = async (path: string, as: Record<string, string>) => {
        const { status, text } = await send(app, 'GET', path, { as });
        return { status, has: (what: string) => text.includes(what) };
      };
      const page = await ask('/', ada);
      asserts.assert(page.has('<li>CHAIR-01: 8</li>'));
      asserts.assert(page.has('<li>ada: 20, open</li>'));
      // The changes come after the page, in a request of their own.
      asserts.assertFalse(page.has('sales.OrderPlaced'));
      asserts.assert(page.has('/?parts=changes'));
      asserts.assert(
        (await ask('/?parts=changes', ada)).has('sales.OrderPlaced'),
      );

      // Ben may not see the audit: no heading, and no way around it.
      const bens = await ask('/', ben);
      asserts.assertEquals(
        [bens.status, bens.has('Stock</h2>'), bens.has('Changes</h2>')],
        [200, true, false],
      );
      asserts.assertFalse(
        (await ask('/?parts=changes', ben)).has('sales.OrderPlaced'),
      );

      // A part of the page and nothing else.
      for (const path of ['/dashboard/orders', '/api/dashboard/orders']) {
        asserts.assertEquals((await ask(path, ada)).status, 404);
      }
    }));
});
