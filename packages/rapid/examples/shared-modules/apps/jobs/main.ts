/**
 * Runs the jobs on their schedules, with no web framework. Start as many as
 * you like: they share one lock in the database, so each job runs in one.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/apps/jobs/main.ts first
 * deno run -A packages/rapid/examples/shared-modules/apps/jobs/main.ts second
 * ```
 *
 * `main.ts <name> run <job>` runs one now and ends.
 *
 * @module
 */

import { args } from '@tundralibs/compat/cli';
import { onSignal } from '@tundralibs/compat/runtime';
import { databaseLock } from '../../shared/database.ts';
import { openShop, shopHost } from '../../shared/host.ts';

const [name = 'jobs', action, job = ''] = args();
const shop = await openShop({
  send: (text) => console.log(`[${name}: on-call pager] ${text}`),
});
const host = shopHost(shop, {
  app: 'jobs',
  onRun: ({ kind, name: ran }) => {
    if (kind === 'job') {
      const at = new Date().toISOString().slice(11, 19);
      console.log(`[${name}] ${at} ${ran}`);
    }
  },
});
await host.start();
try {
  if (action === 'run') console.log(JSON.stringify(await host.runJob(job)));
  else {
    await host.startJobs({ lock: databaseLock(shop.db) });
    console.log(`[${name}] ${host.jobs().length} jobs on their schedules`);
    await new Promise<void>((resolve) => {
      onSignal('SIGINT', resolve);
      onSignal('SIGTERM', resolve);
    });
  }
} finally {
  await host.stop();
  await shop.close();
}
