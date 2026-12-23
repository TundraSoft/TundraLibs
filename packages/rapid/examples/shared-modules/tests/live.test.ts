/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { buildConsole } from '../apps/console/app.ts';
import { buildPartners } from '../apps/partners/app.ts';
import { databaseLock, openDatabase } from '../shared/database.ts';
import { DEMO_PAYMENT_SECRET } from '../shared/host.ts';
import { hmacSign } from '../shared/hmac.ts';
import { acme, ada, send, withShop } from './withShop.ts';

const ORDER = { lines: [{ sku: 'CHAIR-01', quantity: 1 }] };

describe('live and long', () => {
  it('events reach other modules, and the audit names person and app', () =>
    withShop(async ({ shop }) => {
      const partners = await buildPartners(shop);
      const console_ = await buildConsole(shop);
      await send(partners, 'POST', '/orders', { as: acme, body: ORDER });
      await send(console_, 'POST', '/api/products', {
        as: ada,
        body: { sku: 'stool-1', name: 'Stool', price: 5 },
      });
      const { json } = await send(console_, 'GET', '/api/audit', { as: ada });
      asserts.assertEquals(
        json.map((e: Record<string, string>) =>
          `${e['event']} ${e['actor']} ${e['app']}`
        ).sort(),
        [
          'catalog.ProductCreated ada console',
          'catalog.StockMoved partner:acme partners',
          'sales.OrderPlaced partner:acme partners',
        ],
      );
    }));

  it('a live update reaches the browsers of its own shop', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      app.option('server')!.port = 47539;
      await app.start();
      const watch = async (user: string, channel: string) => {
        const socket = new WebSocket(`ws://localhost:47539/ws`, {
          headers: { cookie: `user=${user}` },
          // deno-lint-ignore no-explicit-any -- each runtime types this its own way
        } as any);
        const got: unknown[] = [];
        const joined = new Promise<boolean>((resolve) => {
          socket.onmessage = ({ data }) => {
            const frame = JSON.parse(data);
            if (frame.type === 'msg') got.push(frame.data);
            else resolve(frame.type === 'subscribed');
          };
        });
        await new Promise((resolve) => socket.onopen = resolve);
        socket.send(JSON.stringify({ id: '1', type: 'sub', channel }));
        return { got, joined: await joined, socket };
      };
      const north = await watch('ada', 'stock:north');
      const south = await watch('sue', 'stock:south');
      const nosy = await watch('sue', 'stock:north');
      try {
        asserts.assertEquals(
          [north, south, nosy].map(({ joined }) => joined),
          [true, true, false],
        );
        await send(app, 'POST', '/api/stock', {
          as: ada,
          body: { sku: 'CHAIR-01', quantity: 3 },
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
        asserts.assertEquals(
          [north.got, south.got, nosy.got],
          [
            [{
              event: 'catalog.StockMoved',
              payload: { subject: 'CHAIR-01' },
            }],
            [],
            [],
          ],
        );
      } finally {
        for (const { socket } of [north, south, nosy]) socket.close();
        await app.stop();
      }
    }));

  it('a long task gives a ticket, and a job does the work', () =>
    withShop(async ({ shop, host }) => {
      const app = await buildConsole(shop);
      await send(app, 'POST', '/api/orders', { as: ada, body: ORDER });
      const asked = await send(app, 'POST', '/api/reports', { as: ada });
      asserts.assertEquals([asked.status, asked.json.status], [202, 'waiting']);
      const at = asked.headers.get('location')!;
      asserts.assertEquals(
        (await send(app, 'GET', `${at}/file`, { as: ada })).status,
        409,
      );
      asserts.assertEquals(await host.runJob('platform.buildReports'), {
        built: 1,
      });
      asserts.assertEquals(
        (await send(app, 'GET', at, { as: ada })).json.status,
        'ready',
      );
      asserts.assertEquals(
        (await send(app, 'GET', `${at}/file`, { as: ada })).text,
        'customer,total\nada,10\n',
      );
    }));

  it('a webhook is believed only with its signature', () =>
    withShop(async ({ shop }) => {
      const app = await buildPartners(shop);
      const { json: order } = await send(app, 'POST', '/orders', {
        as: acme,
        body: ORDER,
      });
      // The spaces count: the signature covers the text, not the meaning.
      const body = `{ "tenant": "north",  "order": "${order.id}" }`;
      const call = async (signature: string, sent = body) =>
        (await send(app, 'POST', '/hooks/payments', {
          as: { 'x-signature': signature },
          body: sent,
        })).status;
      const status = async () =>
        (await send(app, 'GET', `/orders/${order.id}`, { as: acme })).json
          .status;
      const good = await hmacSign(DEMO_PAYMENT_SECRET, body);
      asserts.assertEquals(
        [await call('0'.repeat(64)), await call(good, body.replace('  ', ' '))],
        [401, 401],
      );
      asserts.assertEquals(await status(), 'open');
      asserts.assertEquals([await call(good), await status()], [204, 'paid']);
      const { data } = await shop.db.repo('AuditEntries').findOne({
        '@event': 'sales.OrderPaid',
      });
      asserts.assertEquals([data!.tenant, data!.actor, data!.app], [
        'north',
        'system',
        'partners',
      ]);
    }));

  it('two jobs runners share one lock', () =>
    withShop(async ({ shop, dir }) => {
      // A connection of its own, as another process has.
      const other = await openDatabase(dir);
      try {
        const [one, two] = [databaseLock(shop.db), databaseLock(other.db)];
        const both = await Promise.all([
          one.acquire('job', 60_000),
          two.acquire('job', 60_000),
        ]);
        const held = both.filter((lease) => lease !== undefined);
        asserts.assertEquals(held.length, 1);
        asserts.assertEquals(await held[0]!.renew(60_000), true);
        await held[0]!.release();

        // A runner that died: its lease ends, and the other takes over.
        const dead = await one.acquire('job', 1);
        await new Promise((resolve) => setTimeout(resolve, 20));
        asserts.assertExists(await two.acquire('job', 60_000));
        asserts.assertEquals(await dead!.renew(60_000), false);
      } finally {
        await other.close();
      }
    }));
});
