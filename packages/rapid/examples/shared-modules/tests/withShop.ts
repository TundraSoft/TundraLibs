/**
 * Two seeded shops in a temp folder, and every app over them.
 *
 * @module
 */

import { makeTempDir, remove } from '@tundralibs/compat/file';
import type { ModuleHost } from '@tundralibs/modulator';
import type { Application } from '@tundralibs/rapid';
import { seed } from '../setup.ts';
import { openShop, type Shop, shopHost } from '../shared/host.ts';

export type Fixture = {
  shop: Shop;
  dir: string;
  /** What the sender was given. */
  sent: string[];
  /** A host with no app around it. */
  host: ModuleHost;
};

/** Run `test` against fresh data and delete it afterwards. */
export async function withShop(
  test: (fixture: Fixture) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'shared-modules-' });
  const sent: string[] = [];
  const shop = await openShop({ send: (text) => void sent.push(text) }, dir);
  const host = shopHost(shop, { app: 'test' });
  try {
    await seed(shop.db);
    await host.start();
    await test({ shop, dir, sent, host });
  } finally {
    await host.stop();
    await shop.close();
    await remove(dir);
  }
}

/** One request to `app` with no server: a JSON body, or a form. */
export async function send(
  app: Application,
  method: string,
  path: string,
  { as = {}, body, form }: {
    /** The headers that say who asks. */
    as?: Record<string, string>;
    body?: unknown;
    form?: Record<string, string | File>;
  } = {},
) {
  const multipart = new FormData();
  for (const [name, value] of Object.entries(form ?? {})) {
    multipart.set(name, value);
  }
  const files = Object.values(form ?? {}).some((v) => typeof v !== 'string');
  const response = await app.fetch(
    new Request(`http://rapid.test${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...as,
      },
      ...(form !== undefined
        ? {
          body: files
            ? multipart
            : new URLSearchParams(form as Record<string, string>),
        }
        : body === undefined
        ? {}
        : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
  );
  const text = await response.text();
  const { status, headers } = response;
  return {
    status,
    headers,
    text,
    // deno-lint-ignore no-explicit-any -- each test reads the shape it asked for
    get json(): any {
      return JSON.parse(text);
    },
  };
}

export const ada = { 'x-user': 'ada' };
export const ben = { 'x-user': 'ben' };
export const sue = { 'x-user': 'sue' };
export const acme = { 'x-partner-key': 'demo-acme' };
export const globex = { 'x-partner-key': 'demo-globex' };
export const initech = { 'x-partner-key': 'demo-initech' };

/** The id of a product by its SKU. */
export const idOf = async (shop: Shop, sku: string): Promise<string> =>
  (await shop.db.repo('Products').findOne({ '@sku': sku })).data!.id;

/** The smallest PNG a parser accepts. */
export const PNG = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  ),
  (char) => char.charCodeAt(0),
);

/** A console page as a browser gets it: signed in, with its form token. */
export async function browser(app: Application, user: string) {
  const first = await send(app, 'GET', '/sign-in');
  const jar = new Map<string, string>();
  const keep = (headers: Headers) => {
    for (const cookie of headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!;
      if (value === '') jar.delete(name!);
      else jar.set(name!, value!);
    }
  };
  keep(first.headers);
  let page = first.text;
  const go = async (
    method: string,
    path: string,
    fields?: Record<string, string>,
  ) => {
    const _csrf = /name="_csrf" value="([^"]*)"/.exec(page)?.[1] ?? '';
    const answer = await send(app, method, path, {
      as: { cookie: [...jar].map((pair) => pair.join('=')).join('; ') },
      ...(fields === undefined ? {} : { form: { _csrf, ...fields } }),
    });
    keep(answer.headers);
    page = answer.text;
    return answer;
  };
  await go('POST', '/sign-in', { user });
  await go('GET', '/products');
  return go;
}
