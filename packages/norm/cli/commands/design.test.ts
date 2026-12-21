/**
 * @fileoverview Tests for {@link designCommand}: it serves until stopped
 * and exits 0, and exits 1 with a clear message on a bad port, a missing
 * folder, a runtime that cannot host a server, and a UI kit that cannot be
 * loaded.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { UnsupportedRuntimeError } from '@tundralibs/compat';
import { makeTempDir, pathExists, removeDir } from '@tundralibs/compat/file';
import { designCommand } from './design.ts';
import { fakeFetch, fakePins } from '../designer/test-fixtures/fakeKit.ts';

type Run = { code: number; out: string[]; err: string[] };

async function run(
  args: Record<string, unknown>,
  options: Parameters<typeof designCommand>[3],
): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await designCommand(
    { _: [], ...args },
    (m) => out.push(m),
    (m) => err.push(m),
    options,
  );
  return { code, out, err };
}

describe('designCommand', () => {
  it('serves the design file until stopped, then exits 0', async () => {
    const dir = await makeTempDir({ prefix: 'norm-cli-design-' });
    try {
      const stop = new AbortController();
      const out: string[] = [];
      const done = designCommand(
        { _: [`${dir}/shop.json`] },
        (m) => {
          out.push(m);
          if (m.startsWith('  open ')) {
            fetch(m.slice('  open '.length)).then(async (res) => {
              out.push(`page ${res.status}`);
              await res.body?.cancel();
              stop.abort();
            });
          }
        },
        (m) => out.push(m),
        {
          signal: stop.signal,
          fetch: fakeFetch(),
          uiKitFiles: await fakePins(),
        },
      );
      asserts.assertEquals(await done, 0);
      asserts.assertEquals(out[0], `✓ designing ${dir}/shop.json`);
      asserts.assertMatch(
        out[1],
        /^ {2}open http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}$/,
      );
      asserts.assert(out.includes('page 200'));
      asserts.assertEquals(out.at(-1), '✓ stopped');
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('exits 1 on a port that is not 0-65535', async () => {
    for (const port of [-1, 70000, 1.5, 'http']) {
      const r = await run({ port }, {});
      asserts.assertEquals(r.code, 1);
      asserts.assertStringIncludes(r.err[0], 'usage: norm design');
    }
  });

  it('exits 1 naming the folder when the folder of the file does not exist', async () => {
    const dir = await makeTempDir({ prefix: 'norm-cli-design-' });
    try {
      let listened = false;
      const r = await run({ _: [`${dir}/some/missing/n.json`] }, {
        listen: () => {
          listened = true;
          return Promise.reject(new Error('unreachable'));
        },
      });
      asserts.assertEquals(r.code, 1);
      asserts.assertEquals(
        r.err[0],
        `✗ the folder ${dir}/some/missing does not exist`,
      );
      asserts.assert(!listened);
      asserts.assertEquals(await pathExists(`${dir}/some`), false);
    } finally {
      await removeDir(dir, { recursive: true });
    }
  });

  it('exits 1 with a clear message when the runtime cannot host a server', async () => {
    const requested: string[] = [];
    const r = await run({}, {
      fetch: fakeFetch(requested),
      listen: () =>
        Promise.reject(new UnsupportedRuntimeError('WebServer', 'BROWSER')),
    });
    asserts.assertEquals(r.code, 1);
    asserts.assertStringIncludes(
      r.err[0],
      'norm design needs a runtime that can run a local web server',
    );
    asserts.assertEquals(requested, []);
  });

  it('exits 1 and stops the server when the UI kit cannot be loaded', async () => {
    let stopped = false;
    const r = await run({}, {
      fetch: () => Promise.reject(new TypeError('offline')),
      listen: () =>
        Promise.resolve({
          port: 1,
          stop: () => {
            stopped = true;
            return Promise.resolve();
          },
        }),
    });
    asserts.assertEquals(r.code, 1);
    asserts.assertStringIncludes(
      r.err[0],
      'the designer needs network access to load the UI kit',
    );
    asserts.assert(stopped);
  });
});
