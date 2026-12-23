/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { testHost } from '@tundralibs/modulator/testing';
import { buildAgents } from '../apps/agents/app.ts';
import { run } from '../apps/cli/main.ts';
import { buildConsole } from '../apps/console/app.ts';
import { Pricing } from '../shared/catalog/mod.ts';
import { ada, browser, idOf, send, withShop } from './withShop.ts';

describe('deliveries', () => {
  it('one row is a web API and a web page', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const api = await send(app, 'GET', '/api/products?limit=1', { as: ada });
      asserts.assertEquals(api.json[0].sku, 'CHAIR-01');
      const page = await (await browser(app, 'ada'))(
        'GET',
        '/products?limit=1',
      );
      asserts.assertStringIncludes(page.text, '<li>CHAIR-01 Chair number 1');
    }));

  it('the command line', () =>
    withShop(async ({ shop, host }) => {
      const type = async (...words: string[]) => {
        let out = '';
        const errors: string[] = [];
        const code = await run(host, words, {
          out: (chunk) =>
            void (out += typeof chunk === 'string'
              ? chunk
              : new TextDecoder().decode(chunk)),
          err: (line) => void errors.push(line),
        });
        return { code, out, errors: errors.join('\n') };
      };
      const id = await idOf(shop, 'CHAIR-01');
      const edited = await type(
        'north',
        'catalog.products.edit',
        '--id',
        id,
        '--price',
        '11',
      );
      asserts.assertEquals([edited.code, JSON.parse(edited.out).price], [
        0,
        11,
      ]);
      const other = await type('south', 'catalog.products.view', '--id', id);
      asserts.assertEquals(other.code, 1);
      const typo = await type('north', 'catalog.products.edit', '--prise', '1');
      asserts.assertEquals(typo.code, 2);
      asserts.assertStringIncludes(typo.errors, '--price');
      const hook = await type('north', 'sales.payments.receive');
      asserts.assertEquals(hook.code, 2);
    }));

  it('agent tools made from the spec', () =>
    withShop(async ({ shop }) => {
      const app = await buildAgents(shop);
      const rpc = async (method: string, params?: unknown) =>
        (await send(app, 'POST', '/mcp', {
          as: { 'x-agent-key': 'demo-agent' },
          body: { jsonrpc: '2.0', id: 1, method, params },
        })).json.result;
      const { tools } = await rpc('tools/list');
      const names = tools.map(({ name }: { name: string }) => name);
      asserts.assert(names.includes('catalog_products_create'));
      asserts.assertFalse(names.includes('catalog_products_remove'));
      // Open to anyone, but for the payment provider only.
      asserts.assertFalse(names.includes('sales_payments_receive'));
      const call = (price: number) =>
        rpc('tools/call', {
          name: 'catalog_products_create',
          arguments: { product: { sku: 'stool-1', name: 'Stool', price } },
        });
      const refused = await call(9000);
      asserts.assertEquals(refused.isError, true);
      asserts.assertStringIncludes(refused.content[0].text, 'Cannot be above');
      const made = await call(5);
      asserts.assertEquals(JSON.parse(made.content[0].text).sku, 'STOOL-1');
      asserts.assertEquals(
        (await send(app, 'POST', '/mcp', {
          body: { jsonrpc: '2.0', method: 'tools/list' },
        })).status,
        401,
      );
    }));

  it('a test that calls a module directly', async () => {
    const { get } = testHost({ modules: [Pricing] });
    asserts.assertEquals(await get(Pricing).quote(12.5), 1250);
    await asserts.assertRejects(
      () => get(Pricing).quote(-1),
      Error,
      'Must be more than 0',
    );
  });
});
