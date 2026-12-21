/**
 * @fileoverview The `/api/catalogue` payload: everything the designer
 * page builds its controls from, read from norm's design module so the
 * page holds no norm knowledge of its own.
 * @module
 */
import {
  CATALOGUE_FLAGS,
  COLUMN_CATALOGUE,
  type DesignDefault,
  type DesignEntity,
  type DesignForeignKey,
  KEY_PATTERN,
  RESERVED_KEYS,
} from '../../design/mod.ts';

type DefaultForm = Exclude<
  DesignDefault extends infer D ? D extends unknown ? keyof D : never : never,
  'args'
>;

// Each record lists every member of its union: a member added to the
// design types fails to compile here until it is listed.
const ENTITY_TYPES: Record<NonNullable<DesignEntity['type']>, true> = {
  TABLE: true,
  VIEW: true,
  QUERY: true,
};
const FK_ACTIONS: Record<NonNullable<DesignForeignKey['onDelete']>, true> = {
  CASCADE: true,
  RESTRICT: true,
  NO_ACTION: true,
  SET_NULL: true,
};
const CARDINALITIES: Record<
  NonNullable<DesignForeignKey['reverseCardinality']>,
  true
> = { hasOne: true, hasMany: true };
const DEFAULT_FORMS: Record<DefaultForm, true> = {
  value: true,
  bigint: true,
  date: true,
  expression: true,
  code: true,
};

/** The catalogue as the page receives it. */
export function designerCatalogue(): Record<string, unknown> {
  return {
    factories: COLUMN_CATALOGUE,
    flags: CATALOGUE_FLAGS,
    entityTypes: Object.keys(ENTITY_TYPES),
    fkActions: Object.keys(FK_ACTIONS),
    reverseCardinalities: Object.keys(CARDINALITIES),
    defaultForms: Object.keys(DEFAULT_FORMS),
    digestAlgorithms: COLUMN_CATALOGUE.find((f) => f.name === 'hash')!
      .params.find((p) => p.name === 'algorithm')!.choices,
    keyPattern: KEY_PATTERN.source,
    reservedKeys: RESERVED_KEYS,
  };
}
