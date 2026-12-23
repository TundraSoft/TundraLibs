/**
 * Make the demo's data under `.data/` from nothing: the tables, two shops
 * with twelve products each, and one old draft for the nightly job.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/setup.ts
 * ```
 *
 * After a change to `shared/models`, `setup.ts snapshot` writes the next file
 * in `migrations/`.
 *
 * @module
 */

import { args } from '@tundralibs/compat/cli';
import { isDirectory, makeDir, remove } from '@tundralibs/compat/file';
import { DATA_DIR, migrator, openDatabase } from './shared/database.ts';
import { SHOPS } from './shared/host.ts';
import type { ShopDb } from './shared/models/mod.ts';

/** Create the tables and fill them. */
export async function seed(db: ShopDb): Promise<void> {
  await migrator(db).apply();
  const longAgo = new Date(Date.now() - 30 * 86_400_000);
  for (const tenant of SHOPS) {
    const kind = tenant === 'north' ? 'Chair' : 'Lamp';
    const items = Array.from({ length: 12 }, (_, i) => ({
      tenant,
      sku: `${kind.toUpperCase()}-${String(i + 1).padStart(2, '0')}`,
      name: `${kind} number ${i + 1}`,
      priceCents: 1000 + i * 250,
      status: i === 11 ? 'draft' as const : 'active' as const,
      ...(i === 11 ? { createdAt: longAgo } : {}),
    }));
    await db.repo('Products').insert(items);
    await db.repo('Stock').insert(
      items.map(({ tenant, sku }) => ({ tenant, sku, onHand: 10 })),
    );
  }
}

if (import.meta.main) {
  if (args()[0] !== 'snapshot' && await isDirectory(DATA_DIR)) {
    await remove(DATA_DIR);
  }
  await makeDir(DATA_DIR, { recursive: true });
  const { db, close } = await openDatabase(DATA_DIR);
  if (args()[0] === 'snapshot') {
    const { written } = await migrator(db).snapshot();
    console.log(written ? 'Wrote a migration' : 'The models did not change');
  } else {
    await seed(db);
    console.log(`${SHOPS.length} shops with 12 products each are ready`);
  }
  await close();
}
