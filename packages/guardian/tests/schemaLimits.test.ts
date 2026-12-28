/**
 * @fileoverview The limits `toOpenAPI()` / `toJSONSchema()` publish match the
 * ones `parse()` enforces.
 *
 * @module
 */

import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { type BaseGuardian, Guardian } from '../mod.ts';

type Schema = Record<string, unknown>;

const n = () => Guardian.number();
const b = () => Guardian.bigint();
const s = () => Guardian.string();
const a = () => Guardian.array(Guardian.number());
const r = () => Guardian.record(Guardian.number());

/** What the rules publish: `[rule, guardian, OpenAPI, JSON Schema if other]`. */
const PUBLISHED: Array<[string, BaseGuardian<unknown>, Schema, Schema?]> = [
  ['positive', n().positive(), { minimum: 0, exclusiveMinimum: true }, {
    exclusiveMinimum: 0,
  }],
  ['negative', n().negative(), { maximum: 0, exclusiveMaximum: true }, {
    exclusiveMaximum: 0,
  }],
  ['between', n().between(1, 9), { minimum: 1, maximum: 9 }],
  ['between exclusive', n().between(1, 9, false), {
    minimum: 1,
    exclusiveMinimum: true,
    maximum: 9,
    exclusiveMaximum: true,
  }, { exclusiveMinimum: 1, exclusiveMaximum: 9 }],
  ['validPort', n().validPort(), {
    format: 'integer',
    minimum: 0,
    maximum: 65535,
  }, { type: 'integer', minimum: 0, maximum: 65535 }],
  ['port', n().port(), { format: 'integer', minimum: 0, maximum: 65535 }, {
    type: 'integer',
    minimum: 0,
    maximum: 65535,
  }],
  ['latitude', n().latitude(), { minimum: -90, maximum: 90 }],
  ['longitude', n().longitude(), { minimum: -180, maximum: 180 }],
  ['safeInteger', n().safeInteger(), {
    format: 'integer',
    minimum: -9007199254740991,
    maximum: 9007199254740991,
  }, {
    type: 'integer',
    minimum: -9007199254740991,
    maximum: 9007199254740991,
  }],
  ['timestamp', n().timestamp(), {
    format: 'integer',
    minimum: 0,
    maximum: 8640000000000000,
  }, { type: 'integer', minimum: 0, maximum: 8640000000000000 }],
  ['unixSeconds', n().unixSeconds(), {
    format: 'unix-seconds',
    minimum: 0,
    maximum: 253402300799,
    multipleOf: 1,
  }],
  ['unixMillis', n().unixMillis(), {
    format: 'unix-millis',
    minimum: 978307200000,
    maximum: 253402300799999,
    multipleOf: 1,
  }],
  ['fullYear', n().fullYear(), {
    format: 'integer',
    minimum: 1900,
    maximum: 2099,
  }, { type: 'integer', minimum: 1900, maximum: 2099 }],
  ['percentage allowOver', n().percentage({ allowOver: true }), { minimum: 0 }],
  ['even', n().even(), { multipleOf: 2 }],
  ['evenlyDivisible', n().evenlyDivisible([4, -6]), { multipleOf: 12 }],
  ['evenlyDivisible by a float', n().evenlyDivisible([0.5, 3]), {
    multipleOf: 3,
  }],
  ['evenlyDivisible by zero', n().evenlyDivisible([0]), {}],
  ['negative multipleOf', n().multipleOf(-3), { multipleOf: 3 }],
  ['a float multiple is kept', n().multipleOf(0.5).multipleOf(3), {
    multipleOf: 0.5,
  }],
  ['a float multiple comes second', n().multipleOf(3).multipleOf(0.5), {
    multipleOf: 3,
  }],
  ['an unsafe common multiple', n().multipleOf(2 ** 40).multipleOf(3 ** 20), {
    multipleOf: 2 ** 40,
  }],
  ['non-finite limits', n().min(-Infinity).max(Infinity).min(NaN), {}],
  ['a set format', n().describe({ format: 'int32' }).validPort(), {
    format: 'int32',
    minimum: 0,
    maximum: 65535,
  }],
  ['bigint positive', b().positive(), {
    minimum: 0,
    exclusiveMinimum: true,
  }, { exclusiveMinimum: 0 }],
  ['uint(64)', b().uint(64), {
    minimum: 0,
    maximum: 2 ** 64,
    exclusiveMaximum: true,
  }, { minimum: 0, exclusiveMaximum: 2 ** 64 }],
  ['int(64)', b().int(64), {
    minimum: -(2 ** 63),
    maximum: 2 ** 63,
    exclusiveMaximum: true,
  }, { minimum: -(2 ** 63), exclusiveMaximum: 2 ** 63 }],
  ['uint beyond the number range', b().uint(2000), { minimum: 0 }],
  ['an inexact bigint', b().max(2n ** 53n + 1n).min(-(2n ** 53n) - 1n), {}],
  ['bigint multipleOf', b().multipleOf(-4n), { multipleOf: 4 }],
  ['bigint multipleOf zero', b().multipleOf(0n), {}],
  ['string length', s().length(3), { minLength: 3, maxLength: 3 }],
  ['string notEmpty', s().notEmpty(), { minLength: 1 }],
  ['string nonEmpty', s().nonEmpty(), { minLength: 1 }],
  ['impossible sizes', s().minLength(-1).maxLength(2.5), {}],
  ['flags that change matching: i', s().pattern(/^a/i), {}],
  ['flags that change matching: m', s().pattern(/^a/m), {}],
  ['flags that change matching: s', s().pattern(/a./s), {}],
  ['flags that change matching: v', s().pattern(/^a/v), {}],
  ['flags that do not: g y u', s().pattern(/^a/gyu), { pattern: '^a' }],
  ['an earlier pattern stays', s().pattern(/b/).pattern(/^a/i), {
    pattern: 'b',
  }],
  ['array length', a().length(2), { minItems: 2, maxItems: 2 }],
  ['record notEmpty', r().notEmpty(), { minProperties: 1 }],
  ['record nonEmpty', r().nonEmpty(), { minProperties: 1 }],
  ['record minSize/maxSize', r().minSize(1).maxSize(3), {
    minProperties: 1,
    maxProperties: 3,
  }],
  ['record size', r().size(2), { minProperties: 2, maxProperties: 2 }],
];

/** The keys the rules above do not decide. */
const limitsOf = (
  {
    type: _t,
    $schema: _s,
    items: _i,
    additionalProperties: _a,
    ...rest
  }: Schema,
): Schema => rest;

/** A JSON Schema 2020-12 validator for the keywords guardian publishes. */
const accepts = (schema: Schema, value: unknown): boolean => {
  const num = value as number | bigint;
  const size = typeof value === 'string'
    ? [...value].length
    : Array.isArray(value)
    ? value.length
    : typeof value === 'object'
    ? Object.keys(value as object).length
    : 0;
  return Object.entries(schema).every(([key, limit]) => {
    const l = limit as number;
    switch (key) {
      case '$schema':
      case 'format':
      case 'items':
      case 'additionalProperties':
        return true;
      case 'type':
        return limit !== 'integer' || typeof value === 'bigint' ||
          Number.isInteger(value);
      case 'minimum':
        return num >= l;
      case 'maximum':
        return num <= l;
      case 'exclusiveMinimum':
        return num > l;
      case 'exclusiveMaximum':
        return num < l;
      case 'multipleOf':
        return typeof num === 'bigint' ? num % BigInt(l) === 0n : num % l === 0;
      case 'minLength':
      case 'minItems':
      case 'minProperties':
        return size >= l;
      case 'maxLength':
      case 'maxItems':
      case 'maxProperties':
        return size <= l;
      case 'pattern':
        return new RegExp(limit as string, 'u').test(value as string);
      default:
        throw new Error(`keyword not evaluated: ${key}`);
    }
  });
};

// deno-lint-ignore no-explicit-any
type Rule = [string, (g: any) => BaseGuardian<unknown>];

const NUMBER_RULES: Rule[] = [
  ['min(5)', (g) => g.min(5)],
  ['min(0)', (g) => g.min(0)],
  ['max(10)', (g) => g.max(10)],
  ['max(0)', (g) => g.max(0)],
  ['range(1, 6)', (g) => g.range(1, 6)],
  ['between(1, 6)', (g) => g.between(1, 6)],
  ['between(0, 5, false)', (g) => g.between(0, 5, false)],
  ['positive', (g) => g.positive()],
  ['negative', (g) => g.negative()],
  ['integer', (g) => g.integer()],
  ['safeInteger', (g) => g.safeInteger()],
  ['multipleOf(4)', (g) => g.multipleOf(4)],
  ['multipleOf(-6)', (g) => g.multipleOf(-6)],
  ['even', (g) => g.even()],
  ['evenlyDivisible([3, 5])', (g) => g.evenlyDivisible([3, 5])],
  ['validPort', (g) => g.validPort()],
  ['timestamp', (g) => g.timestamp()],
  ['unixSeconds', (g) => g.unixSeconds()],
  ['unixMillis', (g) => g.unixMillis()],
  ['latitude', (g) => g.latitude()],
  ['longitude', (g) => g.longitude()],
  ['percentage', (g) => g.percentage()],
  ['percentage(allowOver)', (g) => g.percentage({ allowOver: true })],
  ['probability', (g) => g.probability()],
  ['bps', (g) => g.bps()],
  ['fullYear', (g) => g.fullYear()],
  ['naturalNumber', (g) => g.naturalNumber()],
];

const BIGINT_RULES: Rule[] = [
  ['min(5n)', (g) => g.min(5n)],
  ['max(10n)', (g) => g.max(10n)],
  ['positive', (g) => g.positive()],
  ['negative', (g) => g.negative()],
  ['nonNegative', (g) => g.nonNegative()],
  ['uint(8)', (g) => g.uint(8)],
  ['int(8)', (g) => g.int(8)],
  ['uint(64)', (g) => g.uint(64)],
  ['int(64)', (g) => g.int(64)],
  ['range(-4n, 6n)', (g) => g.range(-4n, 6n)],
  ['between(1n, 9n)', (g) => g.between(1n, 9n)],
  ['greaterThan(0n)', (g) => g.greaterThan(0n)],
  ['lessThan(5n)', (g) => g.lessThan(5n)],
  ['greaterThanOrEqual(0n)', (g) => g.greaterThanOrEqual(0n)],
  ['lessThanOrEqual(5n)', (g) => g.lessThanOrEqual(5n)],
  ['even', (g) => g.even()],
  ['multipleOf(3n)', (g) => g.multipleOf(3n)],
];

const STRING_RULES: Rule[] = [
  ['minLength(2)', (g) => g.minLength(2)],
  ['minLength(1)', (g) => g.minLength(1)],
  ['maxLength(3)', (g) => g.maxLength(3)],
  ['maxLength(5)', (g) => g.maxLength(5)],
  ['length(3)', (g) => g.length(3)],
  ['notEmpty', (g) => g.notEmpty()],
  ['pattern(/c$/g)', (g) => g.pattern(/c$/g)],
];

const ARRAY_RULES: Rule[] = [
  ['minLength(2)', (g) => g.minLength(2)],
  ['minLength(0)', (g) => g.minLength(0)],
  ['maxLength(3)', (g) => g.maxLength(3)],
  ['maxLength(4)', (g) => g.maxLength(4)],
  ['length(2)', (g) => g.length(2)],
  ['notEmpty', (g) => g.notEmpty()],
];

const RECORD_RULES: Rule[] = [
  ['notEmpty', (g) => g.notEmpty()],
  ['minSize(2)', (g) => g.minSize(2)],
  ['minSize(1)', (g) => g.minSize(1)],
  ['maxSize(3)', (g) => g.maxSize(3)],
  ['maxSize(4)', (g) => g.maxSize(4)],
  ['size(2)', (g) => g.size(2)],
];

const sizes = [0, 1, 2, 3, 4, 5, 6];
const SUITES: Array<[string, () => unknown, Rule[], unknown[]]> = [
  ['number', n, NUMBER_RULES, [
    ...[-9007199254740992, -9007199254740991, -181, -180, -91, -90, -12, -6],
    ...[-4, -3, -2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2, 3, 4, 5, 5.5, 6, 9],
    ...[10, 11, 12, 15, 30, 60, 90, 91, 100, 101, 180, 181, 1899, 1900],
    ...[2099, 2100, 10000, 10001, 65535, 65536, 253402300799, 253402300800],
    ...[978307199999, 978307200000, 978307200000.5, 253402300799999],
    ...[253402300800000, 8640000000000000, 8640000000000001],
    ...[9007199254740991, 9007199254740992],
  ]],
  ['bigint', b, BIGINT_RULES, [
    ...[-(2n ** 63n) - 1n, -(2n ** 63n), -129n, -128n, -6n, -4n, -3n, -1n],
    ...[0n, 1n, 2n, 3n, 4n, 5n, 6n, 9n, 10n, 11n, 12n, 127n, 128n, 255n],
    ...[256n, 2n ** 63n - 1n, 2n ** 63n, 2n ** 64n - 1n, 2n ** 64n],
  ]],
  // No astral characters: `parse()` counts them as 2, JSON Schema as 1.
  ['string', s, STRING_RULES, [
    ...['', ' ', '   ', 'a', 'c', 'ab', 'bc', 'abc', 'abd', 'abcd', 'abcc'],
    ...['abcde', 'abcdef'],
  ]],
  ['array', a, ARRAY_RULES, sizes.map((size) => Array(size).fill(1))],
  [
    'record',
    r,
    RECORD_RULES,
    sizes.map((size) =>
      Object.fromEntries(Array.from({ length: size }, (_, i) => [`k${i}`, i]))
    ),
  ],
];

describe('guardian published limits', () => {
  describe('per rule', () => {
    for (const [name, guardian, openapi, jsonSchema] of PUBLISHED) {
      it(name, () => {
        asserts.assertEquals(limitsOf(guardian.toOpenAPI()), {
          // BigIntGuardian always publishes this.
          ...(guardian.toOpenAPI().type === 'integer'
            ? { format: 'int64' }
            : {}),
          ...openapi,
        });
        const { type, ...limits } = jsonSchema ?? openapi;
        const emitted = guardian.toJSONSchema();
        if (type) asserts.assertEquals(emitted.type, type);
        const { format, ...rest } = limitsOf(emitted);
        const { format: expected, ...wanted } = limits;
        asserts.assertEquals(rest, wanted);
        if (emitted.type !== 'integer') asserts.assertEquals(format, expected);
      });
    }
  });

  describe('a value passes the JSON Schema exactly when parse() takes it', () => {
    for (const [type, base, rules, values] of SUITES) {
      it(type, () => {
        const chains = rules.flatMap(([first, one]) => [
          [first, one(base())] as const,
          ...rules
            // Two patterns are not combined.
            .filter(([second]) =>
              !(first.startsWith('pattern') && second.startsWith('pattern'))
            )
            .map(([second, two]) =>
              [`${first}.${second}`, two(one(base()))] as const
            ),
        ]);
        for (const [name, guardian] of chains) {
          const schema = guardian.toJSONSchema();
          for (const value of values) {
            // notEmpty() also trims, which no keyword says.
            if (
              name.includes('notEmpty') && typeof value === 'string' &&
              value !== '' && value.trim() === ''
            ) continue;
            const [error] = guardian.safeParse(value);
            asserts.assertEquals(
              accepts(schema, value),
              error === null,
              `${name} on ${String(value)}: ${JSON.stringify(schema)}`,
            );
          }
        }
      });
    }
  });

  describe('exclusive bounds in nested schemas', () => {
    const Positive = Guardian.number().positive();
    const Negative = Guardian.number().negative();
    const kind = (v: string) => Guardian.literal(v);
    const nested: Array<[string, { toJSONSchema(): Schema }]> = [
      ['object', Guardian.object({ p: Positive, q: Negative })],
      ['array', Guardian.array(Guardian.array(Positive))],
      ['set', Guardian.set(Positive)],
      ['tuple', Guardian.tuple([Positive]).rest(Negative)],
      ['record', Guardian.record(Positive)],
      ['map', Guardian.map(Positive, Negative)],
      [
        'discriminated union',
        Guardian.discriminatedUnion('kind', [
          Guardian.object({ kind: kind('a'), p: Positive }),
          Guardian.object({ kind: kind('b'), p: Negative }),
        ]),
      ],
      ['intersection', Guardian.intersection(Positive, Negative)],
      ['lazy', Guardian.lazy(() => Positive)],
      ['preprocess', Guardian.preprocess((v) => v, Positive)],
      ['optional', Guardian.object({ p: Positive.optional() })],
      ['nullable', Positive.nullable()],
    ];
    for (const [name, guardian] of nested) {
      it(name, () => {
        const emitted = JSON.stringify(guardian.toJSONSchema());
        asserts.assertMatch(emitted, /"exclusiveM(in|ax)imum":0/);
        asserts.assertNotMatch(
          emitted,
          /"exclusiveM(in|ax)imum":(true|false)/,
        );
      });
    }

    it('drops a flag that marks no bound exclusive', () => {
      const emitted = Guardian.number()
        .max(9)
        .describe({ exclusiveMinimum: true, exclusiveMaximum: false })
        .toJSONSchema();
      asserts.assertEquals(limitsOf(emitted), { maximum: 9 });
    });

    it('leaves what is not a flag alone', () => {
      const emitted = Guardian.object({
        exclusiveMinimum: Guardian.number().describe({ exclusiveMaximum: 5 }),
      }).toJSONSchema();
      asserts.assertEquals(emitted.properties, {
        exclusiveMinimum: { type: 'number', exclusiveMaximum: 5 },
      });
    });
  });

  it('leaves the receiver as it was', () => {
    const receivers: Array<[BaseGuardian<unknown>, () => unknown]> = [];
    for (const [, base, rules] of SUITES) {
      // deno-lint-ignore no-explicit-any
      const first = rules[0]![1](base()) as any;
      for (const [, rule] of rules) receivers.push([first, () => rule(first)]);
    }
    for (const [receiver, chain] of receivers) {
      const before = receiver.toOpenAPI();
      chain();
      asserts.assertEquals(receiver.toOpenAPI(), before);
    }
  });
});
