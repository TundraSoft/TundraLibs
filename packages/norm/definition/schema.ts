/**
 * @module
 *
 * Named schemas + composition. In norm, a **schema** is a NAMED
 * collection of entities (`Schema('Blog', {...})`) — the database
 * namespace is the separate `dbSchema` option on `Entity()`.
 *
 * ```ts ignore
 * // models/blog/mod.ts — the folder IS the schema
 * export const Blog = Schema('Blog', { Users, Posts, Comments });
 *
 * // models/stats/mod.ts — standalone; knows nothing about the blog
 * export const Stats = Schema('Stats', { VisitorStats });
 *
 * // app — compose exactly the schemas each instance exposes
 * const registry = use(Blog, Stats);        // one import line per schema
 * const scoped   = use(Stats);              // stats-only instance
 * ```
 *
 * `Schema()` accepts a plain object OR a namespace import — non-entity
 * exports (helpers, constants) are filtered out, so barrels work
 * directly.
 *
 * FK targets are ENTITY KEYS — the registry names entities are
 * exposed under (unique by construction within a composition). Keys
 * may live in ANOTHER schema: `Schema()` validates what it can see
 * and defers unknown keys; `use()` — where the full merged registry
 * exists — resolves everything and fails with named errors for
 * missing keys or terminal-kind violations:
 *
 * - FK targets must resolve to a registered TABLE/VIEW — never QUERY.
 * - Stored SELECTs (of views AND queries) must not read from or join
 *   a registered QUERY's database name. Views remain freely
 *   composable.
 *
 * @since 1.0.0
 */

import type {
  AuditDefinition,
  QueryDefinition,
  TableDefinition,
  ViewDefinition,
} from './entity.ts';
import { assertRegistry } from '../asserts/registry.ts';
import { NormDefinitionError } from '../errors/mod.ts';
import { definitionError } from './Column.ts';

/** Any registrable definition. */
export type AnyDefinition =
  // deno-lint-ignore no-explicit-any
  | TableDefinition<any, any, any>
  // deno-lint-ignore no-explicit-any
  | ViewDefinition<any, any>
  // deno-lint-ignore no-explicit-any
  | QueryDefinition<any, any>
  // deno-lint-ignore no-explicit-any
  | AuditDefinition<any, any, any>;

/** Flatten intersections into one readable object type (hover-friendly). */
type _Prettify<T> = { [K in keyof T]: T[K] };

/** The registry shape, with non-entity values filtered out of the type. */
export type SchemaDefinition<M> = {
  [K in keyof M as M[K] extends AnyDefinition ? K : never]: M[K];
};

/**
 * A named, immutable collection of entities — what `use()` composes
 * into the registry a Norm instance is constructed over.
 *
 * `E` is intentionally unconstrained (defaulted): a key-filtered
 * mapped type can't be PROVEN to satisfy `Record<string,
 * AnyDefinition>` while its source is still generic, but every
 * concrete schema trivially does — and `use()` re-imposes the
 * constraint at its (always concrete) call sites.
 */
export type SchemaValue<
  N extends string = string,
  E = Record<string, AnyDefinition>,
> = {
  readonly name: N;
  readonly entities: E;
};

/** Entities exposed by a schema value. */
type _EntitiesOf<S> = S extends { readonly entities: infer E } ? E : never;

type _UnionToIntersection<U> =
  (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I
    : never;

/** The merged registry type of `use(...schemas)` — flat, hover-friendly. */
export type ComposedSchema<S extends readonly SchemaValue[]> = _Prettify<
  _UnionToIntersection<_EntitiesOf<S[number]>>
>;

function isDefinition(v: unknown): v is AnyDefinition {
  return typeof v === 'object' && v !== null &&
    'columns' in v && 'name' in v && 'type' in v &&
    ((v as { type: unknown }).type === 'TABLE' ||
      (v as { type: unknown }).type === 'VIEW' ||
      (v as { type: unknown }).type === 'QUERY' ||
      (v as { type: unknown }).type === 'AUDIT');
}

/**
 * The audit replicas `Schema()` generates from `M`'s entities, keyed by
 * each one's OWN registry name (`audit.name`) — the runtime counterpart
 * of {@link injectAuditReplicas}. Reuses {@link _UnionToIntersection}
 * (already used to merge multiple schemas) to merge the one-key object
 * each auditing entity contributes; entities with no `audit` contribute
 * nothing (`{}` has no keys, so it drops out silently).
 */
type _AuditEntitiesOf<M> = _Prettify<
  _UnionToIntersection<
    {
      [K in keyof M]: M[K] extends {
        readonly audit: {
          readonly name: infer AN extends string;
          readonly definition: infer D;
        };
      } ? { readonly [P in AN]: D }
        // deno-lint-ignore ban-types
        : {};
    }[keyof M]
  >
>;

/**
 * Relocate every TABLE's generated audit replica (`Entity()` already
 * built the full definition — see `buildAudit` in entity.ts) into the
 * registry under its own name, filling in `auditOf` (the source's
 * registry key — unknowable to `Entity()`, which is called before it is
 * ever placed in a `Schema()` object). Mutates `entities` in place.
 *
 * @throws {@link NormDefinitionError} `DUPLICATE_ENTITY` when an audit
 *   replica's name collides with an existing entity, or with another
 *   replica's name.
 */
function injectAuditReplicas(
  scope: string,
  entities: Record<string, AnyDefinition>,
): void {
  const pending: Array<
    { sourceKey: string; name: string; def: AnyDefinition }
  > = [];
  for (const [sourceKey, def] of Object.entries(entities)) {
    const audit = (def as {
      audit?: { name: string; definition: AnyDefinition };
    }).audit;
    if (audit === undefined) continue;
    if (entities[audit.name] !== undefined) {
      throw definitionError(
        sourceKey,
        'audit.name',
        'DUPLICATE_ENTITY',
        `${scope}: audit replica '${audit.name}' (from '${sourceKey}') ` +
          `collides with an existing entity of the same name.`,
      );
    }
    if (pending.some((p) => p.name === audit.name)) {
      throw definitionError(
        sourceKey,
        'audit.name',
        'DUPLICATE_ENTITY',
        `${scope}: audit replica '${audit.name}' is generated by more ` +
          `than one entity — audit.name must be unique.`,
      );
    }
    pending.push({
      sourceKey,
      name: audit.name,
      def: Object.freeze({ ...audit.definition, auditOf: sourceKey }),
    });
  }
  for (const p of pending) entities[p.name] = p.def;
}

/**
 * Shared whole-graph validation — the implementation lives in
 * ../asserts/registry.ts (single source; also run by compile for
 * hand-built registries).
 */
/**
 * Registries {@link use} built — every definition validated by `Entity()`
 * and the cross-entity rules checked here — so `compileRuntime` need not
 * re-validate them.
 */
const COMPOSED = new WeakSet<object>();

/** Whether `registry` came from {@link use} (fully validated). @internal */
export function isComposedRegistry(registry: object): boolean {
  return COMPOSED.has(registry);
}

function validateRegistry(
  scope: string,
  entities: Record<string, AnyDefinition>,
  allowUnresolved: boolean,
): void {
  // Reverse-name collisions need the full graph (all FK targets resolved),
  // so validate them in the composed `use()` pass, not the partial
  // `Schema()` pass. [F6]
  assertRegistry(entities, {
    scope,
    allowUnresolved,
    reverseNames: !allowUnresolved,
  });
}

/**
 * Define a named schema — a collection of entities an application
 * exposes. Non-entity values in the input (helper exports from a
 * barrel / namespace import) are ignored.
 *
 * @throws {@link NormDefinitionError} `INVALID_ENTITY` when `name` is
 *   empty or whitespace-only; `DUPLICATE_ENTITY` when an audit replica's
 *   name is taken. Also when the collected entities fail
 *   registry validation (delegated to {@link assertRegistry}).
 */
export function Schema<
  N extends string,
  const M extends Record<string, unknown>,
>(
  name: N,
  models: M,
): SchemaValue<N, _Prettify<SchemaDefinition<M> & _AuditEntitiesOf<M>>> {
  if (name.trim() === '') {
    throw definitionError(
      '<anonymous>',
      'name',
      'INVALID_ENTITY',
      'Schema(): name must be a non-empty string',
    );
  }
  const entities: Record<string, AnyDefinition> = {};
  for (const [key, value] of Object.entries(models)) {
    if (isDefinition(value)) entities[key] = value;
  }
  injectAuditReplicas(`Schema('${name}')`, entities);

  validateRegistry(`Schema('${name}')`, entities, true);

  return { name, entities } as SchemaValue<
    N,
    _Prettify<SchemaDefinition<M> & _AuditEntitiesOf<M>>
  >;
}

/**
 * Compose schemas into the flat registry a Norm instance exposes.
 * Registry keys must be unique across the composed schemas; all
 * deferred FK names must resolve here.
 *
 * @throws {@link NormDefinitionError} When a registry key is provided by more
 *   than one schema (`DUPLICATE_ENTITY`), or when whole-graph validation
 *   fails — unresolved foreign keys or reverse-name collisions (delegated to
 *   {@link assertRegistry}).
 */
export function use<const S extends readonly SchemaValue[]>(
  ...schemas: S
): ComposedSchema<S> {
  const merged: Record<string, AnyDefinition> = {};
  const originOf = new Map<string, string>();
  for (const s of schemas) {
    for (const [key, def] of Object.entries(s.entities)) {
      const prior = originOf.get(key);
      if (prior !== undefined) {
        throw new NormDefinitionError({
          code: 'DUPLICATE_ENTITY',
          issues: [{
            model: key,
            path: 'name',
            message: `use(): entity '${key}' is provided by both '${prior}' ` +
              `and '${s.name}' — registry keys must be unique across ` +
              `composed schemas.`,
          }],
        });
      }
      originOf.set(key, s.name);
      merged[key] = def;
    }
  }

  validateRegistry('use()', merged, false);
  COMPOSED.add(merged);

  return merged as ComposedSchema<S>;
}
