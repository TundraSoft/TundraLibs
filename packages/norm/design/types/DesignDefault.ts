/**
 * @fileoverview The column-default type of the norm design file.
 * @module
 */
import type { DesignCode } from './DesignCode.ts';

/**
 * A column default, in exactly one of five forms: a JSON literal, a
 * bigint written as decimal text (emits `123n`), an ISO-8601 date
 * (emits `new Date('…')`), a database expression (emits
 * `{ $$_expression, args }`), or a generator function as code.
 */
export type DesignDefault =
  | { readonly value: unknown }
  | { readonly bigint: string }
  | { readonly date: string }
  | { readonly expression: string; readonly args?: unknown }
  | DesignCode;
