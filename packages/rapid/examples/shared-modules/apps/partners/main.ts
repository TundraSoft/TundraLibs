/**
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/apps/partners/main.ts
 * ```
 *
 * With `routes` as its argument it prints what it serves instead, like
 * `rapid routes <this file>`.
 *
 * @module
 */

import { openShop } from '../../shared/host.ts';
import { serve } from '../serve.ts';
import { buildPartners } from './app.ts';

export default async () => {
  const shop = await openShop({
    send: (text) => console.log(`[partner desk] ${text}`),
  });
  return await buildPartners(shop, shop.close);
};

if (import.meta.main) void serve(import.meta.url);
