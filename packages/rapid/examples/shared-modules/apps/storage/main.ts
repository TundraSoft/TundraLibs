/**
 * Stands in for an object store: serves a file to whoever has a link that is
 * signed and not too old. No module host.
 *
 * ```bash
 * deno run -A packages/rapid/examples/shared-modules/apps/storage/main.ts
 * ```
 *
 * @module
 */

import { Application } from '@tundralibs/rapid';
import { RapidError } from '@tundralibs/rapid/errors';
import { DATA_DIR } from '../../shared/database.ts';
import { fileStore, linkHolds, STORAGE_PORT } from '../../shared/files.ts';
import { serve } from '../serve.ts';

export async function buildStorage(dir: string): Promise<Application> {
  const app = await Application.initialize({
    name: 'storage',
    server: { port: STORAGE_PORT },
  });
  const files = fileStore(dir);
  app.get('/:key:', { response: 'stream' }, async (ctx) => {
    const { key } = ctx.params as { key: string };
    const { searchParams } = new URL(ctx.url);
    const [until, sig] = ['until', 'sig'].map((n) => searchParams.get(n) ?? '');
    if (!/^[\w-]+\.photo$/.test(key) || !await linkHolds(key, until!, sig!)) {
      throw new RapidError('RAPID_ACCESS_DENIED');
    }
    return { content: await files.get(key) };
  });
  return app;
}

export default () => buildStorage(`${DATA_DIR}/files`);

if (import.meta.main) void serve(import.meta.url);
