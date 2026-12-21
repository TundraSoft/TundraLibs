/**
 * @fileoverview Tests for {@link generateCommand}: exit codes, nothing
 * written on an error, the overwrite policy and the stale-file note,
 * against real temp directories.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import {
  makeTempDir,
  pathExists,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { generateCommand } from './generate.ts';

const DESIGN = {
  format: 1,
  name: 'Shop',
  entities: [{
    key: 'Items',
    name: 'items',
    columns: [
      { name: 'id', use: 'integer' },
      { name: 'title', use: 'varchar', length: 80 },
    ],
    pk: ['id'],
  }],
};

type Run = { code: number; out: string[]; err: string[] };

/** A temp directory holding `design` as design.json; `fn` gets a runner
 * that calls the command with collected output (nothing reaches stdout:
 * see upgrade.test.ts on Node 22's reporter channel). */
async function withProject(
  design: unknown,
  fn: (
    dir: string,
    run: (args: Record<string, unknown>) => Promise<Run>,
  ) => Promise<void>,
): Promise<void> {
  const dir = await makeTempDir({ prefix: 'norm-cli-generate-' });
  try {
    const path = `${dir}/design.json`;
    await writeTextFile(
      path,
      typeof design === 'string' ? design : JSON.stringify(design),
    );
    await fn(dir, async (args) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await generateCommand(
        { _: [path], out: `${dir}/models`, ...args },
        (m) => out.push(m),
        (m) => err.push(m),
      );
      return { code, out, err };
    });
  } finally {
    await removeDir(dir, { recursive: true });
  }
}

describe('norm.cli generate', () => {
  it('writes one file per entity and the barrel, and exits 0', async () => {
    await withProject(DESIGN, async (dir, run) => {
      const r = await run({});
      asserts.assertEquals(r.code, 0);
      asserts.assertEquals(r.err, []);
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/models/Items.ts`),
        "export const Items = Entity('items', {",
      );
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/models/mod.ts`),
        "export const ShopSchema = Schema('Shop', { Items });",
      );
      asserts.assertEquals(r.out, [
        `✓ 2 files written to ${dir}/models: Items.ts, mod.ts`,
      ]);
    });
  });

  it('prints every issue, exits 1 and writes nothing when the design has an error', async () => {
    const bad = structuredClone(DESIGN);
    bad.entities[0]!.pk = ['nope'];
    await withProject(bad, async (dir, run) => {
      const r = await run({});
      asserts.assertEquals(r.code, 1);
      asserts.assertEquals(await pathExists(`${dir}/models`), false);
      asserts.assertEquals(r.err.length, 2);
      asserts.assertStringIncludes(r.err[1]!, '✗ entities.Items.pk:');
    });
    const unparsed = { ...DESIGN, extra: true };
    await withProject(unparsed, async (dir, run) => {
      const r = await run({});
      asserts.assertEquals(r.code, 1);
      asserts.assertEquals(r.err[1], '✗ extra: is not a known key');
      asserts.assertEquals(await pathExists(`${dir}/models`), false);
    });
  });

  it('exits 1 on a file that is missing or not JSON, and without a design path', async () => {
    await withProject('{ not json', async (_dir, run) => {
      const r = await run({});
      asserts.assertEquals(r.code, 1);
      asserts.assertStringIncludes(r.err[0]!, 'could not read');
    });
    const err: string[] = [];
    asserts.assertEquals(
      await generateCommand({ _: [] }, () => {}, (m) => err.push(m)),
      1,
    );
    asserts.assertStringIncludes(err[0]!, 'usage: norm generate');
  });

  it('prints warnings and still writes', async () => {
    const warned = structuredClone(DESIGN) as unknown as {
      entities: { columns: unknown[] }[];
    };
    warned.entities[0]!.columns.push({
      name: 'at',
      use: 'timestamp',
      insertOnly: true,
      defaultOnUpdate: { expression: 'NOW' },
    });
    await withProject(warned, async (dir, run) => {
      const r = await run({});
      asserts.assertEquals(r.code, 0);
      asserts.assertEquals(
        r.out[0],
        '! entities.Items.columns.at.defaultOnUpdate: insertOnly wins: norm drops this update default',
      );
      asserts.assert(await pathExists(`${dir}/models/Items.ts`));
    });
  });

  it('replaces untouched generated files, keeps hand-edited ones, and --force replaces those', async () => {
    await withProject(DESIGN, async (dir, run) => {
      await run({});
      const file = `${dir}/models/Items.ts`;
      const design = `${dir}/design.json`;
      const changed = structuredClone(DESIGN);
      changed.entities[0]!.name = 'products';
      await writeTextFile(design, JSON.stringify(changed));

      // Untouched since generated: replaced.
      asserts.assertEquals((await run({})).code, 0);
      asserts.assertStringIncludes(
        await readTextFile(file),
        "Entity('products'",
      );

      // Edited by hand: kept, and reported.
      const edited = (await readTextFile(file)) + '// mine\n';
      await writeTextFile(file, edited);
      changed.entities[0]!.name = 'goods';
      await writeTextFile(design, JSON.stringify(changed));
      const kept = await run({});
      asserts.assertEquals(kept.code, 0);
      asserts.assertEquals(await readTextFile(file), edited);
      asserts.assertStringIncludes(kept.out.join('\n'), '! kept Items.ts');

      // A file without the header: kept too.
      await writeTextFile(`${dir}/models/mod.ts`, 'export {};\n');
      asserts.assertStringIncludes((await run({})).out.join('\n'), 'mod.ts');
      asserts.assertEquals(
        await readTextFile(`${dir}/models/mod.ts`),
        'export {};\n',
      );

      // --force: replaced. `--force design.json` parses as force: path.
      const forced = await generateCommand(
        { _: [], force: design, out: `${dir}/models` },
        () => {},
        () => {},
      );
      asserts.assertEquals(forced, 0);
      asserts.assertStringIncludes(await readTextFile(file), "Entity('goods'");
      asserts.assertStringIncludes(
        await readTextFile(`${dir}/models/mod.ts`),
        'ShopSchema',
      );
    });
  });

  it('lists generated files for entities the design dropped, and deletes nothing', async () => {
    const two = structuredClone(DESIGN) as unknown as {
      entities: Record<string, unknown>[];
    };
    two.entities.push({ ...two.entities[0]!, key: 'Tags', name: 'tags' });
    await withProject(two, async (dir, run) => {
      await run({});
      await writeTextFile(`${dir}/models/helpers.ts`, 'export const x = 1;\n');
      await writeTextFile(`${dir}/design.json`, JSON.stringify(DESIGN));
      const r = await run({});
      asserts.assertEquals(r.code, 0);
      asserts.assertEquals(
        r.out.at(-1),
        '! Tags.ts: generated for an entity the design no longer holds; not deleted',
      );
      asserts.assert(await pathExists(`${dir}/models/Tags.ts`));
      asserts.assert(await pathExists(`${dir}/models/helpers.ts`));
    });
  });
});
