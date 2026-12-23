/**
 * Every command of the shop on the command line, for one tenant.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/apps/cli/main.ts north --help
 * ```
 *
 * @module
 */

import { args } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import { type ModuleHost, systemCaller } from '@tundralibs/modulator';
import { type ModuleCliIo, runCli } from '@tundralibs/modulator/cli';
import { openShop, shopHost, SHOPS } from '../../shared/host.ts';

export async function run(
  host: ModuleHost,
  [tenant, ...rest]: readonly string[],
  io?: Partial<ModuleCliIo>,
): Promise<number> {
  if (tenant === undefined || !SHOPS.includes(tenant)) {
    (io?.err ?? console.error)(`Say which shop first: ${SHOPS.join(' or ')}`);
    return 2;
  }
  return await runCli(host, {
    args: rest,
    // Whoever can run this can open the database, so it may do everything.
    caller: systemCaller({ app: 'cli', tenant }),
    name: `shop ${tenant}`,
    ...(io === undefined ? {} : { io }),
  });
}

if (import.meta.main) {
  const shop = await openShop({ send: (text) => console.error(text) });
  const host = shopHost(shop, { app: 'cli' });
  await host.start();
  let code = 1;
  try {
    code = await run(host, args());
  } finally {
    await host.stop();
    await shop.close();
  }
  exit(code);
}
