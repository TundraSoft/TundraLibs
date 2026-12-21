/**
 * @fileoverview Holds the column catalogue to the real builders: every
 * factory, its arity, and for every factory × flag whether the builder
 * and `Entity()` accept, refuse, or lack it.
 * @module
 */
import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '@tundralibs/guardian';
import { Column, Entity } from '../definition/mod.ts';
import { NormDefinitionError } from '../errors/mod.ts';
import { CATALOGUE_FLAGS, COLUMN_CATALOGUE } from './catalogue.ts';
import type { CatalogueFactory, CatalogueFlag } from './types/mod.ts';

type Outcome = 'ok' | 'missing' | 'refused';
type Builder = Record<string, (...args: unknown[]) => unknown>;

const SAMPLE_VALUES: Record<CatalogueFactory['valueKind'], unknown> = {
  string: 'x',
  time: '09:00',
  number: 1,
  bigint: 1n,
  boolean: true,
  date: new Date(0),
  json: {},
  // A generator: Entity() cannot freeze a literal non-empty Uint8Array.
  binary: () => new Uint8Array(1),
  enum: 'active',
};

const SAMPLE_GUARDS: Record<CatalogueFactory['valueKind'], () => unknown> = {
  string: () => Guardian.string(),
  time: () => Guardian.string(),
  number: () => Guardian.number(),
  bigint: () => Guardian.bigint(),
  boolean: () => Guardian.boolean(),
  date: () => Guardian.date(),
  json: () => Guardian.unknown(),
  binary: () => Guardian.unknown(),
  enum: () => Guardian.unknown(),
};

/** `factory` built from its example parameters; `form` adds that
 * optional parameter. */
function build(factory: CatalogueFactory, form?: string): Builder {
  const args: unknown[] = [];
  for (const p of factory.params) {
    if (p.position === null || (!p.required && p.name !== form)) continue;
    const v = p.kind === 'code'
      ? (p.name === 'schema' ? Guardian.object({}) : (x: unknown) => String(x))
      : p.example;
    args[p.position] = p.inOptions === true ? { [p.name]: v } : v;
  }
  return (Column as unknown as Builder)[factory.name]!(...args) as Builder;
}

function flagArg(flag: CatalogueFlag, factory: CatalogueFactory): unknown[] {
  if (flag.kind === 'boolean') return [];
  if (flag.kind === 'string') return ['old'];
  if (flag.kind === 'default') return [SAMPLE_VALUES[factory.valueKind]];
  return [
    flag.name === 'guard'
      ? SAMPLE_GUARDS[factory.valueKind]()
      : (v: unknown) => v,
  ];
}

/** Whether `Entity()` accepts `column` beside a key and the mask source. */
function entityOutcome(column: unknown, type: 'TABLE' | 'VIEW'): Outcome {
  try {
    Entity(
      't',
      {
        id: Column.integer(),
        name: Column.varchar(10),
        c: column as Builder as never,
      },
      type === 'TABLE' ? { pk: ['id'] } : {
        type: 'VIEW',
        query: { type: 'SELECT', table: 'src', projection: {} },
      } as never,
    );
    return 'ok';
  } catch (e) {
    if (e instanceof NormDefinitionError) return 'refused';
    throw e;
  }
}

/** What the real builder and `Entity()` make of `flag` on `builder`. */
function outcome(
  builder: Builder,
  flag: CatalogueFlag,
  factory: CatalogueFactory,
  type: 'TABLE' | 'VIEW' = 'TABLE',
): Outcome {
  let b = builder;
  for (const step of [flag.requires, flag.name]) {
    if (step === undefined) continue;
    const method = b[step];
    if (typeof method !== 'function') return 'missing';
    try {
      const f = CATALOGUE_FLAGS.find((x) => x.name === step)!;
      b = method.apply(b, flagArg(f, factory)) as Builder;
    } catch (e) {
      if (e instanceof NormDefinitionError) return 'refused';
      throw e;
    }
  }
  return entityOutcome(b, type);
}

describe('norm.design catalogue', () => {
  it('names every Column factory, in Column order', () => {
    asserts.assertEquals(
      COLUMN_CATALOGUE.map((f) => f.name),
      Object.keys(Column),
    );
  });

  it("counts each factory's leading positional parameters without a default as its arity", () => {
    for (const f of COLUMN_CATALOGUE) {
      const plain = f.params.filter((p) =>
        p.position !== null && p.inOptions !== true && p.default === undefined
      );
      asserts.assertEquals(
        plain.length,
        (Column as unknown as Builder)[f.name]!.length,
        f.name,
      );
    }
  });

  it('builds every factory from its example parameters, and Entity() accepts it', () => {
    for (const f of COLUMN_CATALOGUE) {
      asserts.assertEquals(entityOutcome(build(f), 'TABLE'), 'ok', f.name);
    }
  });

  it('gives, for every factory and flag, the verdict the builder and Entity() give', () => {
    for (const f of COLUMN_CATALOGUE) {
      const forms = [undefined, ...(f.forms ?? []).map((x) => x.param)];
      for (const form of forms) {
        const refuses = {
          ...f.refuses,
          ...f.forms?.find((x) => x.param === form)?.refuses,
        };
        for (const flag of CATALOGUE_FLAGS) {
          asserts.assertEquals(
            outcome(build(f, form), flag, f),
            refuses[flag.name] === undefined ? 'ok' : 'refused',
            `${f.name}${form ? `(${form})` : ''}.${flag.name}`,
          );
        }
      }
    }
  });

  it('a flag that requires another is missing from the chain without it', () => {
    const varchar = COLUMN_CATALOGUE[0]!;
    for (const flag of CATALOGUE_FLAGS.filter((x) => x.requires)) {
      asserts.assertEquals(
        outcome(build(varchar), { ...flag, requires: undefined }, varchar),
        'missing',
        flag.name,
      );
    }
  });

  it('a VIEW refuses exactly the table-only flags, and the factories with a preset default', () => {
    const varchar = COLUMN_CATALOGUE[0]!;
    for (const flag of CATALOGUE_FLAGS) {
      asserts.assertEquals(
        outcome(build(varchar), flag, varchar, 'VIEW'),
        flag.tableOnly === true ? 'refused' : 'ok',
        flag.name,
      );
    }
    for (const f of COLUMN_CATALOGUE) {
      asserts.assertEquals(
        entityOutcome(build(f), 'VIEW'),
        f.presetDefault === true ? 'refused' : 'ok',
        f.name,
      );
    }
  });

  it("names each size parameter as norm's issues name it", () => {
    for (const f of COLUMN_CATALOGUE) {
      for (const p of f.params.filter((x) => x.kind === 'integer')) {
        const args = f.params.map((x) => x.name === p.name ? -1 : x.example);
        const column = (Column as unknown as Builder)[f.name]!(...args);
        let paths: string[] = [];
        try {
          Entity('t', { id: Column.integer(), c: column as never }, {
            pk: ['id'],
          });
        } catch (e) {
          if (!(e instanceof NormDefinitionError)) throw e;
          paths = e.context.issues.map((i) => i.path);
        }
        asserts.assert(
          paths.includes(`columns.c.${p.specField ?? p.name}`),
          `${f.name}.${p.name}: ${paths.join(', ')}`,
        );
      }
    }
  });

  it('knows every public method of every builder class', () => {
    const known = new Set<string>(CATALOGUE_FLAGS.map((x) => x.name));
    for (const f of COLUMN_CATALOGUE) {
      for (const form of [undefined, ...(f.forms ?? []).map((x) => x.param)]) {
        let proto = Object.getPrototypeOf(build(f, form));
        while (proto !== null && proto !== Object.prototype) {
          for (const name of Object.getOwnPropertyNames(proto)) {
            if (name === 'constructor' || name.startsWith('_')) continue;
            asserts.assert(
              known.has(name),
              `${f.name}: unknown method ${name}`,
            );
          }
          proto = Object.getPrototypeOf(proto);
        }
      }
    }
  });
});
