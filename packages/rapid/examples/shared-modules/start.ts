/**
 * Start every process of the demo: five web apps, the storage and two jobs
 * runners. Ctrl-C stops them all.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/start.ts
 * ```
 *
 * It uses whatever runtime it is started with, Bun and Node included.
 *
 * @module
 */

import { spawn } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { isBun, isDeno, onSignal } from '@tundralibs/compat/runtime';

const PROCESSES = [
  'storage',
  'console',
  'partners',
  'agents',
  'notes/app',
  'notes-fn/app',
  'jobs/main first',
  'jobs/main second',
];

const flags = isDeno ? ['run', '-A'] : isBun ? [] : ['--import', 'tsx'];
const children = PROCESSES.map((line) => {
  const [path, ...rest] = line.split(' ');
  const file = path!.includes('/') ? path : `${path}/main`;
  return spawn(process.execPath, [
    ...flags,
    fileURLToPath(new URL(`apps/${file}.ts`, import.meta.url)),
    ...rest,
  ], { stdio: 'inherit' });
});
const stop = () => children.forEach((child) => child.kill('SIGTERM'));
onSignal('SIGINT', stop);
onSignal('SIGTERM', stop);
// One that fails takes the others with it, instead of half a demo.
for (const child of children) child.on('exit', (code) => code && stop());
