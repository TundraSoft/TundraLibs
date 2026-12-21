/**
 * @fileoverview The column catalogue: data describing every `Column`
 * factory (its parameters, and the flags norm refuses on it) and every
 * chain flag, for the design file, its checks and a designer page. The
 * catalogue tests hold it to what the builders and `Entity()` really do.
 * @module
 */
import type {
  CatalogueFactory,
  CatalogueFlag,
  CatalogueFlagName,
  CatalogueParam,
} from './types/mod.ts';

/** The chain flags, in the order a generated chain calls them. */
export const CATALOGUE_FLAGS: readonly CatalogueFlag[] = [
  { name: 'guard', kind: 'code' },
  { name: 'encrypt', kind: 'boolean' },
  { name: 'hash', kind: 'boolean', requires: 'encrypt' },
  { name: 'nullable', kind: 'boolean' },
  { name: 'default', kind: 'default', tableOnly: true },
  { name: 'defaultOnUpdate', kind: 'default', tableOnly: true },
  { name: 'insertOnly', kind: 'boolean' },
  { name: 'hidden', kind: 'boolean' },
  { name: 'unfilterable', kind: 'boolean' },
  { name: 'beforeWrite', kind: 'code', tableOnly: true },
  { name: 'afterRead', kind: 'code' },
  { name: 'renamedFrom', kind: 'string' },
  { name: 'comment', kind: 'string' },
];

const DIGEST_ALGORITHMS: readonly string[] = [
  'SHA-256',
  'SHA-384',
  'SHA-512',
  'PBKDF2',
];

const BINARY_REFUSES: Partial<Record<CatalogueFlagName, string>> = {
  encrypt: 'binary columns cannot encrypt(): the crypto codec is text',
  hash: 'hash() needs encrypt(), which binary columns refuse',
};

const DIGEST_REFUSES: Partial<Record<CatalogueFlagName, string>> = {
  encrypt: 'digest columns are one-way already',
  hash: 'hash() needs encrypt(), which digest columns refuse',
};

const length = (example: number): CatalogueParam => ({
  name: 'length',
  kind: 'integer',
  required: true,
  example,
  position: 0,
});

const algorithm: CatalogueParam = {
  name: 'algorithm',
  kind: 'choice',
  required: false,
  default: 'SHA-256',
  choices: DIGEST_ALGORITHMS,
  example: 'SHA-256',
  position: 0,
};

/** A factory with no parameters and no refusals. */
const plain = (
  name: string,
  valueKind: CatalogueFactory['valueKind'],
): CatalogueFactory => ({ name, valueKind, params: [], refuses: {} });

/** An ID factory: a VARCHAR or BIGINT with a generated insert default. */
const generated = (
  name: string,
  valueKind: CatalogueFactory['valueKind'],
  params: readonly CatalogueParam[] = [],
): CatalogueFactory => ({
  name,
  valueKind,
  params,
  refuses: {},
  presetDefault: true,
});

/** Every `Column` factory, in `Column`'s own key order. */
export const COLUMN_CATALOGUE: readonly CatalogueFactory[] = [
  { name: 'varchar', valueKind: 'string', params: [length(255)], refuses: {} },
  { name: 'char', valueKind: 'string', params: [length(2)], refuses: {} },
  plain('text', 'string'),
  plain('uuid', 'string'),
  generated('ulid', 'string'),
  generated('cuid', 'string'),
  generated('cuid2', 'string', [
    { ...length(24), required: false, default: 24 },
  ]),
  generated('nanoId', 'string', [
    {
      name: 'size',
      kind: 'integer',
      required: false,
      default: 21,
      example: 21,
      position: 0,
      specField: 'length',
    },
  ]),
  generated('objectId', 'string'),
  generated('simpleId', 'bigint'),
  plain('clob', 'string'),
  plain('xml', 'string'),
  plain('integer', 'number'),
  plain('int', 'number'),
  plain('tinyint', 'number'),
  plain('smallint', 'number'),
  plain('bigint', 'bigint'),
  ...(['decimal', 'numeric'] as const).map((name): CatalogueFactory => ({
    name,
    valueKind: 'number',
    params: [
      {
        name: 'precision',
        kind: 'integer',
        required: true,
        example: 10,
        position: 0,
      },
      {
        name: 'scale',
        kind: 'integer',
        required: true,
        example: 2,
        position: 1,
      },
    ],
    refuses: {},
  })),
  plain('float', 'number'),
  plain('double', 'number'),
  plain('real', 'number'),
  plain('bit', 'number'),
  plain('boolean', 'boolean'),
  plain('date', 'date'),
  plain('time', 'time'),
  plain('datetime', 'date'),
  plain('timestamp', 'date'),
  plain('timestamptz', 'date'),
  {
    name: 'json',
    valueKind: 'json',
    params: [
      {
        name: 'schema',
        kind: 'code',
        required: false,
        example: 'Guardian.object({})',
        position: 0,
      },
      {
        name: 'shape',
        kind: 'type',
        required: false,
        example: '{ tags: string[] }',
        position: null,
      },
    ],
    refuses: {},
    forms: [{
      param: 'schema',
      refuses: {
        guard:
          'configure the schema itself; Column.json(schema) refuses guard()',
      },
    }],
  },
  {
    name: 'enum',
    valueKind: 'enum',
    params: [{
      name: 'values',
      kind: 'values',
      required: true,
      example: ['active', 'banned'],
      position: 0,
    }],
    refuses: {
      guard:
        'the guard is generated from the values; Column.enum() refuses guard()',
    },
  },
  { name: 'blob', valueKind: 'binary', params: [], refuses: BINARY_REFUSES },
  {
    name: 'binary',
    valueKind: 'binary',
    params: [length(16)],
    refuses: BINARY_REFUSES,
  },
  {
    name: 'varbinary',
    valueKind: 'binary',
    params: [length(16)],
    refuses: BINARY_REFUSES,
  },
  {
    name: 'mask',
    valueKind: 'string',
    params: [
      {
        name: 'source',
        kind: 'column',
        required: true,
        example: 'name',
        position: 0,
      },
      {
        name: 'fn',
        kind: 'code',
        required: true,
        example: '(v: string) => v.slice(-4)',
        position: 1,
      },
    ],
    refuses: {
      encrypt: 'a mask is computed and never stored',
      hash: 'hash() needs encrypt(), which a mask refuses',
      default: 'a mask is computed; it takes no default',
      defaultOnUpdate: 'a mask is computed; it takes no default',
      beforeWrite: 'a mask is never written',
      afterRead: 'the mask fn is the read transform',
    },
  },
  {
    name: 'hash',
    valueKind: 'string',
    params: [algorithm, {
      name: 'keyed',
      kind: 'boolean',
      required: false,
      default: false,
      example: true,
      position: 1,
      inOptions: true,
    }],
    refuses: DIGEST_REFUSES,
  },
  {
    name: 'password',
    valueKind: 'string',
    params: [algorithm],
    refuses: DIGEST_REFUSES,
  },
];

/** The catalogue entry named `name`, or `undefined`. */
export function catalogueFactory(name: string): CatalogueFactory | undefined {
  return COLUMN_CATALOGUE.find((f) => f.name === name);
}
