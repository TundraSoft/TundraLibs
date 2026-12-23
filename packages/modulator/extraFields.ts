/**
 * @fileoverview Finding the fields an input has and its schema does not. A
 * guardian object drops them, and a misspelt optional field with them.
 *
 * @module
 */

/** The parts of a JSON schema that say which fields a value may have. */
export type JSONSchema = {
  $ref?: string;
  $defs?: Record<string, JSONSchema>;
  properties?: Record<string, JSONSchema>;
  additionalProperties?: boolean | JSONSchema;
  /** A list of them is a tuple, written the older way. */
  items?: boolean | JSONSchema | JSONSchema[];
  prefixItems?: JSONSchema[];
  anyOf?: JSONSchema[];
  oneOf?: JSONSchema[];
  allOf?: JSONSchema[];
};

type Path = readonly (string | number)[];

/** An object literal, a parsed body or a form; not a `Date` or a `Map`. */
const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
};

const inner = (schema: boolean | JSONSchema | undefined) =>
  typeof schema === 'object' ? schema : undefined;

const fewest = (found: readonly Path[][]): Path[] =>
  found.reduce((least, next) => next.length < least.length ? next : least);

/**
 * The path of every field of `value` that `schema` does not declare, at any
 * depth. A schema that lists no fields declares them all.
 */
export function extraFields(
  value: unknown,
  schema: JSONSchema | undefined,
  path: Path = [],
  root: JSONSchema = schema ?? {},
): Path[] {
  if (schema === undefined) return [];
  // A schema that carries definitions is the root of its own references.
  const top = schema.$defs === undefined ? root : schema;
  const into = (value: unknown, schema: JSONSchema | undefined, at = path) =>
    extraFields(value, schema, at, top);

  if (schema.$ref !== undefined) {
    return into(value, top.$defs?.[schema.$ref.split('/').at(-1)!]);
  }
  const either = schema.oneOf ?? schema.anyOf;
  if (either !== undefined && either.length > 0) {
    return fewest(either.map((branch) => into(value, branch)));
  }
  if (schema.allOf !== undefined && schema.allOf.length > 0) {
    // Declared by one branch is declared.
    const [first, ...rest] = schema.allOf.map((branch) => into(value, branch));
    return first!.filter((path) =>
      rest.every((found) => found.some((other) => `${other}` === `${path}`))
    );
  }
  if (Array.isArray(value)) {
    const { items } = schema;
    const tuple = schema.prefixItems ?? (Array.isArray(items) ? items : []);
    const each = Array.isArray(items) ? undefined : inner(items);
    return value.flatMap((item, at) =>
      into(item, tuple[at] ?? each, [...path, at])
    );
  }
  if (!isPlain(value)) return [];
  const { properties = {}, additionalProperties } = schema;
  return Object.entries(value).flatMap(([key, item]) => {
    const at = [...path, key];
    if (Object.hasOwn(properties, key)) return into(item, properties[key], at);
    return additionalProperties === false
      ? item === undefined ? [] : [at]
      : into(item, inner(additionalProperties), at);
  });
}
