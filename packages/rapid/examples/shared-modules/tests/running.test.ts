/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Doctor } from '@tundralibs/doctor';
import { listRoutes } from '@tundralibs/rapid/bridge';
import { run } from '@tundralibs/rapid/cli';
import { buildConsole } from '../apps/console/app.ts';
import { STAFF } from '../apps/people.ts';
import { migrator, openDatabase } from '../shared/database.ts';
import { shopHost } from '../shared/host.ts';
import { SENDER } from '../shared/ports.ts';
import { ada, send, withShop } from './withShop.ts';

const STOOL = { sku: 'stool-1', name: 'Stool', price: 5 };

describe('running', () => {
  it('each app stocks the ports its modules use', () =>
    withShop(async ({ shop }) => {
      const said: string[] = [];
      const container = Doctor.createContainer();
      const host = shopHost(
        { ...shop, sender: { send: (text) => void said.push(text) } },
        { app: 'test', container },
      );
      await host.start();
      await host.command(
        'catalog.products.create',
        { product: STOOL },
        STAFF.get('ada'),
      );
      await host.stop();
      asserts.assertEquals(said, [
        'north: catalog.ProductCreated STOOL-1, by ada',
      ]);
      asserts.assertNotStrictEquals(container.dispense(SENDER), shop.sender);
    }));

  it('stopping sends what is waiting before the database closes', () =>
    withShop(async ({ shop }) => {
      const order: string[] = [];
      const app = await buildConsole(
        { ...shop, sender: { send: () => void order.push('sent') } },
        () => void order.push('database closed'),
      );
      await send(app, 'POST', '/api/products', { as: ada, body: STOOL });
      asserts.assertEquals(order, []);
      await app.stop();
      asserts.assertEquals(order, ['sent', 'database closed']);
    }));

  it('the migrations on disk are the models', () =>
    withShop(async ({ shop, dir }) => {
      const again = migrator(shop.db);
      asserts.assertEquals((await again.apply()).applied, []);
      // Writes a file only when the models differ from the last one.
      asserts.assertEquals((await again.snapshot()).written, false);
      // Nothing makes tables but `apply`.
      const bare = await openDatabase(`${dir}/bare`);
      await asserts.assertRejects(() => bare.db.repo('Products').count({}));
      await bare.close();
    }));

  it('an app lists its routes', () =>
    withShop(async ({ shop }) => {
      const listed = listRoutes(await buildConsole(shop));
      asserts.assertEquals(
        listed.find(({ verb, path }) =>
          verb === 'DELETE' && path === '/products/:id:'
        ),
        {
          verb: 'DELETE',
          path: '/products/:id:',
          module: 'catalog.Products',
          command: 'catalog.products.remove',
          permission: 'products.remove',
          effect: 'remove',
        },
      );
      // An entry file is what `rapid routes` takes.
      const { log } = console;
      const lines: string[] = [];
      console.log = (line) => void lines.push(line);
      try {
        const entry = new URL('../apps/storage/main.ts', import.meta.url);
        asserts.assertEquals(await run({ _: ['routes', entry.pathname] }), 0);
      } finally {
        console.log = log;
      }
      asserts.assertMatch(lines.join(), /GET +\/:key: +both +public/);
    }));

  it('the API document comes from the access points', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const { json } = await send(app, 'GET', '/api/openapi.json');
      const { post, get } = json.paths['/products'];
      asserts.assertEquals(post.summary, 'Add a draft product');
      asserts.assertEquals(
        post.requestBody.content['application/json'].schema.required,
        ['sku', 'name', 'price'],
      );
      const names = get.parameters.map(({ name }: { name: string }) => name);
      for (const name of ['search', 'sort', 'page', 'limit']) {
        asserts.assert(names.includes(name), `${name} is not in the document`);
      }
      asserts.assertEquals((await send(app, 'GET', '/docs')).status, 200);
    }));
});
