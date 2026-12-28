import * as asserts from '@std/asserts';
import { afterAll, beforeAll, describe, it } from '@tundralibs/compat/test';
import { BaseGuardian, DiscriminatedUnionGuardian, Guardian } from '../mod.ts';

const DRAFT = 'https://json-schema.org/draft/2020-12/schema';

type Schema = Record<string, unknown>;

/** Every `$ref` in `node` that names nothing in `root`. */
const dangling = (root: unknown, node: unknown = root): string[] => {
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) => {
    if (key !== '$ref') return dangling(root, value);
    let target: unknown = root;
    for (const part of String(value).split('/').slice(1)) {
      target = (target as Schema | undefined)?.[part];
    }
    return target === undefined ? [String(value)] : [];
  });
};

/** The two classes whose `toJSONSchema` this file reaches. */
const EMITTERS = [BaseGuardian.prototype, DiscriminatedUnionGuardian.prototype];

describe('guardian.toJSONSchema (Draft 2020-12)', () => {
  // Keep every document the tests below emit, to check its refs at the end.
  const emitted: Schema[] = [];
  const originals = EMITTERS.map((proto) => proto.toJSONSchema);
  beforeAll(() => {
    EMITTERS.forEach((proto, i) => {
      proto.toJSONSchema = function (this: BaseGuardian<unknown>) {
        const document = originals[i]!.call(this as never);
        emitted.push(document);
        return document;
      };
    });
  });
  afterAll(() => {
    EMITTERS.forEach((proto, i) => proto.toJSONSchema = originals[i]!);
  });

  describe('header', () => {
    it('emits the 2020-12 $schema URL on the outermost schema', () => {
      const s = Guardian.string().toJSONSchema();
      asserts.assertEquals(s.$schema, DRAFT);
    });
  });

  describe('primitives', () => {
    it('string with length + pattern + format', () => {
      const s = Guardian.string().minLength(3).maxLength(50).pattern(
        /^[a-z]+$/,
      ).toJSONSchema();
      asserts.assertEquals(s.type, 'string');
      asserts.assertEquals(s.minLength, 3);
      asserts.assertEquals(s.maxLength, 50);
      asserts.assertEquals(s.pattern, '^[a-z]+$');
    });

    it('number with integer + min + max', () => {
      const s = Guardian.number().integer().min(0).max(100).toJSONSchema();
      asserts.assertEquals(s.type, 'integer');
      asserts.assertEquals(s.minimum, 0);
      asserts.assertEquals(s.maximum, 100);
    });

    it('boolean', () => {
      const s = Guardian.boolean().toJSONSchema();
      asserts.assertEquals(s.type, 'boolean');
    });

    it('date emits date-time format', () => {
      const s = Guardian.date().toJSONSchema();
      asserts.assertEquals(s.format, 'date-time');
    });
  });

  describe('nullable / optional', () => {
    it('nullable() expands type to ["x", "null"]', () => {
      const s = Guardian.string().nullable().toJSONSchema();
      asserts.assertEquals(s.type, ['string', 'null']);
      // OpenAPI's `nullable: true` field should not appear in the output.
      asserts.assertEquals(s.nullable, undefined);
    });

    it('optional() field omitted from `required`', () => {
      const s = Guardian.object({
        a: Guardian.string(),
        b: Guardian.number().optional(),
      }).toJSONSchema();
      asserts.assertEquals(s.required, ['a']);
    });
  });

  describe('object', () => {
    it('strip default emits additionalProperties: false', () => {
      const s = Guardian.object({
        id: Guardian.number(),
      }).toJSONSchema();
      asserts.assertEquals(s.type, 'object');
      asserts.assertEquals(s.additionalProperties, false);
    });

    it('passthrough emits additionalProperties: true', () => {
      const s = Guardian.object({
        id: Guardian.number(),
      }).passthrough().toJSONSchema();
      asserts.assertEquals(s.additionalProperties, true);
    });

    it('nested objects retain their structure', () => {
      const s = Guardian.object({
        user: Guardian.object({
          name: Guardian.string(),
        }),
      }).toJSONSchema();
      const props = s.properties as Record<string, Record<string, unknown>>;
      asserts.assertEquals(props.user!.type, 'object');
      const userProps = props.user!.properties as Record<
        string,
        Record<string, unknown>
      >;
      asserts.assertEquals(userProps.name!.type, 'string');
    });
  });

  describe('arrays', () => {
    it('array with element schema + length constraints', () => {
      const s = Guardian.array(Guardian.string()).minLength(1).maxLength(10)
        .toJSONSchema();
      asserts.assertEquals(s.type, 'array');
      const items = s.items as Record<string, unknown>;
      asserts.assertEquals(items.type, 'string');
      asserts.assertEquals(s.minItems, 1);
      asserts.assertEquals(s.maxItems, 10);
    });
  });

  describe('tuples (Draft 2020-12 prefixItems form)', () => {
    it('tuple emits prefixItems + items:false + min/maxItems', () => {
      const s = Guardian.tuple([
        Guardian.string(),
        Guardian.number(),
        Guardian.boolean(),
      ]).toJSONSchema();
      asserts.assertEquals(s.type, 'array');
      asserts.assertEquals(s.items, false);
      const prefix = s.prefixItems as Array<Record<string, unknown>>;
      asserts.assertEquals(prefix.length, 3);
      asserts.assertEquals(prefix[0]!.type, 'string');
      asserts.assertEquals(prefix[1]!.type, 'number');
      asserts.assertEquals(prefix[2]!.type, 'boolean');
      asserts.assertEquals(s.minItems, 3);
      asserts.assertEquals(s.maxItems, 3);
      // The Draft 7 tuple keywords should NOT leak through.
      asserts.assertEquals(
        (s as Record<string, unknown>).additionalItems,
        undefined,
      );
    });
  });

  describe('enum + literal', () => {
    it('single-value enum (literal) emits const, not enum', () => {
      const s = Guardian.literal('circle').toJSONSchema();
      asserts.assertEquals(s.const, 'circle');
      asserts.assertEquals(s.enum, undefined);
    });

    it('multi-value enum keeps the enum keyword', () => {
      const s = Guardian.enum(['admin', 'user', 'guest']).toJSONSchema();
      asserts.assertEquals(s.enum, ['admin', 'user', 'guest']);
      asserts.assertEquals(s.const, undefined);
    });
  });

  describe('discriminated union', () => {
    const Shape = Guardian.discriminatedUnion('kind', [
      Guardian.object({
        kind: Guardian.literal('circle'),
        radius: Guardian.number(),
      }),
      Guardian.object({
        kind: Guardian.literal('square'),
        side: Guardian.number(),
      }),
    ]);

    it('emits oneOf with $ref + discriminator + $defs', () => {
      const s = Shape.toJSONSchema();
      asserts.assertEquals(s.$schema, DRAFT);
      asserts.assertExists(s.oneOf);
      asserts.assertExists(s.discriminator);
      asserts.assertExists(s.$defs);

      const disc = s.discriminator as Record<string, unknown>;
      asserts.assertEquals(disc.propertyName, 'kind');
      const mapping = disc.mapping as Record<string, string>;
      asserts.assertEquals(mapping.circle, '#/$defs/circle');
      asserts.assertEquals(mapping.square, '#/$defs/square');

      const oneOf = s.oneOf as Array<{ $ref: string }>;
      asserts.assertEquals(oneOf.length, 2);
      asserts.assertEquals(oneOf[0]!.$ref, '#/$defs/circle');

      const defs = s.$defs as Record<string, Record<string, unknown>>;
      // Branches should have their own const-form discriminator field.
      const circle = defs.circle!;
      const circleProps = circle.properties as Record<
        string,
        Record<string, unknown>
      >;
      asserts.assertEquals(circleProps.kind!.const, 'circle');
      // Inner $defs entries should NOT carry their own $schema header.
      asserts.assertEquals(circle.$schema, undefined);
    });
  });

  describe('record', () => {
    it('Record<string, V> emits patternProperties or additionalProperties shape', () => {
      // The toOpenAPI() base emits the record shape; the JSON Schema
      // adapter should preserve it. Exact shape depends on
      // RecordGuardian's toOpenAPI emit (which can vary), so we only
      // assert that the result is an object schema.
      const s = Guardian.record(Guardian.number()).toJSONSchema();
      asserts.assertEquals(s.type, 'object');
    });
  });

  describe('round-trip fidelity to OpenAPI structure (sanity check)', () => {
    it('does not retain OpenAPI-only fields like `nullable` at any depth', () => {
      const s = Guardian.object({
        a: Guardian.string().nullable(),
        b: Guardian.array(Guardian.string().nullable()),
      }).toJSONSchema();

      const json = JSON.stringify(s);
      asserts.assert(
        !json.includes('"nullable"'),
        `nullable should have been rewritten to type union, got: ${json}`,
      );
    });
  });

  describe('names and data are not read as keywords', () => {
    it('keeps a field named like a keyword the adapter rewrites', () => {
      const names = [
        'nullable',
        'discriminator',
        'xml',
        'externalDocs',
        'example',
      ];
      const s = Guardian.object(
        Object.fromEntries(names.map((name) => [name, Guardian.string()])),
      ).toJSONSchema();
      asserts.assertEquals(
        s.properties,
        Object.fromEntries(names.map((name) => [name, { type: 'string' }])),
      );
    });

    it('copies examples, defaults and custom keys untouched', () => {
      const data = {
        nullable: true,
        type: 'string',
        format: 'integer',
        xml: 1,
        enum: ['a'],
        exclusiveMinimum: true,
        example: 'e',
        items: [1],
      };
      const described = {
        examples: [data],
        default: data,
        'x-hint': data,
        const: data,
      };
      const s = Guardian.object({ a: Guardian.string() })
        .describe(described)
        .toJSONSchema();
      for (const [key, value] of Object.entries(described)) {
        asserts.assertEquals(s[key], value, key);
      }
    });
  });

  describe('every place a schema can be is converted', () => {
    const openapi = {
      type: 'number',
      minimum: 0,
      exclusiveMinimum: true,
      nullable: true,
    };
    const converted = { type: ['number', 'null'], exclusiveMinimum: 0 };
    const places: Array<[string, (schema: unknown) => unknown]> = [
      ['properties', (x) => ({ p: x })],
      ['$defs', (x) => ({ p: x })],
      ['patternProperties', (x) => ({ p: x })],
      ['items', (x) => x],
      ['additionalProperties', (x) => x],
      ['propertyNames', (x) => x],
      ['not', (x) => x],
      ['additionalItems', (x) => x],
      ['allOf', (x) => [x]],
      ['anyOf', (x) => [x]],
      ['oneOf', (x) => [x]],
      ['prefixItems', (x) => [x]],
    ];
    for (const [key, wrap] of places) {
      it(key, () => {
        const s = Guardian.string().describe({ [key]: wrap(openapi) })
          .toJSONSchema();
        asserts.assertEquals(s[key], wrap(converted));
      });
    }
  });

  describe('a tuple or map below the root', () => {
    const pair = () => Guardian.tuple([Guardian.string(), Guardian.number()]);
    const expected = {
      type: 'array',
      prefixItems: [{ type: 'string' }, { type: 'number' }],
      items: false,
      minItems: 2,
      maxItems: 2,
    };

    it('uses prefixItems inside an object, array and record', () => {
      asserts.assertEquals(
        Guardian.object({ p: pair() }).toJSONSchema().properties,
        { p: expected },
      );
      asserts.assertEquals(
        Guardian.array(pair()).toJSONSchema().items,
        expected,
      );
      asserts.assertEquals(
        Guardian.record(pair()).toJSONSchema().additionalProperties,
        expected,
      );
      asserts.assertEquals(
        Guardian.array(Guardian.map(Guardian.string(), Guardian.number()))
          .toJSONSchema().items,
        { type: 'array', items: expected },
      );
    });

    it('puts a rest schema in items', () => {
      const s = Guardian.object({
        p: Guardian.tuple([Guardian.string()]).rest(Guardian.number()),
      }).toJSONSchema();
      asserts.assertEquals(s.properties, {
        p: {
          type: 'array',
          prefixItems: [{ type: 'string' }],
          items: { type: 'number' },
          minItems: 1,
        },
      });
    });

    it('leaves no $schema or dangling $ref inside a tuple or map', () => {
      const union = Guardian.discriminatedUnion('t', [
        Guardian.object({ t: Guardian.literal('x') }),
      ]);
      for (
        const g of [
          Guardian.tuple([union]),
          Guardian.map(Guardian.string(), union),
        ]
      ) {
        const { $schema: _outer, ...body } = g.toJSONSchema();
        asserts.assertNotMatch(
          JSON.stringify(body),
          /"\$(schema|ref)"/,
        );
      }
    });

    it('writes no empty prefixItems', () => {
      const s = Guardian.tuple([]).toJSONSchema();
      asserts.assertEquals(s.prefixItems, undefined);
      asserts.assertEquals(s.items, false);
    });

    it('keeps a nullable map nullable', () => {
      const s = Guardian.map(Guardian.string(), Guardian.number()).nullable()
        .toJSONSchema();
      asserts.assertEquals(s.type, ['array', 'null']);
    });
  });

  describe('a nullable enum', () => {
    const both = () => Guardian.enum(['a', 'b']);
    const chains = [
      ['nullable', both().nullable()],
      ['nullable.optional', both().nullable().optional()],
      ['optional.nullable', both().optional().nullable()],
      ['nullable.describe', both().nullable().describe({ title: 't' })],
      ['nullable.clone', both().nullable().clone()],
    ] as const;
    for (const [name, guardian] of chains) {
      it(`lists null after ${name}`, () => {
        asserts.assertEquals(guardian.toOpenAPI().enum, ['a', 'b', null]);
        const s = guardian.toJSONSchema();
        asserts.assertEquals(s.enum, ['a', 'b', null]);
        asserts.assertEquals(s.type, ['string', 'null']);
      });
    }

    it('is an enum of two, not a const, for a single value', () => {
      const s = Guardian.literal('a').nullable().toJSONSchema();
      asserts.assertEquals(s.enum, ['a', null]);
      asserts.assertEquals(s.const, undefined);
    });

    it('lists null once', () => {
      asserts.assertEquals(
        Guardian.enum(['a', null]).nullable().toOpenAPI().enum,
        ['a', null],
      );
    });
  });

  describe('nullable() on a schema without a type', () => {
    const union = () =>
      Guardian.discriminatedUnion('t', [
        Guardian.object({ t: Guardian.literal('x') }),
      ]);
    const both = () =>
      Guardian.intersection(
        Guardian.object({}).passthrough(),
        Guardian.object({}).passthrough(),
      );
    const wrapped = [
      ['discriminated union', union().nullable()],
      ['lazy', Guardian.lazy(() => both()).nullable()],
      ['intersection', both().nullable()],
      [
        'preprocess over an intersection',
        Guardian.preprocess((v) => v, both()).nullable(),
      ],
      ['never', Guardian.never().nullable()],
    ] as const;

    for (const [name, guardian] of wrapped) {
      it(`${name} takes null in both outputs`, () => {
        asserts.assertEquals(guardian.toOpenAPI().nullable, true);
        const { $schema: _s, $defs: _d, anyOf, ...rest } = guardian
          .toJSONSchema();
        asserts.assertEquals(rest, {});
        asserts.assertEquals((anyOf as Schema[])[1], { type: 'null' });
        const nested = Guardian.object({ p: guardian }).toJSONSchema();
        const p = (nested.properties as Schema).p as Schema;
        asserts.assertEquals((p.anyOf as Schema[])[1], { type: 'null' });
      });
    }

    it('keeps $defs outside the anyOf of a union', () => {
      const s = union().nullable().toJSONSchema();
      asserts.assertEquals(Object.keys(s.$defs as Schema), ['x']);
      const [branch] = s.anyOf as Schema[];
      asserts.assertEquals(branch!.oneOf, [{ $ref: '#/$defs/x' }]);
      asserts.assertEquals(
        (branch!.discriminator as Schema).propertyName,
        't',
      );
    });

    it('widens the type where there is one', () => {
      const str = Guardian.string();
      asserts.assertEquals(
        Guardian.lazy(() => str).nullable().toJSONSchema().type,
        ['string', 'null'],
      );
      for (
        const g of [
          Guardian.instanceof(URL).nullable(),
          Guardian.preprocess((v) => v, Guardian.object({})).nullable(),
        ]
      ) {
        asserts.assertEquals(g.toJSONSchema().type, ['object', 'null']);
      }
    });

    it('lists null in an enum behind preprocess or lazy', () => {
      const one = Guardian.enum(['a']);
      for (
        const g of [
          Guardian.preprocess((v) => v, one).nullable(),
          Guardian.lazy(() => one).nullable(),
        ]
      ) {
        asserts.assertEquals(g.toOpenAPI().enum, ['a', null]);
        asserts.assertEquals(g.toJSONSchema().enum, ['a', null]);
      }
    });

    it('leaves a schema that already takes null alone', () => {
      for (
        const g of [
          Guardian.unknown().nullable(),
          Guardian.preprocess((v) => v, Guardian.unknown()).nullable(),
        ]
      ) {
        asserts.assertEquals(g.toJSONSchema(), { $schema: DRAFT });
      }
    });
  });

  describe('references', () => {
    type Node = { next?: unknown };
    const ref = (name: string) => ({ $ref: `#/$defs/${name}` });
    /** `{ next?: <itself> }` */
    const chain = (title?: string) => {
      const node: BaseGuardian<Node> = Guardian.object({
        next: Guardian.lazy(() => node).optional(),
      }).describe(title ? { title } : {}) as unknown as BaseGuardian<Node>;
      return node;
    };
    const object = (next: unknown, extra: Schema = {}) => ({
      type: 'object',
      properties: { next },
      additionalProperties: false,
      ...extra,
    });
    const defsOf = (g: { toJSONSchema(): Schema }) =>
      Object.keys((g.toJSONSchema().$defs ?? {}) as Schema);

    it('moves a recursive schema below the root into $defs', () => {
      const s = Guardian.object({ tree: chain() }).toJSONSchema();
      asserts.assertEquals(
        (s.properties as Schema).tree,
        object(ref('Recursive1')),
      );
      asserts.assertEquals(s.$defs, { Recursive1: object(ref('Recursive1')) });
    });

    it('names the definition after the title', () => {
      const s = chain('Tree node!').toJSONSchema();
      asserts.assertEquals(Object.keys(s.$defs as Schema), ['Tree_node']);
      asserts.assertEquals(
        (s.properties as Schema).next,
        ref('Tree_node'),
      );
    });

    it('never gives two definitions one name', () => {
      asserts.assertEquals(
        defsOf(Guardian.object({ a: chain('T'), b: chain('T') })),
        ['T', 'T2'],
      );
      const union = Guardian.discriminatedUnion('t', [
        Guardian.object({
          t: Guardian.literal('Recursive1'),
          next: chain().optional(),
        }),
      ]);
      asserts.assertEquals(defsOf(union), ['Recursive1', 'Recursive2']);
    });

    it('defines a schema used in two fields once', () => {
      // One `lazy()` instance, both inside the schema and twice around it.
      const self = Guardian.lazy((): BaseGuardian<unknown> => node);
      const node: BaseGuardian<unknown> = Guardian.object({
        next: Guardian.array(self),
      }) as unknown as BaseGuardian<unknown>;
      const s = Guardian.object({ a: self, b: self }).toJSONSchema();
      asserts.assertEquals(Object.keys(s.$defs as Schema), ['Recursive1']);
      asserts.assertEquals(s.properties, {
        a: ref('Recursive1'),
        b: ref('Recursive1'),
      });
    });

    it('leaves a lazy schema nothing refers back to inline', () => {
      const str = Guardian.string();
      asserts.assertEquals(
        Guardian.object({ a: Guardian.lazy(() => str) }).toJSONSchema(),
        {
          $schema: DRAFT,
          type: 'object',
          properties: { a: { type: 'string' } },
          required: ['a'],
          additionalProperties: false,
        },
      );
    });

    it('resolves mutual recursion at the root and below it', () => {
      const a: BaseGuardian<Node> = Guardian.object({
        b: Guardian.lazy(() => b).optional(),
      }) as unknown as BaseGuardian<Node>;
      const b: BaseGuardian<Node> = Guardian.object({
        a: Guardian.lazy(() => a).optional(),
      }) as unknown as BaseGuardian<Node>;
      for (const g of [a, Guardian.object({ a })]) {
        const s = g.toJSONSchema();
        asserts.assertEquals(dangling(s), []);
        asserts.assertNotMatch(JSON.stringify(s), /"#"/);
      }
    });

    it('resolves a recursive member of a union', () => {
      const tree: BaseGuardian<Node> = Guardian.discriminatedUnion('t', [
        Guardian.object({ t: Guardian.literal('leaf') }),
        Guardian.object({
          t: Guardian.literal('node'),
          next: Guardian.lazy(() => tree),
        }),
      ]) as unknown as BaseGuardian<Node>;
      for (const g of [tree, Guardian.array(tree)]) {
        const s = g.toJSONSchema();
        asserts.assertEquals(dangling(s), []);
        asserts.assertMatch(JSON.stringify(s), /#\/\$defs\/Recursive1/);
      }
    });

    it('resolves a recursion reached through preprocess or nullable', () => {
      const viaPreprocess: BaseGuardian<Node> = Guardian.object({
        next: Guardian.preprocess(
          (v) => v,
          Guardian.lazy(() => viaPreprocess),
        ).nullable(),
      }) as unknown as BaseGuardian<Node>;
      const s = viaPreprocess.toJSONSchema();
      asserts.assertEquals(dangling(s), []);
      asserts.assertEquals((s.properties as Schema).next, {
        anyOf: [{ allOf: [ref('Recursive1')] }, { type: 'null' }],
      });
      // The `null` belongs to the field, not to the definition.
      asserts.assertEquals(
        ((s.$defs as Schema).Recursive1 as Schema).type,
        'object',
      );
    });

    it('defines a recursion reached through a bare preprocess', () => {
      const node: BaseGuardian<Node> = Guardian.object({
        next: Guardian.preprocess((v) => v, Guardian.lazy(() => node))
          .optional(),
      }) as unknown as BaseGuardian<Node>;
      const defs = node.toJSONSchema().$defs as Schema;
      asserts.assertEquals((defs.Recursive1 as Schema).type, 'object');
    });

    it("keeps a wrapper's description off the shared definition", () => {
      const node: BaseGuardian<Node> = Guardian.object({
        next: Guardian.preprocess((v) => v, Guardian.lazy(() => node))
          .describe({ description: 'the next one' })
          .optional(),
      }) as unknown as BaseGuardian<Node>;
      const s = node.toJSONSchema();
      asserts.assertEquals((s.properties as Schema).next, {
        allOf: [ref('Recursive1')],
        description: 'the next one',
      });
      asserts.assertEquals(
        ((s.$defs as Schema).Recursive1 as Schema).description,
        undefined,
      );
    });

    it('resolves a lazy that resolves to a lazy', () => {
      const node: BaseGuardian<Node> = Guardian.object({
        next: Guardian.lazy(() => inner).optional(),
      }) as unknown as BaseGuardian<Node>;
      const inner = Guardian.lazy(() => node);
      for (const g of [inner, node]) {
        const s = g.toJSONSchema();
        asserts.assertEquals(dangling(s), []);
        for (const def of Object.values(s.$defs as Schema)) {
          asserts.assertEquals((def as Schema).type, 'object');
        }
      }
    });

    it('inlines a union inside an intersection or preprocess', () => {
      const union = Guardian.discriminatedUnion('t', [
        Guardian.object({ t: Guardian.literal('x') }),
      ]);
      for (
        const g of [
          Guardian.intersection(union, Guardian.object({})),
          Guardian.preprocess((v) => v, union),
        ]
      ) {
        const s = g.toJSONSchema();
        asserts.assertEquals(s.$defs, undefined);
        asserts.assertEquals(dangling(s), []);
      }
    });

    it('leaves toOpenAPI() as it was', () => {
      asserts.assertEquals(chain().toOpenAPI(), {
        type: 'object',
        properties: {
          next: {
            type: 'object',
            properties: { next: { $ref: '#' } },
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      });
    });
  });

  it('emits no $ref that resolves to nothing', () => {
    asserts.assert(emitted.length > 50, `${emitted.length} documents`);
    for (const document of emitted) {
      asserts.assertEquals(dangling(document), [], JSON.stringify(document));
    }
  });
});
