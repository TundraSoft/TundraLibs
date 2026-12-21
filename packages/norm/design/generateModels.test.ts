/**
 * @fileoverview Tests for {@link generateModels}: hand-written golden
 * files, and a round trip — the generated files are written, imported,
 * and compared with the definitions `buildDesign` built from the same
 * design.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { isDeno } from '@tundralibs/compat/runtime';
import {
  makeDir,
  readTextFile,
  removeDir,
  writeTextFile,
} from '@tundralibs/compat/file';
import { COLUMN_CATALOGUE } from './catalogue.ts';
import { buildDesign } from './checkDesign.ts';
import { generateModels } from './generateModels.ts';
import { generatedState } from './header.ts';
import { parseDesign } from './parseDesign.ts';
import type {
  CatalogueFactory,
  Design,
  DesignColumn,
  DesignDefault,
} from './types/mod.ts';

const FIXTURES = new URL('./fixtures/', import.meta.url);
let runs = 0;

async function fixture(name: string): Promise<Design> {
  const input = JSON.parse(
    await readTextFile(new URL(`${name}.json`, FIXTURES).pathname),
  );
  const { design, issues } = parseDesign(input);
  asserts.assertEquals(issues, []);
  return design!;
}

/** The file without its generator header. */
const body = (text: string): string => text.split('\n').slice(3).join('\n');

/** `v` with every function (a hook, a transform, a guardian) replaced by
 * a marker: the generated file holds the real snippet, `buildDesign` a
 * stand-in. */
function normalise(v: unknown, seen = new Map<object, unknown>()): unknown {
  if (typeof v === 'function') return '[function]';
  if (typeof v !== 'object' || v === null || v instanceof Date) return v;
  if (seen.has(v)) return seen.get(v);
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    seen.set(v, out);
    for (const x of v) out.push(normalise(x, seen));
    return out;
  }
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return '[instance]';
  const out: Record<string, unknown> = {};
  seen.set(v, out);
  for (const [k, x] of Object.entries(v)) out[k] = normalise(x, seen);
  return out;
}

/** `def` normalised, its query marked when the design wrote it as a
 * snippet (`buildDesign` stands a placeholder SELECT in for it). */
function comparable(def: unknown, design: Design, key: string): unknown {
  const out = normalise(def) as Record<string, unknown>;
  const query = (design.entities.find((e) => e.key === key) as {
    query?: object;
  }).query;
  return query !== undefined && 'code' in query
    ? { ...out, query: '[snippet]' }
    : out;
}

/** Write `design`'s files under packages/norm/tmp, import every entity
 * module, and hand the directory to `fn`. */
async function roundTrip(
  design: Design,
  fn: (modules: Record<string, unknown>, dir: string) => Promise<void>,
): Promise<void> {
  const dir = new URL(
    `../tmp/design-${Date.now()}-${++runs}/`,
    import.meta.url,
  );
  try {
    await makeDir(dir.pathname, { recursive: true });
    for (const [file, text] of Object.entries(generateModels(design).files)) {
      await writeTextFile(new URL(file, dir).pathname, text);
    }
    const modules: Record<string, unknown> = {};
    for (const e of design.entities) {
      const mod = await import(new URL(`${e.key}.ts`, dir).href);
      modules[e.key] = mod[e.key];
    }
    const barrel = await import(new URL('mod.ts', dir).href);
    asserts.assertExists(barrel[`${design.name}Schema`]);
    await fn(modules, dir.pathname);
  } finally {
    await removeDir(dir.pathname, { recursive: true });
  }
}

async function typeChecks(entry: string): Promise<void> {
  const check = await new Deno.Command(Deno.execPath(), {
    args: ['check', entry],
    stderr: 'piped',
  }).output();
  asserts.assert(check.success, new TextDecoder().decode(check.stderr));
}

describe('norm.design generateModels', () => {
  for (const name of ['small', 'full']) {
    it(`writes the hand-written files for the ${name} fixture`, async () => {
      const design = await fixture(name);
      const { files } = generateModels(design);
      asserts.assertEquals(
        Object.keys(files),
        [...design.entities.map((e) => `${e.key}.ts`), 'mod.ts'],
      );
      for (const [file, text] of Object.entries(files)) {
        const expected = await readTextFile(
          new URL(`${name}/${file}`, FIXTURES).pathname,
        );
        asserts.assertEquals(body(text), expected, file);
        asserts.assertEquals(generatedState(text), 'generated', file);
      }
      asserts.assertEquals(generateModels(design), generateModels(design));
    });

    it(`the ${name} fixture's files build the definitions checkDesign built`, async () => {
      const design = await fixture(name);
      const built = buildDesign(design);
      asserts.assertEquals(built.issues, []);
      await roundTrip(design, async (modules, dir) => {
        for (const e of design.entities) {
          asserts.assertEquals(
            comparable(modules[e.key], design, e.key),
            comparable(built.definitions[e.key], design, e.key),
            e.key,
          );
        }
        // The generated source is TypeScript a consumer compiles; Deno is
        // the lane with a checker to hand.
        if (isDeno) await typeChecks(`${dir}mod.ts`);
      });
    });
  }

  it('notes the snippets it pasted unchecked', async () => {
    asserts.assertEquals(generateModels(await fixture('small')).notes, []);
    asserts.assertEquals(generateModels(await fixture('full')).notes, [
      '18 code snippets were pasted as written and not checked: type-check the generated files.',
    ]);
  });

  it('escapes strings and quotes keys so they read back the same', async () => {
    const comment = "it's a \\ path\nsecond line \u2028 and \u2029, \u0007 end";
    const design: Design = {
      format: 1,
      name: 'App',
      entities: [{
        key: 'Odd',
        name: "o'dd",
        comment,
        columns: [
          { name: 'id', use: 'integer' },
          { name: 'first name', use: 'varchar', length: 9, comment },
          { name: 'café', use: 'text', nullable: true },
        ],
        pk: ['id'],
      }],
    };
    const text = generateModels(design).files['Odd.ts']!;
    asserts.assertStringIncludes(text, "'first name': Column.varchar(9)");
    asserts.assertStringIncludes(text, '\\u2028');
    asserts.assert(!text.includes('\u2028') && !text.includes('\u0007'));
    await roundTrip(design, async (modules) => {
      const def = modules.Odd as {
        name: string;
        comment?: string;
        columns: Record<string, { comment?: string }>;
      };
      asserts.assertEquals(def.name, "o'dd");
      asserts.assertEquals(def.columns['first name']?.comment, comment);
      asserts.assertEquals(
        normalise(def),
        normalise(buildDesign(design).definitions.Odd),
      );
    });
  });

  it('keeps integer-like column names in design order, and notes how JavaScript orders them', () => {
    const design: Design = {
      format: 1,
      name: 'App',
      entities: [{
        key: 'Grid',
        name: 'grid',
        columns: [
          { name: 'id', use: 'integer' },
          { name: '10', use: 'integer' },
          { name: '2', use: 'integer' },
        ],
        pk: ['id'],
      }],
    };
    const { files, notes } = generateModels(design);
    const text = files['Grid.ts']!;
    asserts.assert(
      text.indexOf('id:') < text.indexOf("'10':") &&
        text.indexOf("'10':") < text.indexOf("'2':"),
    );
    asserts.assertEquals(notes.length, 1);
    asserts.assertMatch(
      notes[0]!,
      /^Grid: column names '10', '2' look like integers/,
    );
  });

  it('breaks the schema across lines when it does not fit, and writes an empty one', () => {
    const entity = (key: string) => ({
      key,
      name: key.toLowerCase(),
      columns: [{ name: 'id', use: 'integer' }],
      pk: ['id'],
    });
    const empty = generateModels({ format: 1, name: 'App', entities: [] });
    asserts.assertStringIncludes(empty.files['mod.ts']!, "Schema('App', {});");
    const keys = [
      'Alpha',
      'Bravo',
      'Charlie',
      'Delta',
      'Echo',
      'Foxtrot',
      'Golf',
    ];
    const long = generateModels({
      format: 1,
      name: 'App',
      entities: keys.map(entity),
    });
    asserts.assertStringIncludes(
      long.files['mod.ts']!,
      "Schema('App', {\n  Alpha,\n",
    );
  });

  it('writes a literal default the column type accepts, for every factory that takes one', async () => {
    const literal: Partial<
      Record<CatalogueFactory['valueKind'], DesignDefault>
    > = {
      string: { value: 'x' },
      time: { value: '09:00' },
      number: { value: 1 },
      bigint: { bigint: '1' },
      boolean: { value: true },
      date: { date: '2024-01-01T00:00:00Z' },
      json: { value: { a: 1 } },
    };
    const columns: DesignColumn[] = [{ name: 'id', use: 'integer' }];
    for (const f of COLUMN_CATALOGUE) {
      const d = literal[f.valueKind];
      if (d === undefined || f.refuses.default !== undefined) continue;
      const params = Object.fromEntries(
        f.params.filter((p) => p.required && p.position !== null)
          .map((p) => [p.name, p.example]),
      );
      columns.push({ name: f.name, use: f.name, ...params, default: d });
    }
    columns.push(
      { name: 'eS', use: 'enum', values: ['a', 'b'], default: { value: 'b' } },
      { name: 'eN', use: 'enum', values: [1, 2], default: { value: 2 } },
      {
        name: 'eB',
        use: 'enum',
        values: { bigint: ['1', '2'] },
        default: { bigint: '2' },
      },
    );
    const input: Design = {
      format: 1,
      name: 'App',
      entities: [{ key: 'Lit', name: 'lit', columns, pk: ['id'] }],
    };
    const { design, issues } = parseDesign(input);
    asserts.assertEquals(issues, []);
    asserts.assertEquals(buildDesign(design!).issues, []);
    await roundTrip(design!, async (_modules, dir) => {
      if (isDeno) await typeChecks(`${dir}mod.ts`);
    });
  });

  it('lays out a deeply nested value in time linear in its size', () => {
    let value: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < 59; i++) value = { a: value, b: [1, 2] };
    const design: Design = {
      format: 1,
      name: 'App',
      entities: [{
        key: 'Deep',
        name: 'deep',
        columns: [
          { name: 'id', use: 'integer' },
          { name: 'doc', use: 'json', default: { value } },
        ],
        pk: ['id'],
      }],
    };
    asserts.assertEquals(parseDesign(design).issues, []);
    const text = generateModels(design).files['Deep.ts']!;
    asserts.assertStringIncludes(text, "leaf: 'x'");
  });
});
