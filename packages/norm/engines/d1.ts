/**
 * @module
 *
 * Registers the `d1` dialect — SQLite over Cloudflare D1's REST API, or
 * through a Worker's D1 binding. Import for its side effect:
 *
 * ```ts
 * import '@tundralibs/norm/engines/d1';
 * import { Norm } from '@tundralibs/norm/core';
 *
 * declare const env: Record<string, string>;
 *
 * const norm = new Norm({
 *   database: {
 *     dialect: 'd1',
 *     accountId: env.CF_ACCOUNT_ID,
 *     databaseId: env.D1_DATABASE_ID,
 *     apiToken: env.CF_API_TOKEN,
 *   },
 * });
 * ```
 *
 * Inside a Worker, give a bare `d1://` URL and the binding instead:
 * `new Norm('app', 'd1://', { database: { binding: env.DB } })`.
 *
 * Edge-safe: `fetch()` or the Worker's binding, no native SQLite library.
 * The engine reuses the SQLite OQL translator, so norm's SQL generation is
 * identical to the `sqlite` dialect; only the transport differs (one
 * request per statement, so no pooling and no transactions).
 *
 * @since 1.2.0
 */

import { D1Engine } from '@tundralibs/drivers/d1';
import { registerEngine } from './registry.ts';

registerEngine(
  'd1',
  (name: string, options: ConstructorParameters<typeof D1Engine>[1]) =>
    new D1Engine(name, options),
);
