/**
 * @module
 *
 * `FilterOf` — the COMPILE-TIME filter surface. Builds the OQL
 * `TableType` shape straight off the entity's specs and rides OQL's
 * own `QueryFilter` typing:
 *
 * - local columns at their value types (phantom-derived, so lov
 *   unions, Date, bigint all check) — typos are compile errors;
 * - `.encrypt().hash()` columns typed by PLAINTEXT (the runtime
 *   rewrite hashes them);
 * - FK aliases and reverse relations as nested shapes —
 *   `FlattenEntity` renders them as `@Alias.@col`, exactly OQL's
 *   joined syntax. A hasMany ref filters the parent rows: one that is
 *   not projected is lifted into an `$exists` subquery.
 *
 * Policy rules without type-level brands (explicit `unfilterable()`,
 * encrypt-without-hash) remain RUNTIME-guarded — `NormQueryError`
 * before any engine call.
 *
 * @since 1.0.0
 */

import type { QueryFilter, TableType } from '@tundralibs/oql/types';
import type { FlattenEntity } from '@tundralibs/utils';
import type { ColumnSpec } from './Column.ts';
import type {
  _FksOf,
  _MaskedKeysOf,
  _RevCard,
  _RevHit,
  _RevNameOf,
} from './projected.ts';

type _WithColumns = { readonly columns: Record<string, ColumnSpec> };
type _TypeOf<S> = S extends ColumnSpec<infer T, boolean> ? T : never;

/** Filterable local columns → non-null value types (null is filtered
 * via the `$null` operator, not value position). */
type _LocalShape<D> = D extends _WithColumns ? {
    [
      K in Exclude<keyof D['columns'], _MaskedKeysOf<D>>
    ]: NonNullable<_TypeOf<D['columns'][K]>>;
  }
  : Record<never, never>;

/** FK aliases as nested shapes → flatten to `@Alias.@col`. */
type _FkNest<R, D> = {
  [A in keyof _FksOf<D>]: _FksOf<D>[A] extends
    { readonly model: infer M extends string }
    ? M extends keyof R ? _LocalShape<R[M]> : Record<never, never>
    : never;
};

/** Every reverse-relation NAME derived on `Self` across the registry. */
type _RevNames<R, Self> = {
  [SrcK in keyof R & string]: {
    [A in keyof _FksOf<R[SrcK]>]: _FksOf<R[SrcK]>[A] extends
      { readonly model: Self } ? _RevNameOf<_FksOf<R[SrcK]>, A, SrcK, Self>
      : never;
  }[keyof _FksOf<R[SrcK]>];
}[keyof R & string];

/** Reverse relations as nested shapes, hasMany included. */
type _RevNest<R, Self> = {
  [N in _RevNames<R, Self> & string]: _RevHit<R, Self, N> extends
    { readonly src: infer S extends keyof R } ? _LocalShape<R[S]>
    : never;
};

/** The OQL TableType shape of one entity within registry `R`. */
export type FilterShapeOf<R, Self extends keyof R> =
  & _LocalShape<R[Self]>
  & _FkNest<R, R[Self]>
  & _RevNest<R, Self>;

/** `[key, value type]` for each column of `S` declared with a JSON
 * shape or as a list, the key prefixed with `P`. Flattening splits a
 * shape, and a list of shapes, into its `@col.@key` paths and leaves no
 * key for the column itself. */
type _ShapedPairs<S, P extends string> = {
  [K in keyof S & string]: S[K] extends Record<string, unknown>
    ? string extends keyof S[K] ? never : [`${P}${K}`, S[K]]
    : S[K] extends readonly unknown[] ? [`${P}${K}`, S[K]]
    : never;
}[keyof S & string];

/** Every relation a filter can reach, as nested shapes by alias. */
type _Nests<R, Self extends keyof R> =
  & _FkNest<R, R[Self]>
  & _RevNest<R, Self>;

/** The whole-value key of every shaped JSON column a filter can reach:
 * `@col` on the entity, `@Alias.@col` through a relation. */
type _ShapedJson<R, Self extends keyof R> = (
  | _ShapedPairs<_LocalShape<R[Self]>, '@'>
  | {
    [A in keyof _Nests<R, Self> & string]: _ShapedPairs<
      _Nests<R, Self>[A],
      `@${A}.@`
    >;
  }[keyof _Nests<R, Self> & string]
) extends infer P extends [string, unknown] ? { [E in P as E[0]]: E[1] }
  : never;

/**
 * Typed filter for one entity: OQL's `QueryFilter` over the derived
 * shape — `$and`/`$or` composition, per-column operators typed by
 * value, joined refs as `@Alias.@col` (via FlattenEntity). A JSON
 * column declared with a shape also takes a whole value of that shape:
 * directly, under `$eq` / `$ne`, in an `$in` / `$nin` list, and
 * `$null`. A list column takes the same, except directly: a bare array
 * is always "any of these values". Falls back to the untyped `QueryFilter` only if the derived
 * shape cannot satisfy OQL's `TableType` constraint (erased/generic
 * registries).
 */
export type FilterOf<R, Self extends keyof R> = FilterShapeOf<R, Self> extends
  TableType ? QueryFilter<
    FilterShapeOf<R, Self>,
    FlattenEntity<FilterShapeOf<R, Self>, '', '@'> & _ShapedJson<R, Self>
  >
  : QueryFilter;

/** Whole-value keys of shaped JSON columns directly on entity `D` (`@col`). */
type _OwnShapedJson<D> = _ShapedPairs<_LocalShape<D>, '@'> extends
  infer P extends [string, unknown] ? { [E in P as E[0]]: E[1] }
  : never;

/**
 * Typed filter restricted to one entity's own columns (no FK or
 * reverse-relation keys): OQL's `QueryFilter` over the local shape plus
 * whole-value keys for shaped JSON columns. Used by methods that operate
 * on a single table without joins, such as `findAndLock()`.
 */
export type OwnFilterOf<D> = _LocalShape<D> extends TableType ? QueryFilter<
    _LocalShape<D>,
    FlattenEntity<_LocalShape<D>, '', '@'> & _OwnShapedJson<D>
  >
  : QueryFilter;
