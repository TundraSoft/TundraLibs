/**
 * @fileoverview Walking and marking the OpenAPI fragments guardians emit.
 *
 * @module
 */

type Schema = Record<string, unknown>;

/** Keywords whose value maps names to schemas. */
const SCHEMA_MAP_KEYS = new Set([
  'properties',
  '$defs',
  'patternProperties',
]);

/** Keywords whose value is a schema or a list of schemas. */
const SCHEMA_KEYS = new Set([
  'items',
  'additionalItems',
  'additionalProperties',
  'propertyNames',
  'not',
  'allOf',
  'anyOf',
  'oneOf',
  'prefixItems',
]);

/** The `lazy()` guardians a fragment came from. Never serialised. */
const LAZY = Symbol('guardian.lazy');

/** `value`, the value of keyword `key`, with `visit` applied to its schemas. */
export const mapSchemas = (
  key: string,
  value: unknown,
  visit: (schema: unknown) => unknown,
): unknown => {
  if (SCHEMA_KEYS.has(key)) {
    return Array.isArray(value) ? value.map(visit) : visit(value);
  }
  if (!SCHEMA_MAP_KEYS.has(key)) return value;
  return Object.fromEntries(
    Object.entries(value as Schema).map(([name, s]) => [name, visit(s)]),
  );
};

const lazyMarks = (schema: object): object[] | undefined =>
  (schema as { [LAZY]?: object[] })[LAZY];

/** Whether a `lazy()` guardian emitted `schema`. */
export const isLazySchema = (schema: object): boolean =>
  lazyMarks(schema) !== undefined;

/** Record that `lazy` emitted `schema`, in full or as `{ $ref: '#' }`. */
export const markLazy = (schema: Schema, lazy: object): Schema => {
  const marks = lazyMarks(schema);
  if (marks) marks.push(lazy);
  else Object.defineProperty(schema, LAZY, { value: [lazy] });
  return schema;
};

/** Make `schema` nullable. In OpenAPI 3.0.3 an `enum` has to list `null` too. */
export const markNullable = (schema: Schema): Schema => {
  schema.nullable = true;
  if (Array.isArray(schema.enum) && !schema.enum.includes(null)) {
    schema.enum = [...schema.enum, null];
  }
  return schema;
};

/**
 * Move every recursive `lazy()` schema into the document's `$defs`, so that
 * no `$ref` assumes its schema is the root.
 *
 * @param document - A whole OpenAPI fragment. It is not mutated.
 * @returns A copy in which a lazy schema that is referred back to is a
 *   `$ref` to its definition, everywhere it appears.
 */
export const hoistLazy = (document: Schema): Schema => {
  const marked: Array<[Schema, object[]]> = [];
  const collect = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node;
    const marks = lazyMarks(node);
    if (marks) marked.push([node as Schema, marks]);
    for (const [key, value] of Object.entries(node)) {
      mapSchemas(key, value, collect);
    }
    return node;
  };
  collect(document);

  // A lazy that resolves to another lazy marks one node twice: one definition.
  const aliases = new Map<object, object>();
  const find = (lazy: object): object => {
    const next = aliases.get(lazy);
    return next ? find(next) : lazy;
  };
  for (const [, [first, ...others]] of marked) {
    for (const other of others) {
      if (find(other) !== find(first!)) aliases.set(find(other), find(first!));
    }
  }

  const referred = new Set<object>();
  for (const [node, [first]] of marked) {
    if (node.$ref === '#') referred.add(find(first!));
  }
  if (referred.size === 0) return document;

  // The walk meets a schema before any reference back to it from inside.
  const expansions = new Map<object, Schema>();
  for (const [node, [first]] of marked) {
    const lazy = find(first!);
    if (!expansions.has(lazy)) expansions.set(lazy, node);
  }

  const taken = new Set(Object.keys((document.$defs ?? {}) as Schema));
  const names = new Map<object, string>();
  let counter = 0;
  for (const lazy of referred) {
    const title = String(expansions.get(lazy)?.title ?? '')
      .replace(/\W+/g, '_')
      .replace(/^_|_$/g, '');
    let name = title;
    for (let i = 2; name && taken.has(name); i++) name = `${title}${i}`;
    while (!name || taken.has(name)) name = `Recursive${++counter}`;
    taken.add(name);
    names.set(lazy, name);
  }

  const copy = (node: Schema): Schema =>
    Object.fromEntries(
      Object.entries(node).map((
        [key, value],
      ) => [key, mapSchemas(key, value, replace)]),
    );
  const replace = (node: unknown): unknown => {
    if (node === null || typeof node !== 'object') return node;
    const marks = lazyMarks(node);
    const name = marks && names.get(find(marks[0]!));
    return name ? { $ref: `#/$defs/${name}` } : copy(node as Schema);
  };

  const root = replace(document) as Schema;
  const defs = [...names].map((
    [lazy, name],
  ) => [name, copy(expansions.get(lazy)!)]);
  return {
    ...root,
    $defs: { ...(root.$defs as Schema), ...Object.fromEntries(defs) },
  };
};
