/**
 * Shared DML validators: pre-declared expressions, per-row data entries,
 * the UPDATE and DELETE relation-filter refusal, joined-column spelling.
 *
 * @module asserts/Query/DML/Common
 */

import { OqlError } from '../../../errors/mod.ts';
import { assertExpression } from '../../expressions/mod.ts';

/**
 * Validates an optional `expressions` map on a DML query: each key is a
 * plain (non-`@`-prefixed) name and each value is a valid `Expression`.
 * Returns the list of expression keys.
 *
 * @param query - The query object that may contain an `expressions` property
 * @param columnList - Valid column names for nested expression validation
 * @param context - Context label included in error messages
 * @returns The expression key list, or `[]` if `expressions` was absent
 */
export const validateExpressions = (
  query: Record<string, unknown>,
  columnList: string[],
  context: string,
): string[] => {
  if (query.expressions === undefined) return [];

  if (
    typeof query.expressions !== 'object' || query.expressions === null ||
    Array.isArray(query.expressions)
  ) {
    throw new TypeError(
      `Invalid ${context} query: 'expressions' must be a non-null object`,
    );
  }

  const expressions = query.expressions as Record<string, unknown>;
  const expressionKeys = Object.keys(expressions);

  if (expressionKeys.length === 0) {
    throw new TypeError(
      `Invalid ${context} query: 'expressions' cannot be empty if provided`,
    );
  }

  for (const [key, expr] of Object.entries(expressions)) {
    if (key.startsWith('@')) {
      throw new TypeError(
        `Invalid ${context} query: expression key '${key}' must not start with '@'`,
      );
    }

    try {
      assertExpression(expr, columnList);
    } catch (error) {
      if (error instanceof OqlError) throw error;
      throw new TypeError(
        `Invalid ${context} query: expression '${key}' is invalid: ${
          (error as Error).message
        }`,
      );
    }
  }

  return expressionKeys;
};

/**
 * Validates a single `key`/`value` pair of a DML data object. The key must be
 * one of the listed columns; the value must be:
 *
 * - `null` / `undefined`
 * - a `Date`
 * - a primitive (`string` / `number` / `boolean` / `bigint`)
 * - a valid `Expression` (a non-null object with a `$$_expression` discriminator)
 * - a literal object (treated as an opaque payload, e.g. for JSON/JSONB
 *   columns) — anything *without* a `$$_expression` field at the top level
 *
 * **Expression vs literal disambiguation.** Mirrors the translator's
 * behaviour at `_translateValue` / `_renderInsertValue`: a non-Date
 * object with a top-level `$$_expression` field is treated as an
 * Expression and validated as one; without it, the value is passed
 * through as a literal payload (JSON / JSONB column data). The
 * `$$_expression` key is deliberately distinctive so that no
 * real-world JSON payload accidentally collides with it.
 *
 * `allowColumnReferences` defaults to `true`. INSERT passes `false`
 * because an INSERT row doesn't have other rows' columns to reference;
 * UPDATE and UPSERT keep the default so expressions can reference the
 * row being updated (e.g. `{ count: { $$_expression: 'ADD', args: ['@count', 1] } }`).
 *
 * @param key - The data key
 * @param value - The data value
 * @param columnList - Valid column names
 * @param context - Context label included in error messages
 * @param options.allowColumnReferences - When false, reject `@col` references
 *   anywhere inside the value's expression tree
 */
export const validateDataEntry = (
  key: string,
  value: unknown,
  columnList: string[],
  context: string,
  options?: { allowColumnReferences?: boolean },
): void => {
  if (!columnList.includes(key)) {
    throw new TypeError(
      `Invalid ${context}: key '${key}' is not in columns list`,
    );
  }

  if (value === null || value === undefined) return;
  if (value instanceof Date) return;

  if (typeof value === 'object') {
    validateObjectDataValue(key, value, columnList, context, options);
    return;
  }

  if (
    typeof value !== 'string' && typeof value !== 'number' &&
    typeof value !== 'boolean' && typeof value !== 'bigint'
  ) {
    throw new TypeError(
      `Invalid ${context}: ${key} must be a primitive value, Date, Expression, or literal object`,
    );
  }
};

/**
 * Object-branch of {@link validateDataEntry}. Splits Expression
 * validation from literal-payload acceptance. Pulled out to keep the
 * outer function's branching simple.
 *
 * @internal
 */
const validateObjectDataValue = (
  key: string,
  value: object,
  columnList: string[],
  context: string,
  options?: { allowColumnReferences?: boolean },
): void => {
  if (Array.isArray(value)) {
    throw new TypeError(
      `Invalid ${context}: ${key} cannot be an array; expected a primitive, Date, Expression, or literal object payload`,
    );
  }

  // Expression vs literal: only validate as Expression when the value
  // carries a `$$_expression` discriminator (mirrors the translator's check).
  // Objects without `$$_expression` are passed through as literal payloads
  // (typical case: JSON / JSONB column values).
  if (!('$$_expression' in value)) return;

  const allowColumnReferences = options?.allowColumnReferences ?? true;

  try {
    assertExpression(value, allowColumnReferences ? columnList : undefined);

    if (!allowColumnReferences && hasColumnReference(value)) {
      throw new TypeError(
        'Column references (e.g., @columnName) are not allowed in INSERT expressions',
      );
    }
  } catch (error) {
    if (error instanceof OqlError) throw error;
    throw new TypeError(
      `Invalid ${context}: ${key} has invalid expression: ${
        (error as Error).message
      }`,
    );
  }
};

/**
 * Recursively checks whether `expr` contains any column reference (string
 * starting with `@`). Used to enforce the no-column-references rule on
 * INSERT data values.
 *
 * @internal
 */
const hasColumnReference = (expr: unknown): boolean => {
  if (typeof expr === 'string') return expr.startsWith('@');
  if (Array.isArray(expr)) return expr.some(hasColumnReference);
  if (typeof expr === 'object' && expr !== null) {
    if ('$$_expression' in expr && expr.$$_expression === 'LITERAL') {
      return false;
    }
    return Object.values(expr).some(hasColumnReference);
  }
  return false;
};

/**
 * Refuses a filter key that reaches through a join, `'@Items.@sku'` where
 * `Items` is not a column of the table. UPDATE and DELETE take no joins,
 * so such a key cannot resolve on any engine. A declared column as the
 * root is a JSON path, and the table name or `__base__` a qualified
 * column; those and an expression key are left to the filter validator. `$exists` subqueries
 * keep their own scope and are not walked.
 *
 * @throws {OqlError} `RELATION_FILTER_UNSUPPORTED` for the first such key.
 */
export const assertNoRelationFilter = (
  where: unknown,
  query: Record<string, unknown>,
  columnList: string[],
  context: 'UPDATE' | 'DELETE',
): void => {
  if (typeof where !== 'object' || where === null) return;
  for (const [key, value] of Object.entries(where)) {
    if (key === '$and' || key === '$or') {
      if (Array.isArray(value)) {
        for (const sub of value) {
          assertNoRelationFilter(sub, query, columnList, context);
        }
      }
      continue;
    }
    if (!key.startsWith('@') || !key.includes('.@')) continue;
    const root = key.slice(1).split('.@')[0]!;
    if (
      columnList.includes(root) || root === query.table ||
      root === '__base__' || Object.hasOwn(Object(query.expressions), root)
    ) continue;
    throw new OqlError(
      `Invalid ${context} query: filter key '${key}' reads '${root}', which is not a column of '${
        String(query.table)
      }'. A filter through a relation or join is not supported in UPDATE or DELETE`,
      { code: 'RELATION_FILTER_UNSUPPORTED', key },
    );
  }
};

/**
 * Refuses a reference `'@Alias.x'` whose `Alias` is a join of the query and
 * whose column lacks its `@`, in any key or value of the query. SQL read it
 * as a base column literally named `Alias.x` and MongoDB as the joined
 * field, so one query gave an engine error on one and rows on the other. A
 * root that is not a join alias, such as `'@meta.a'`, is left alone.
 *
 * @throws {OqlError} `INVALID_COLUMN_REF` for the first such reference.
 */
export const assertJoinedColumnRefs = (
  query: Record<string, unknown>,
  context: 'SELECT' | 'COUNT',
): void => {
  const joins = query.joins;
  if (typeof joins !== 'object' || joins === null) return;
  const aliases = Object.keys(joins);
  if (aliases.length === 0) return;
  const check = (ref: string): void => {
    if (!ref.startsWith('@')) return;
    const dot = ref.indexOf('.');
    if (dot < 0) return;
    const alias = ref.slice(1, dot);
    const column = ref.slice(dot + 1);
    if (!aliases.includes(alias) || column.startsWith('@')) return;
    throw new OqlError(
      `Invalid ${context} query: '${ref}' names the join '${alias}' without an '@' before the column. A joined column is written '@${alias}.@${column}'`,
      { code: 'INVALID_COLUMN_REF', ref },
    );
  };
  const visit = (value: unknown): void => {
    if (typeof value === 'string') return check(value);
    if (typeof value !== 'object' || value === null) return;
    if (value instanceof Date) return;
    for (const [key, inner] of Object.entries(value)) {
      if (!Array.isArray(value)) check(key);
      visit(inner);
    }
  };
  visit(query);
};
