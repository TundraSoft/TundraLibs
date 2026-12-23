/**
 * @fileoverview The checks in front of every access point: permission first,
 * then the arguments.
 *
 * @module
 */

import { Guardian } from '@tundralibs/guardian';
import { _scopeOf, _view, type BaseModule, type Frame } from './BaseModule.ts';
import { permits } from './callers.ts';
import { HostError, ModuleError } from './errors/mod.ts';
import { extraFields, type JSONSchema } from './extraFields.ts';
import { isPaging, pagingSchema } from './paging.ts';
import type {
  ModuleAccessPointOptions,
  ModuleCaller,
  ModulePageSizes,
  ModuleRun,
  ModuleSchema,
} from './types/mod.ts';
import { isUpload, uploadSchema } from './uploads.ts';

type Method = (this: BaseModule, ...args: unknown[]) => unknown;

/** The method installed under `name` on a module. */
export const methodOf = (target: BaseModule, name: string): Method =>
  (target as unknown as Record<string, Method>)[name]!;

/** Run an access point on a view with a named input object. */
export type Invoke = (
  view: BaseModule,
  input: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

/** What a host does around every access point. */
export type Around = {
  observe<T>(run: ModuleRun, work: () => Promise<T>): Promise<T>;
  inUnit<T>(frame: Frame, work: (frame: Frame) => Promise<T>): Promise<T>;
};

/**
 * `input` as one object schema: it validates the arguments and documents
 * them. A paging input gets the module's `sizes`, an upload its own name.
 *
 * @throws {HostError} When an upload's limits cannot work.
 */
export const inputOf = (
  point: ModuleAccessPointOptions,
  sizes: Required<ModulePageSizes>,
): ModuleSchema<Record<string, unknown>> =>
  Guardian.object(
    Object.fromEntries(
      Object.entries(point.input).map(([name, schema]) => [
        name,
        isPaging(schema)
          ? pagingSchema(sizes)
          : isUpload(schema)
          ? uploadSchema(point.command, name, schema.upload)
          : schema,
      ]),
    ) as unknown as Parameters<typeof Guardian.object>[0],
  ) as unknown as ModuleSchema<Record<string, unknown>>;

/** Keys JavaScript moves to the front of an object, whatever order they are written in. */
const INDEX_KEY = /^\d+$/;

/**
 * Put the checks in front of `instance[name]`. They sit on the instance, so
 * a direct call, a scoped view and the returned function all pass them.
 *
 * @throws {HostError} When `input` cannot describe the method's parameters.
 */
export function guard(
  instance: BaseModule,
  module: string,
  name: string,
  point: ModuleAccessPointOptions,
  schema: ModuleSchema<Record<string, unknown>>,
  around: Around,
): Invoke {
  const method = methodOf(instance, name);
  const names = Object.keys(point.input);
  if (names.some((key) => INDEX_KEY.test(key))) {
    throw new HostError(`${point.command}: an input key cannot be a number`);
  }
  if (method.length > names.length) {
    throw new HostError(
      `${point.command}: the method takes ${method.length} arguments, its input describes ${names.length}`,
    );
  }
  if (
    point.output.kind === 'page' && !Object.values(point.input).some(isPaging)
  ) {
    throw new HostError(
      `${point.command}: a page() output needs a paging() input`,
    );
  }
  const { command, permission, effect } = point;
  // Read on the first call: most points of a host are never called.
  let declared: JSONSchema | undefined;
  const refuseExtra = (input: Readonly<Record<string, unknown>>): void => {
    if (point.extraFields === 'ignore') return;
    declared ??= declaredBy(schema, point);
    const extra = extraFields({ ...input }, declared);
    if (extra.length === 0) return;
    const fields = byField(extra.map((path) => [path, 'Not taken']), names);
    throw new ModuleError(
      'INVALID',
      'INPUT_INVALID',
      `${command} does not take: ${Object.keys(fields).join(', ')}`,
      { fields },
    );
  };
  const invoke: Invoke = (view, input) => {
    const { caller, __frame: frame } = _scopeOf(view);
    const run: ModuleRun = Object.freeze({
      kind: 'command',
      name: command,
      module,
      effect,
      caller,
      raisedFrom: frame.raisedFrom,
      parent: frame.run,
    });
    return around.observe(run, async () => {
      if (!frame.trusted) judge(point, caller);
      refuseExtra(input);
      const checked = await validate(schema, input, names);
      const inner = {
        ...frame,
        run,
        trusted: frame.trusted || permission !== undefined,
      };
      const call = async (frame: Frame) =>
        await method.apply(
          _view(view, caller, frame),
          names.map((key) => checked[key]),
        );
      return await (effect === 'read'
        ? call(inner)
        : around.inUnit(inner, call));
    });
  };
  Object.defineProperty(instance, name, {
    value: function (this: BaseModule, ...args: unknown[]) {
      return invoke(
        this,
        Object.fromEntries(names.map((key, i) => [key, args[i]])),
      );
    },
  });
  return invoke;
}

/** The fields `schema` declares; what is inside an upload is not looked at. */
function declaredBy(
  schema: ModuleSchema<Record<string, unknown>>,
  { input }: ModuleAccessPointOptions,
): JSONSchema {
  const { properties, ...rest } = schema.toJSONSchema() as JSONSchema;
  return {
    ...rest,
    properties: Object.fromEntries(
      Object.entries(properties ?? {}).map((
        [name, own],
      ) => [name, isUpload(input[name]!) ? {} : own]),
    ),
  };
}

/**
 * Each problem by the name of its field. `edit(id, patch)`: a problem inside
 * `patch` is named `name`, as in the form that sent it, unless an argument
 * has that name too.
 */
function byField(
  problems: Iterable<readonly [readonly (string | number)[], string]>,
  names: readonly string[],
): Record<string, string> {
  const fields = new Map<string, string>();
  for (const [path, message] of problems) {
    // An item of a list argument has no name but its place in the list.
    const inner = typeof path[1] === 'number' ? '' : path.slice(1).join('.');
    const taken = fields.has(inner) || names.includes(inner);
    fields.set(inner === '' || taken ? path.join('.') : inner, message);
  }
  return Object.fromEntries(fields);
}

/** @throws {ModuleError} UNPROVEN without a caller, FORBIDDEN without the permission. */
function judge(
  { command, permission }: ModuleAccessPointOptions,
  caller: ModuleCaller | undefined,
): void {
  if (permission === undefined) return;
  if (caller === undefined) {
    throw new ModuleError(
      'UNPROVEN',
      'CALLER_REQUIRED',
      `${command} needs a caller`,
    );
  }
  if (!permits(caller, permission)) {
    throw new ModuleError(
      'FORBIDDEN',
      'PERMISSION_DENIED',
      `${command} needs the permission '${permission}'`,
    );
  }
}

/** The part of a guardian failure read here. */
type Failure = {
  leafErrors?: () => Iterable<
    { path: readonly (string | number)[]; error: Error }
  >;
};

/** @throws {ModuleError} INVALID `INPUT_INVALID` with a problem per field. */
async function validate(
  schema: ModuleSchema<Record<string, unknown>>,
  given: Readonly<Record<string, unknown>>,
  names: readonly string[],
): Promise<Record<string, unknown>> {
  try {
    return await schema.parse(given);
  } catch (error) {
    const leaves = (error as Failure).leafErrors?.();
    if (leaves === undefined) throw error;
    throw new ModuleError(
      'INVALID',
      'INPUT_INVALID',
      'Some input is not valid',
      {
        fields: byField(
          [...leaves].map(({ path, error }) => [path, error.message]),
          names,
        ),
      },
    );
  }
}
