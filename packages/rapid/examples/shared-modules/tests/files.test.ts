/** @module */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { buildConsole } from '../apps/console/app.ts';
import { buildStorage } from '../apps/storage/main.ts';
import { ada, idOf, PNG, send, withShop } from './withShop.ts';

const png = (bytes: Uint8Array<ArrayBuffer> = PNG, name = 'a.png') =>
  new File([bytes], name, { type: 'image/png' });

describe('files', () => {
  it('a download that is made as it is sent', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const { headers, text } = await send(app, 'GET', '/api/products.csv', {
        as: ada,
      });
      asserts.assertStringIncludes(
        headers.get('content-disposition')!,
        'attachment; filename="products.csv"',
      );
      const lines = text.trimEnd().split('\n');
      asserts.assertEquals([lines.length, lines[0], lines[1]], [
        13,
        'sku,name,price,status',
        'CHAIR-01,"Chair number 1",10,active',
      ]);
    }));

  it('an upload is held to its size and type', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const id = await idOf(shop, 'CHAIR-01');
      const upload = (photo: File) =>
        send(app, 'POST', `/api/products/${id}/photo`, {
          as: ada,
          form: { photo },
        });
      asserts.assertEquals((await upload(png())).status, 204);
      const large = new Uint8Array(1_000_001);
      large.set(PNG);
      const tooLarge = await upload(png(large));
      asserts.assertEquals([tooLarge.status, tooLarge.json.details.fields], [
        400,
        { photo: 'Send at most 1000000 bytes' },
      ]);
      // rapid itself turns away an extension no row could want.
      asserts.assertEquals((await upload(png(PNG, 'a.gif'))).status, 415);
      const none = await send(app, 'POST', `/api/products/${id}/photo`, {
        as: ada,
        form: {},
      });
      asserts.assertEquals(none.status, 400);
    }));

  it('shown in the browser or downloaded, as the row says', () =>
    withShop(async ({ shop }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}/photo`;
      await send(app, 'POST', path, { as: ada, form: { photo: png() } });
      const shown = await send(app, 'GET', path, { as: ada });
      const saved = await send(app, 'GET', `${path}/download`, { as: ada });
      asserts.assertEquals(
        [shown, saved].map(({ headers }) => [
          headers.get('content-type'),
          headers.get('content-disposition')!.split(';')[0],
        ]),
        [['image/png', 'inline'], ['image/png', 'attachment']],
      );
    }));

  it('a link to outside storage, good for a while and for one file', () =>
    withShop(async ({ shop, dir }) => {
      const app = await buildConsole(shop);
      const path = `/api/products/${await idOf(shop, 'CHAIR-01')}/photo`;
      await send(app, 'POST', path, { as: ada, form: { photo: png() } });
      const { status, headers } = await send(app, 'GET', `${path}/link`, {
        as: ada,
      });
      asserts.assertEquals(status, 302);
      const url = new URL(headers.get('location')!);
      const storage = await buildStorage(`${dir}/files`);
      const get = async () => {
        const answer = await storage.fetch(new Request(url));
        return [answer.status, (await answer.arrayBuffer()).byteLength];
      };
      asserts.assertEquals(await get(), [200, PNG.byteLength]);
      url.searchParams.set('until', String(Date.now() + 1e9));
      asserts.assertEquals((await get())[0], 403);
    }));
});
