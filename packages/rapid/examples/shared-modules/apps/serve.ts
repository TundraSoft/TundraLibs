/**
 * What the entry file of every web app ends with.
 *
 * @module
 */

import { args } from '@tundralibs/compat/cli';
import { exit } from '@tundralibs/compat/runtime';
import type { Application } from '@tundralibs/rapid';
import { run } from '@tundralibs/rapid/cli';

/**
 * Start the app that the module at `url` exports as its default. When the
 * command line says `routes`, do what `rapid routes <file>` does instead.
 */
export async function serve(url: string): Promise<void> {
  if (args()[0] === 'routes') {
    exit(await run({ _: ['routes', new URL(url).pathname] }));
  }
  const { default: build } = await import(url) as {
    default: () => Promise<Application>;
  };
  await (await build()).start();
}
