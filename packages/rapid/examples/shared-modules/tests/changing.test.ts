/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { run } from '../apps/cli/main.ts';
import { buildConsole } from '../apps/console/app.ts';
import { STAFF } from '../apps/people.ts';
import { transactions } from '../shared/database.ts';
import { ada, idOf, send, withShop } from './withShop.ts';

const STOOL = { sku: 'stool-1', name: 'Stool', price: 12.5 };
const post = (body: unknown) => ({ as: ada, body });

describe('changing', () => {
  it('create, with the address of what was made', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const made = await send(app, 'POST', '/api/products', post(STOOL));
      asserts.assertEquals([made.status, made.json.sku, made.json.status], [
        201,
        'STOOL-1',
        'draft',
      ]);
      const at = made.headers.get('location')!;
      asserts.assertEquals(
        (await send(app, 'GET', at, { as: ada })).json,
        made.json,
      );
    }));

  it('a partial edit tells a field left out from one set to nothing', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}`;
      const patch = async (body: unknown) => {
        const { name, note, price } =
          (await send(app, 'PATCH', path, post(body))).json;
        return { name, note, price };
      };
      const name = 'Chair number 1';
      asserts.assertEquals(await patch({ note: 'Oak' }), {
        name,
        note: 'Oak',
        price: 10,
      });
      asserts.assertEquals(await patch({ price: 11 }), {
        name,
        note: 'Oak',
        price: 11,
      });
      asserts.assertEquals(await patch({ note: null }), {
        name,
        note: null,
        price: 11,
      });
    }));

  it('remove asks first on the command line', () =>
    withShop(async ({ shop, host }) => {
      const id = await idOf(shop, 'CHAIR-01');
      const asked: string[] = [];
      const said: string[] = [];
      const remove = (answer: boolean | undefined, ...flags: string[]) =>
        run(host, ['north', 'catalog.products.remove', '--id', id, ...flags], {
          out: () => {},
          err: (line) => void said.push(line),
          confirm: (question) => {
            asked.push(question);
            return Promise.resolve(answer);
          },
        });
      const left = async () =>
        (await shop.db.repo('Products').count({ '@id': id })).count;
      asserts.assertEquals([await remove(false), await left()], [1, 1]);
      asserts.assertEquals(asked.length, 1);
      asserts.assertEquals([await remove(undefined), await left()], [2, 1]);
      asserts.assertStringIncludes(said.join('\n'), '--yes');
      asserts.assertEquals([await remove(true, '--yes'), await left()], [0, 0]);
      asserts.assertEquals(asked.length, 2);
    }));

  it('a bulk change answers for each item', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const { status, json } = await send(
        app,
        'POST',
        '/api/products/import',
        post({
          products: [
            STOOL,
            { ...STOOL, sku: 'chair-01' },
            { ...STOOL, sku: 'stool-2', price: 9000 },
            { ...STOOL, sku: 'stool-3' },
          ],
        }),
      );
      asserts.assertEquals(status, 200);
      asserts.assertEquals(
        json.map(({ sku, id, problem }: Record<string, string>) => [
          sku,
          id === undefined ? problem : 'made',
        ]),
        [
          ['STOOL-1', 'made'],
          ['CHAIR-01', 'CHAIR-01 is taken'],
          ['STOOL-2', 'Cannot be above 5000'],
          ['STOOL-3', 'made'],
        ],
      );
      asserts.assertEquals(
        (await shop.db.repo('Products').count({ '@name': 'Stool' })).count,
        2,
      );
    }));

  it('a duplicate is a conflict on its field', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const { status, json } = await send(
        app,
        'POST',
        '/api/products',
        post({ ...STOOL, sku: 'chair-01' }),
      );
      asserts.assertEquals([status, json.details], [409, {
        code: 'SKU_TAKEN',
        fields: { sku: 'Already in use' },
      }]);
    }));

  it('bad input names every field that is wrong', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const problems = async (body: unknown) => {
        const { status, json } = await send(
          app,
          'POST',
          '/api/products',
          post(body),
        );
        return [status, json.details.fields];
      };
      asserts.assertEquals(await problems({ sku: 'x', name: ' ', price: 5 }), [
        400,
        {
          sku: 'Use 3 to 32 letters, digits or dashes',
          name: 'Give it a name',
        },
      ]);
      // Found by another module, on the same form field.
      asserts.assertEquals(await problems({ ...STOOL, price: 1.234 }), [400, {
        price: 'Use at most two decimals',
      }]);
      // The module finds the misspelt field a schema would drop.
      asserts.assertEquals(await problems({ ...STOOL, Note: 'Oak' }), [400, {
        Note: 'Not taken',
      }]);
    }));

  it('a version conflict', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}`;
      const patch = (body: unknown) => send(app, 'PATCH', path, post(body));
      asserts.assertEquals(
        (await patch({ price: 11, version: 1 })).json.version,
        2,
      );
      const late = await patch({ price: 12, version: 1 });
      asserts.assertEquals([late.status, late.json.details.code], [
        409,
        'PRODUCT_CHANGED',
      ]);
      asserts.assertEquals(
        (await send(app, 'GET', path, { as: ada })).json.price,
        11,
      );
    }));

  it('one unit of work across modules is undone whole', () =>
    withShop(async ({ shop, host, sent }) => {
      const heard: string[] = [];
      host.onEvent(({ name }) => heard.push(name));
      const place = (...lines: [string, number][]) =>
        host.command('sales.orders.place', {
          lines: lines.map(([sku, quantity]) => ({ sku, quantity })),
        }, STAFF.get('ada'));
      const onHand = async (sku: string) =>
        (await shop.db.repo('Stock').findOne({ '@sku': sku })).data!.onHand;

      // Stock takes line one off the shelf; then line two is refused.
      await asserts.assertRejects(
        () => place(['CHAIR-01', 2], ['CHAIR-02', 11]),
        Error,
        'Only 10 of CHAIR-02 left',
      );
      const counts = async () => [
        await onHand('CHAIR-01'),
        (await shop.db.repo('Orders').count({})).count,
        (await shop.db.repo('AuditEntries').count({})).count,
      ];
      asserts.assertEquals([await counts(), heard], [[10, 0, 0], []]);

      await place(['CHAIR-01', 2], ['CHAIR-02', 1]);
      asserts.assertEquals(await counts(), [8, 1, 3]);
      await host.stop();
      asserts.assertEquals(sent.length, 1);
    }));

  it('units of work that arrive together wait for one another', () =>
    withShop(async ({ shop, host }) => {
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () =>
          host.command('sales.orders.place', {
            lines: [{ sku: 'CHAIR-03', quantity: 4 }],
          }, STAFF.get('ada'))),
      );
      asserts.assertEquals(
        results.map(({ status }) => status).sort(),
        ['fulfilled', 'fulfilled', 'rejected', 'rejected'],
      );
      const { data } = await shop.db.repo('Stock').findOne({
        '@sku': 'CHAIR-03',
      });
      asserts.assertEquals(data!.onHand, 2);
    }));

  it('the plain handle is refused at once in a unit of work', () =>
    withShop(async ({ shop }) => {
      const { run, outside } = transactions(shop.db);
      const count = async () => (await outside.repo('Stock').count({})).count;
      await asserts.assertRejects(
        () => run(count),
        Error,
        'take the database from this.unit() again',
      );
      asserts.assertEquals(await count(), 24);
    }));
});
