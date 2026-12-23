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
  globex,
  idOf,
  initech,
  send,
  sue,
  withShop,
} from './withShop.ts';

const ORDER = { lines: [{ sku: 'CHAIR-01', quantity: 1 }] };

describe('callers', () => {
  it('staff sign in, and hold what they hold', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const id = await idOf(shop, 'CHAIR-01');
      const remove = async (as: Record<string, string>) =>
        (await send(app, 'DELETE', `/api/products/${id}`, { as })).status;
      asserts.assertEquals([await remove({}), await remove(ben)], [401, 403]);
      asserts.assertEquals(await remove(ada), 204);
    }));

  it('a partner comes with a key', () =>
    withShop(async ({ shop }) => {
      const app = await buildPartners(shop);
      const status = async (as: Record<string, string>) =>
        (await send(app, 'GET', '/offers', { as })).status;
      asserts.assertEquals(
        [await status(acme), await status({ 'x-partner-key': 'guessed' })],
        [200, 401],
      );
    }));

  it('a job is the system, for every shop', () =>
    withShop(async ({ shop, host }) => {
      asserts.assertEquals(await host.runJob('catalog.expireDrafts'), {
        expired: ['CHAIR-12', 'LAMP-12'],
      });
      const { data } = await shop.db.repo('AuditEntries').find({});
      asserts.assertEquals(
        data.map(({ tenant, actor }) => `${tenant} ${actor}`).sort(),
        ['north system', 'south system'],
      );
    }));

  it("one shop never sees or changes another's", () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const chair = `/api/products/${await idOf(shop, 'CHAIR-01')}`;
      const { json } = await send(app, 'GET', '/api/products?limit=100', {
        as: sue,
      });
      asserts.assertEquals(json.length, 12);
      asserts.assert(
        json.every(({ sku }: { sku: string }) => sku.startsWith('LAMP')),
      );
      for (const method of ['GET', 'DELETE']) {
        asserts.assertEquals(
          (await send(app, method, chair, { as: sue })).status,
          404,
        );
      }
      const edit = { as: sue, body: { price: 1 } };
      asserts.assertEquals((await send(app, 'PATCH', chair, edit)).status, 404);
      // The cache keeps the shops apart too.
      const partners = await buildPartners(shop);
      const first = async (as: Record<string, string>) =>
        (await send(partners, 'GET', '/offers', { as })).json[0].sku;
      asserts.assertEquals([await first(acme), await first(initech)], [
        'CHAIR-01',
        'LAMP-01',
      ]);
    }));

  it('a partner sees its own orders, staff see all', () =>
    withShop(async ({ shop }) => {
      const partners = await buildPartners(shop);
      const { json: order } = await send(partners, 'POST', '/orders', {
        as: acme,
        body: ORDER,
      });
      const path = `/orders/${order.id}`;
      const see = async (as: Record<string, string>) => [
        (await send(partners, 'GET', path, { as })).status,
        (await send(partners, 'GET', '/orders', { as })).json.length,
      ];
      asserts.assertEquals([await see(acme), await see(globex)], [
        [200, 1],
        [404, 0],
      ]);
      const app = await buildConsole(shop);
      const { json } = await send(app, 'GET', '/api/orders', { as: ada });
      asserts.assertEquals(json[0].customer, 'partner:acme');
    }));

  it('a narrow module lets a partner reword and nothing else', () =>
    withShop(async ({ shop }) => {
      const app = await buildPartners(shop);
      const path = `/products/${await idOf(shop, 'CHAIR-01')}`;
      const patch = (as: Record<string, string>, body: unknown) =>
        send(app, 'PATCH', path, { as, body });
      const { json } = await patch(acme, { name: 'Oak chair' });
      asserts.assertEquals([json.name, json.price, json.status], [
        'Oak chair',
        10,
        'draft',
      ]);
      asserts.assertEquals((await patch(globex, { name: 'x' })).status, 403);
      const greedy = await patch(acme, { name: 'x', price: 1 });
      asserts.assertEquals(
        [greedy.status, Object.keys(greedy.json.details.fields)],
        [400, ['price']],
      );
      asserts.assertEquals(
        (await send(app, 'DELETE', path, { as: acme })).status,
        403,
      );
    }));

  it('language and time zone come with the caller', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const receipt = async (as: Record<string, string>, sku: string) => {
        const { json } = await send(app, 'POST', '/api/orders', {
          as,
          body: { lines: [{ sku, quantity: 1 }] },
        });
        await shop.db.repo('Orders').update(
          { placedAt: new Date('2026-12-24T20:30:00Z') },
          { '@id': json.id },
        );
        return (await send(app, 'GET', `/api/orders/${json.id}/receipt`, {
          as,
        })).text;
      };
      const english = await receipt(ada, 'CHAIR-01');
      asserts.assertStringIncludes(english, '€10.00');
      asserts.assertMatch(english, /24 December 2026.*20:30/);
      const french = await receipt(sue, 'LAMP-01');
      asserts.assertMatch(french, /10,00\s€/);
      asserts.assertMatch(french, /25 décembre 2026.*02:00/);
    }));

  it('a page leaves out what the caller may not do', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const offered = async (user: string) => {
        const go = await browser(app, user);
        const { text } = await go('GET', '/products');
        const form = await go('GET', '/products/new');
        return [
          text.includes('New product'),
          text.includes('Remove'),
          form.status,
        ];
      };
      asserts.assertEquals(await offered('ada'), [true, true, 200]);
      asserts.assertEquals(await offered('ben'), [false, false, 403]);
    }));

  it('a rate limit in the app and a quota in the module', () =>
    withShop(async ({ shop }) => {
      const app = await buildPartners(shop);
      const path = `/products/${await idOf(shop, 'CHAIR-01')}`;
      const statuses = [];
      for (let i = 0; i < 11; i++) {
        statuses.push((await send(app, 'GET', path, { as: acme })).status);
      }
      asserts.assertEquals(statuses.slice(-2), [200, 429]);
      asserts.assertEquals(
        (await send(app, 'GET', path, { as: globex })).status,
        200,
      );

      const place = () =>
        send(app, 'POST', '/orders', { as: acme, body: ORDER });
      for (let i = 0; i < 5; i++) {
        asserts.assertEquals((await place()).status, 201);
      }
      const sixth = await place();
      asserts.assertEquals([sixth.status, sixth.json.details.code], [
        429,
        'DAILY_ORDERS',
      ]);
      const wait = Number(sixth.headers.get('retry-after'));
      asserts.assert(wait > 0 && wait <= 86_400);
    }));
});
