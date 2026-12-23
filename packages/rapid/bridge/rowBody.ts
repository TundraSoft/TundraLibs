/**
 * @fileoverview The body of a table row's request: its fields, its files, the
 * bytes as sent, and what no input takes.
 *
 * @module
 */

import {
  isUpload,
  type ModuleSchema,
  type ModuleUpload,
} from '@tundralibs/modulator';
import { readFileStream } from '@tundralibs/compat/file';
import type { HTTPContext } from '../context/mod.ts';
import { RapidError } from '../errors/mod.ts';
import type { RapidBinder, RapidUploadedFile } from '../types/mod.ts';
import { CSRF_TOKEN, markOf, unmaskToken } from '../utils/mod.ts';

/** The part of rapid's HTTP context a row reads by itself. */
export type RowContext = Pick<HTTPContext, 'payload' | 'rawPayload' | 'files'>;

/** A binder, or one that needs the whole request to find its value. */
export type RowInput = RapidBinder & {
  read?: (ctx: RowContext) => unknown | Promise<unknown>;
};

type JSONSchema = {
  type?: string | string[];
  properties?: Record<string, JSONSchema>;
  enum?: unknown[];
};

export const jsonOf = (schema: ModuleSchema): JSONSchema =>
  schema.toJSONSchema() as JSONSchema;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const refused = (fields: Record<string, string>): RapidError =>
  new RapidError('RAPID_VALIDATION_FAILED', {
    message: 'Some input is not valid',
    details: { fields },
  });

const isOptional = (schema: ModuleSchema): boolean => {
  try {
    schema.parse(undefined);
    return true;
  } catch {
    return false;
  }
};

/** Several inputs as the one object a request carries, for the API document. */
export const documented = (
  inputs: readonly (readonly [string, ModuleSchema])[],
): NonNullable<RapidBinder['schema']> => ({
  toJSONSchema: () => ({
    type: 'object',
    properties: Object.fromEntries(
      inputs.map(([name, schema]) => [
        name,
        isUpload(schema)
          ? { type: 'string', format: 'binary' }
          : jsonOf(schema),
      ]),
    ),
    required: inputs.filter(([, schema]) => !isOptional(schema))
      .map(([name]) => name),
    additionalProperties: false,
  }),
});

/** The body's own field `name`; one it does not have is `undefined`. */
export const fieldOf = (body: unknown, name: string): unknown =>
  isRecord(body) && Object.hasOwn(body, name) ? body[name] : undefined;

const sentAs = (
  { name, type, size, path }: RapidUploadedFile,
): ModuleUpload => ({
  name,
  type,
  size,
  // Opened when read, so a file the module refuses unread leaves nothing open.
  body: {
    async *[Symbol.asyncIterator]() {
      yield* await readFileStream(path);
    },
  },
});

/**
 * The file sent as the form field `name`. rapid keeps an upload as a path, so
 * a JSON body could name any file on this machine: only a path rapid wrote
 * for this request is opened.
 */
export const uploadFrom = (name: string): RowInput => ({
  source: 'payload',
  read: async (ctx) => {
    const sent = fieldOf(await ctx.payload, name);
    if (sent === undefined || sent === '') return undefined;
    const path = isRecord(sent) ? sent['path'] : undefined;
    if (typeof path !== 'string' || !ctx.files.includes(path)) {
      throw refused({ [name]: 'Send one file, in a multipart form' });
    }
    return sentAs(sent as RapidUploadedFile);
  },
});

/**
 * For a row's `from`: the request's body exactly as it was sent, as text. A
 * webhook's signature covers those bytes, so the module that checks it needs
 * them: `{ from: { body: rawBody(), signature: header('x-signature') } }`.
 * Only a table row understands it; a function-style route has
 * `ctx.rawPayload`.
 */
export function rawBody(): RapidBinder<string> {
  const binder: RowInput = {
    source: 'payload',
    schema: { toJSONSchema: () => ({ type: 'string' }) },
    validate: () => {
      throw new RapidError('RAPID_CONFIG', {
        message:
          'rawBody() works in the `from` of a table row only. In a function-style route read ctx.rawPayload',
      });
    },
    read: async (ctx) =>
      new TextDecoder('utf-8', { ignoreBOM: true })
        .decode(await ctx.rawPayload ?? new Uint8Array()),
  };
  return binder as RapidBinder<string>;
}

/**
 * `body` without the form field that carried this request's CSRF token, which
 * is rapid's and no input of the module's.
 */
export function withoutToken(ctx: RowContext, body: unknown): unknown {
  const token = markOf(ctx, CSRF_TOKEN);
  if (token === undefined || !isRecord(body)) return body;
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) =>
      typeof value !== 'string' || unmaskToken(value) !== token
    ),
  );
}

/**
 * The body's fields that no input takes, for the module to refuse or ignore
 * as it says. One named like an input that comes from elsewhere, an `id` that
 * the path gives, is `body.id`: it must not pass for that input.
 */
export async function leftOver(
  ctx: RowContext,
  taken: ReadonlySet<string>,
  names: readonly string[],
): Promise<Record<string, unknown>> {
  const body = withoutToken(ctx, await ctx.payload);
  if (!isRecord(body)) return {};
  return Object.fromEntries(
    Object.entries(body).filter(([name]) => !taken.has(name)).map((
      [name, value],
    ) => [names.includes(name) ? `body.${name}` : name, value]),
  );
}
