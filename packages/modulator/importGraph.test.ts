/**
 * @fileoverview The gate: nothing this package loads, however far down,
 * belongs to a transport, an ORM or a logger. Follows every static import and
 * export from each published entry, into the workspace packages they name,
 * and dynamic imports as well where asked.
 * @module
 */

import * as asserts from '@std/asserts';
import { readTextFile } from '@tundralibs/compat/file';
import { describe, it } from '@tundralibs/compat/test';

const PACKAGES = new URL('../', import.meta.url);
const STATIC = /(?:\bfrom\s*|\bimport\s*)(['"])((?:\.|@tundralibs\/)[^'"]+)\1/g;
const DYNAMIC = /\bimport\s*\(\s*(['"])((?:\.|@tundralibs\/)[^'"]+)\1/g;

/** The packages this one builds on. Any other is a new dependency to argue for. */
const ALLOWED = [
  'compat',
  'cronus',
  'doctor',
  'guardian',
  'modulator',
  'utils',
];

/**
 * compat's servers and clients, which only its barrel loads. `net` is not
 * among them: the utils barrel, which cronus imports, reaches it.
 */
const TRANSPORT = /^compat\/(webserver|websocket|fetch|udp)(\/|\.ts)/;

/** The file a specifier in `from` names. */
async function locate(specifier: string, from: URL): Promise<URL> {
  if (specifier.startsWith('.')) return new URL(specifier, from);
  const [, name, ...rest] = specifier.split('/');
  const manifest = new URL(`${name}/deno.json`, PACKAGES);
  const { exports } = JSON.parse(await readTextFile(manifest.pathname));
  const target = exports[rest.length === 0 ? '.' : `./${rest.join('/')}`];
  asserts.assertExists(target, `${specifier}, imported by ${from.pathname}`);
  return new URL(target, manifest);
}

/** Every workspace file reachable from `entries`, relative to `packages/`. */
async function graphOf(
  entries: readonly string[],
  ...kinds: RegExp[]
): Promise<Set<string>> {
  const seen = new Set<string>();
  const queue = entries.map((entry) => new URL(entry, PACKAGES));
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    const path = file.pathname.slice(PACKAGES.pathname.length);
    if (seen.has(path)) continue;
    seen.add(path);
    const source = (await readTextFile(file.pathname))
      .replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    for (const kind of kinds) {
      for (const [, , specifier] of source.matchAll(kind)) {
        queue.push(await locate(specifier!, file));
      }
    }
  }
  return seen;
}

/** Every entry the manifest publishes. */
async function published(): Promise<string[]> {
  const manifest = new URL('modulator/deno.json', PACKAGES);
  const { exports } = JSON.parse(await readTextFile(manifest.pathname));
  return Object.values<string>(exports).map((path) =>
    `modulator/${path.slice(2)}`
  );
}

describe('import graph', () => {
  it('reaches only the packages this one builds on', async () => {
    const files = await graphOf(await published(), STATIC, DYNAMIC);
    // The walk works: it reached each subpath and crossed into a package.
    for (
      const known of [
        'modulator/guard.ts',
        'modulator/cli/flags.ts',
        'modulator/tools/callTool.ts',
        'modulator/testing/testHost.ts',
        'doctor/Doctor.ts',
      ]
    ) asserts.assert(files.has(known), `${known} was not reached`);
    asserts.assertEquals(
      [...files].filter((file) => !ALLOWED.includes(file.split('/')[0]!)),
      [],
    );
  });

  it('loads no server and no client', async () => {
    const files = await graphOf(await published(), STATIC);
    asserts.assertEquals([...files].filter((f) => TRANSPORT.test(f)), []);
  });

  it('keeps the filesystem and terminal out of everything but the cli', async () => {
    const entries = (await published()).filter((e) => !e.includes('/cli/'));
    const files = await graphOf(entries, STATIC);
    asserts.assertEquals(
      [...files].filter((file) => /^(compat|modulator)\/cli\//.test(file)),
      [],
    );
  });

  it('would see a rapid import, and a server', async () => {
    const files = await graphOf(['rapid/middlewares/mod.ts'], STATIC);
    asserts.assert([...files].some((file) => file.startsWith('rapid/')));
    const compat = await graphOf(['compat/mod.ts'], STATIC);
    asserts.assert([...compat].some((file) => TRANSPORT.test(file)));
  });
});
