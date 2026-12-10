import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { Guardian } from '../../Guardian.ts';
import { GuardianError } from '../../errors/Base.ts';
import type { GuardianMetaData } from '../../types/mod.ts';

const MESSAGES = { requiredMessage: 'R', typeMessage: 'T' };

type Parser = {
  safeParse(input: unknown): readonly [GuardianError | null, unknown];
};

/** Every guardian with a type check, and an input of the wrong type. */
const GATES: ReadonlyArray<{
  name: string;
  make: (metaData?: GuardianMetaData) => Parser;
  wrong: unknown;
}> = [
  { name: 'string', make: (md) => Guardian.string(md), wrong: {} },
  { name: 'number', make: (md) => Guardian.number(md), wrong: 'abc' },
  { name: 'number NaN', make: (md) => Guardian.number(md), wrong: NaN },
  { name: 'boolean', make: (md) => Guardian.boolean(md), wrong: 'maybe' },
  { name: 'date', make: (md) => Guardian.date(md), wrong: 'not a date' },
  { name: 'bigint', make: (md) => Guardian.bigint(md), wrong: 1.5 },
  {
    name: 'array',
    make: (md) => Guardian.array(Guardian.string(), md),
    wrong: 'a',
  },
  {
    name: 'tuple',
    make: (md) => Guardian.tuple([Guardian.string()], md),
    wrong: 'a',
  },
  {
    name: 'object',
    make: (md) => Guardian.object({ a: Guardian.string() }, md),
    wrong: [],
  },
  {
    name: 'record',
    make: (md) => Guardian.record(Guardian.string(), md),
    wrong: 1,
  },
  { name: 'set', make: (md) => Guardian.set(Guardian.string(), md), wrong: 1 },
  {
    name: 'map',
    make: (md) => Guardian.map(Guardian.string(), Guardian.string(), md),
    wrong: 1,
  },
  { name: 'enum', make: (md) => Guardian.enum(['a', 'b'], md), wrong: 'c' },
  {
    name: 'enum caseInsensitive',
    make: (md) => Guardian.enum(['a', 'b'], md).caseInsensitive(),
    wrong: 'c',
  },
  { name: 'literal', make: (md) => Guardian.literal('v1', md), wrong: 'v2' },
  {
    name: 'discriminatedUnion',
    make: (md) =>
      Guardian.discriminatedUnion(
        'kind',
        [Guardian.object({ kind: Guardian.literal('a') })],
        undefined,
        md,
      ),
    wrong: 'a',
  },
  { name: 'unknown', make: (md) => Guardian.unknown(md), wrong: null },
  {
    name: 'instanceof',
    make: (md) => Guardian.instanceof(URL, md),
    wrong: 'https://example.com',
  },
  { name: 'never', make: (md) => Guardian.never(md), wrong: 1 },
];

const fail = (guard: Parser, input: unknown): GuardianError => {
  const [err] = guard.safeParse(input);
  asserts.assertInstanceOf(err, GuardianError);
  return err;
};

const leaves = (err: GuardianError): Array<[string, string]> =>
  [...err.leafErrors()].map(({ path, error }) => [
    path.join('.'),
    error.message,
  ]);

describe('guardian.helpers.typeMessage', () => {
  describe('every type check', () => {
    for (const { name, make, wrong } of GATES) {
      it(`${name}: requiredMessage for undefined, typeMessage for a wrong type, context as the default`, () => {
        for (const [input, message] of [[undefined, 'R'], [wrong, 'T']]) {
          const custom = fail(make(MESSAGES), input);
          asserts.assertEquals(custom.message, message);
          asserts.assertEquals(custom.context, fail(make(), input).context);
        }
      });
    }
  });

  describe('which message applies', () => {
    it('typeMessage alone also covers a missing value', () => {
      asserts.assertEquals(
        fail(Guardian.string({ typeMessage: 'T' }), undefined).message,
        'T',
      );
    });

    it('requiredMessage alone leaves a wrong type, null included, on the default', () => {
      for (const input of [null, {}]) {
        asserts.assertEquals(
          fail(Guardian.string({ requiredMessage: 'R' }), input).message,
          fail(Guardian.string(), input).message,
        );
      }
    });

    it('strict(): its own message beats typeMessage, requiredMessage beats both', () => {
      for (
        const guard of [Guardian.number(MESSAGES), Guardian.boolean(MESSAGES)]
      ) {
        asserts.assertEquals(fail(guard.strict(), '1').message, 'T');
        asserts.assertEquals(fail(guard.strict('S'), '1').message, 'S');
        asserts.assertEquals(fail(guard.strict('S'), undefined).message, 'R');
      }
    });

    it('discriminatedUnion(): its errorMessage beats typeMessage', () => {
      const Shape = Guardian.discriminatedUnion(
        'kind',
        [Guardian.object({ kind: Guardian.literal('a') })],
        'E',
        MESSAGES,
      );
      asserts.assertEquals(fail(Shape, 'a').message, 'E');
      asserts.assertEquals(fail(Shape, undefined).message, 'R');
    });

    it('a constraint failure keeps its own message', () => {
      asserts.assertEquals(
        fail(Guardian.string(MESSAGES).minLength(3), 'ab').message,
        'String must be at least 3 characters long',
      );
      asserts.assertEquals(
        fail(Guardian.array(Guardian.string().minLength(2), MESSAGES), ['a'])
          .message,
        'Array element at index 0: String must be at least 2 characters long',
      );
      asserts.assertEquals(
        fail(Guardian.object({ a: Guardian.string() }, MESSAGES), {}).message,
        'Object validation failed with 1 error(s)',
      );
    });
  });

  describe('inside an object', () => {
    const Signup = Guardian.object({
      name: Guardian.string({
        requiredMessage: 'A name is needed.',
        typeMessage: 'A name is text.',
      }).minLength(2),
      address: Guardian.object({
        zip: Guardian.string({ requiredMessage: 'A zip code is needed.' }),
      }),
    });

    it('a missing key reaches leafErrors() with its requiredMessage', () => {
      asserts.assertEquals(leaves(fail(Signup, { address: {} })), [
        ['name', 'A name is needed.'],
        ['address.zip', 'A zip code is needed.'],
      ]);
    });

    it('a wrong type reaches leafErrors() with its typeMessage', () => {
      asserts.assertEquals(
        leaves(fail(Signup, { name: {}, address: { zip: '1' } })),
        [['name', 'A name is text.']],
      );
    });

    it('a field made required again by required() uses its requiredMessage', () => {
      const User = Guardian.object({
        name: Guardian.string({ requiredMessage: 'R' }).optional(),
      }).required();
      asserts.assertEquals(leaves(fail(User, {})), [['name', 'R']]);
    });
  });

  describe('carrying and emitting', () => {
    it('survives chained steps, describe() and object rebuilds', () => {
      const Name = Guardian.string(MESSAGES).trim().minLength(1).describe({
        ...MESSAGES,
        title: 'Name',
      });
      asserts.assertEquals(fail(Name, undefined).message, 'R');
      const Box = Guardian.object({ a: Guardian.string() }, MESSAGES)
        .partial()
        .strict();
      asserts.assertEquals(fail(Box, 'x').message, 'T');
    });

    it('is left out of toOpenAPI() and toJSONSchema()', () => {
      const custom = Guardian.string(MESSAGES);
      asserts.assertEquals(custom.toOpenAPI(), Guardian.string().toOpenAPI());
      asserts.assertEquals(
        custom.toJSONSchema(),
        Guardian.string().toJSONSchema(),
      );
    });
  });

  describe('refused where it would do nothing', () => {
    it('describe() refuses to add or change a message', () => {
      for (const guard of [Guardian.string(), Guardian.string(MESSAGES)]) {
        asserts.assertThrows(
          () => guard.describe({ typeMessage: 'other' }),
          GuardianError,
          'typeMessage cannot be changed by describe()',
        );
      }
    });

    it('factories without a type check of their own refuse both keys', () => {
      const s = Guardian.string();
      const makers: Array<[string, (md: GuardianMetaData) => unknown]> = [
        ['lazy', (md) => Guardian.lazy(() => s, md)],
        ['oneOf', (md) => Guardian.oneOf([s], 'E', md)],
        ['intersection', (md) => Guardian.intersection(s, s, md)],
        ['preprocess', (md) => Guardian.preprocess((v) => v, s, md)],
      ];
      for (const [name, make] of makers) {
        for (const key of ['requiredMessage', 'typeMessage']) {
          asserts.assertThrows(
            () => make({ [key]: 'x' }),
            GuardianError,
            `${key} has no effect on Guardian.${name}()`,
          );
        }
      }
    });
  });
});
