/**
 * @fileoverview The flags of a command, derived from its spec, and reading
 * them from an argument list.
 *
 * @module
 */

import { readFileStream, stat } from '@tundralibs/compat/file';
import { contentTypeFor } from '@tundralibs/compat/http';
import { basename } from '@tundralibs/compat/path';
import { chunksOf } from '../bodies.ts';
import type { ModulePointSpec } from '../types/mod.ts';
import { nearest } from './nearest.ts';

/** The JSON schema keywords read here. */
export type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
} & Record<string, unknown>;

/** One flag and the input it fills. */
export type Flag = {
  /** Without the dashes. */
  name: string;
  /** Where the value goes, `['patch', 'price']`. */
  path: string[];
  schema: Schema;
  required: boolean;
  /** The value is the path of a file to send. */
  upload: boolean;
};

/** Flags the command line itself takes. */
const OWN = ['help', 'yes', 'output'];

/** A mistake in the command line itself. */
export class UsageError extends Error {}

const typesOf = ({ type }: Schema): string[] =>
  type === undefined ? [] : [type].flat();

/** An object with named properties: each becomes a flag. */
const isOpen = (schema: Schema): boolean =>
  typesOf(schema).includes('object') &&
  Object.keys(schema.properties ?? {}).length > 0;

const schemaOf = (point: ModulePointSpec): Schema => point.input as Schema;

/**
 * One flag per input, and per property of an object input. A name two of
 * them share, or the command line has itself, is written with its input in
 * front: `--patch.name`, `--input.yes`.
 */
export function flagsOf(point: ModulePointSpec): Flag[] {
  const { properties = {}, required = [] } = schemaOf(point);
  const uploads = point.uploads ?? {};
  const flags = Object.entries(properties).flatMap(([input, schema]) => {
    const needed = required.includes(input);
    const upload = Object.hasOwn(uploads, input);
    if (upload || !isOpen(schema)) {
      return [{ path: [input], schema, required: needed, upload }];
    }
    return Object.entries(schema.properties!).map(([key, inner]) => ({
      path: [input, key],
      schema: inner,
      required: needed && (schema.required ?? []).includes(key),
      upload: false,
    }));
  });
  const last = flags.map(({ path }) => path.at(-1)!);
  return flags.map((flag, i) => {
    const bare = last[i]!;
    const shared = OWN.includes(bare) ||
      last.some((other, j) =>
        j !== i && other === bare && flag.path.length > 1
      );
    if (!shared) return { ...flag, name: bare };
    return {
      ...flag,
      name: (flag.path.length > 1 ? flag.path : ['input', bare]).join('.'),
    };
  });
}

/** What the arguments after the command say. */
export type Line = {
  input: Record<string, unknown>;
  help: boolean;
  yes: boolean;
  output: string | undefined;
};

/** `text` as the type its schema has, or as it is for the module to refuse. */
function valueOf(schema: Schema, text: string): unknown {
  const types = typesOf(schema);
  if (types.includes('string')) return text;
  if (types.includes('boolean') && /^(true|false)$/.test(text)) {
    return text === 'true';
  }
  if (types.includes('number') || types.includes('integer')) {
    // A bigint may not fit a number; guardian reads it from text.
    const number = Number(text);
    return text.trim() === '' || Number.isNaN(number) ||
        schema.format === 'int64'
      ? text
      : number;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The file at `path`, opened only when the module reads it. */
async function fileAt(path: string): Promise<unknown> {
  const info = await stat(path).catch(() => undefined);
  if (info?.isFile !== true) throw new UsageError(`There is no file '${path}'`);
  return {
    name: basename(path),
    type: contentTypeFor(path),
    size: info.size,
    body: (async function* () {
      yield* chunksOf(await readFileStream(path));
    })(),
  };
}

/** The flag called `name`, and the value `--no-<name>` stands for if it was that. */
function lookUp(
  name: string,
  flags: readonly Flag[],
  own: readonly string[],
): { flag: Flag; value?: false | null } {
  const flag = flags.find((flag) => flag.name === name);
  if (flag !== undefined) return { flag };
  const off = flags.find((flag) => `no-${flag.name}` === name);
  if (off !== undefined) {
    const types = typesOf(off.schema);
    if (types.includes('boolean')) return { flag: off, value: false };
    if (types.includes('null')) return { flag: off, value: null };
  }
  const meant = nearest(name, [...flags.map(({ name }) => name), ...own]);
  throw new UsageError(
    `There is no flag --${name}` +
      (meant === undefined ? '' : `. Did you mean --${meant}?`),
  );
}

/** Put each value where its flag says, below its input. */
async function inputFrom(
  required: readonly string[],
  flags: readonly Flag[],
  given: ReadonlyMap<Flag, unknown>,
): Promise<Record<string, unknown>> {
  // A required object is there even when empty, so that each missing property
  // is refused by its own name.
  const input: Record<string, unknown> = Object.fromEntries(
    flags.filter(({ path }) => path.length > 1 && required.includes(path[0]!))
      .map(({ path }) => [path[0]!, {}]),
  );
  for (const [{ path: [name, key], upload }, value] of given) {
    if (key !== undefined) {
      input[name!] = {
        ...input[name!] as Record<string, unknown>,
        [key]: value,
      };
    } else input[name!] = upload ? await fileAt(String(value)) : value;
  }
  return input;
}

/** @throws {UsageError} For anything `flags` does not explain. */
export async function readLine(
  point: ModulePointSpec,
  flags: readonly Flag[],
  args: readonly string[],
): Promise<Line> {
  const own = [
    'help',
    ...(point.effect === 'remove' ? ['yes'] : []),
    ...(['file', 'stream'].includes(point.output.kind) ? ['output'] : []),
  ];
  const line: Line = { input: {}, help: false, yes: false, output: undefined };
  const given = new Map<Flag, unknown>();
  const rest = [...args];
  for (let arg = rest.shift(); arg !== undefined; arg = rest.shift()) {
    if (!arg.startsWith('--') || arg === '--') {
      throw new UsageError(`'${arg}' belongs to no flag`);
    }
    const at = arg.indexOf('=');
    const name = arg.slice(2, at < 0 ? undefined : at);
    const inline = at < 0 ? undefined : arg.slice(at + 1);
    const take = (): string => {
      const text = inline ?? rest.shift();
      if (
        text === undefined || (inline === undefined && text.startsWith('--'))
      ) {
        throw new UsageError(
          `--${name} needs a value; write --${name}=<value> for one that starts with --`,
        );
      }
      return text;
    };
    const bare = () => {
      if (inline !== undefined) {
        throw new UsageError(`--${name} takes no value`);
      }
    };
    if (own.includes(name)) {
      if (name === 'output') line.output = take();
      else {
        bare();
        line[name as 'help' | 'yes'] = true;
      }
      continue;
    }
    const { flag, value: off } = lookUp(name, flags, own);
    const { schema, upload } = flag;
    const types = typesOf(schema);
    if (types.includes('array') && off === undefined) {
      const items = given.get(flag) as unknown[] | null | undefined ?? [];
      given.set(flag, [...items, valueOf(schema.items ?? {}, take())]);
      continue;
    }
    if (given.has(flag)) throw new UsageError(`--${flag.name} is given twice`);
    if (off !== undefined) bare();
    given.set(
      flag,
      off !== undefined
        ? off
        : upload
        ? take()
        : types.includes('boolean')
        ? valueOf(schema, inline ?? 'true')
        : valueOf(schema, take()),
    );
  }
  if (!line.help) {
    line.input = await inputFrom(schemaOf(point).required ?? [], flags, given);
  }
  return line;
}
