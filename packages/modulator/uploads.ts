/**
 * @fileoverview The upload input and the limits behind it.
 *
 * @module
 */

import { Guardian, GuardianError } from '@tundralibs/guardian';
import { chunksOf } from './bodies.ts';
import { HostError, ModuleError } from './errors/mod.ts';
import type {
  ModuleFile,
  ModuleSchema,
  ModuleUpload,
  ModuleUploadLimits,
  ModuleUploadSchema,
} from './types/mod.ts';

const MEDIA_TYPE = /^(\*\/\*|[\w.+-]+\/(\*|[\w.+-]+))$/;

const SEND_ONE = 'Send a file';

/** guardian keeps the message of its own error as it is. */
const unusable = (message: string) =>
  new GuardianError(message, {
    got: 'this file',
    gotIsLabel: true,
    comparison: 'upload',
  });

/** `text/csv; charset=utf-8` as `text/csv`. */
const essenceOf = (type: string): string =>
  type.split(';', 1)[0]!.trim().toLowerCase();

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && value as number >= 0;

const matches = (type: string, allowed: string): boolean => {
  const pattern = allowed.toLowerCase();
  return pattern === '*/*' || pattern === type ||
    (pattern.endsWith('/*') && type.startsWith(pattern.slice(0, -1)));
};

/** What a delivery may hand over: a web `File`, or the same facts by name. */
type Sent = {
  name?: unknown;
  type?: unknown;
  size?: unknown;
  body?: unknown;
};

const isBody = (body: unknown): body is ModuleFile['body'] =>
  typeof body === 'string' ||
  (typeof body === 'object' && body !== null &&
    (body instanceof Uint8Array || body instanceof ReadableStream ||
      Symbol.asyncIterator in body));

/** Check what is known before reading, and put the check on reading. */
function receive(
  value: unknown,
  field: string,
  { maxSize, types }: ModuleUploadLimits,
): ModuleUpload {
  const sent = (typeof value === 'object' ? value ?? {} : {}) as Sent;
  const { name, type } = sent;
  const body = value instanceof Blob ? value.stream() : sent.body;
  if (typeof name !== 'string' || typeof type !== 'string' || !isBody(body)) {
    throw unusable(SEND_ONE);
  }
  const essence = essenceOf(type);
  if (!types.some((allowed) => matches(essence, allowed))) {
    throw unusable(`Send one of these types: ${types.join(', ')}`);
  }
  const said: unknown = body instanceof Uint8Array
    ? body.byteLength
    : sent.size;
  if (!(said === undefined || isCount(said))) throw unusable(SEND_ONE);
  const size: number | undefined = said;
  const tooLarge = `Send at most ${maxSize} bytes`;
  if (size !== undefined && size > maxSize) throw unusable(tooLarge);

  const refuse = (message: string) => {
    throw new ModuleError(
      'INVALID',
      'INPUT_INVALID',
      'Some input is not valid',
      { fields: { [field]: message } },
    );
  };
  async function* checked(): AsyncGenerator<Uint8Array> {
    let read = 0;
    for await (const chunk of chunksOf(body as ModuleFile['body'])) {
      read += chunk.byteLength;
      if (read > maxSize) refuse(tooLarge);
      if (size !== undefined && read > size) {
        refuse(`The file is longer than the ${size} bytes it said`);
      }
      yield chunk;
    }
  }
  let taken = false;
  return Object.freeze({
    name,
    type,
    ...(size === undefined ? {} : { size }),
    body: {
      [Symbol.asyncIterator]: () => {
        if (taken) throw new HostError(`The upload '${field}' was read before`);
        taken = true;
        return checked();
      },
    },
  });
}

const schemaFor = (
  field: string,
  limits: ModuleUploadLimits,
): ModuleSchema<ModuleUpload | undefined> => {
  const schema = Guardian.unknown({
    requiredMessage: SEND_ONE,
    typeMessage: SEND_ONE,
  })
    .process((value: unknown) => receive(value, field, limits));
  return limits.optional === true ? schema.optional() : schema;
};

/**
 * A file sent to an access point: `input: { photo: upload({ maxSize:
 * 2_000_000, types: ['image/*'] }) }`. A caller hands over a web `File`, or
 * `{ name, type, size?, body }`. The declared type and size are checked
 * before the method runs, and the body while the method reads it. The type is
 * what the sender says; look at the content before trusting it.
 */
export const upload = <const L extends ModuleUploadLimits>(
  limits: L,
): ModuleUploadSchema<
  L extends { readonly optional: true } ? ModuleUpload | undefined
    : ModuleUpload
> =>
  Object.assign(schemaFor('file', limits), {
    upload: limits,
  }) as ModuleUploadSchema<
    L extends { readonly optional: true } ? ModuleUpload | undefined
      : ModuleUpload
  >;

/** Whether an input was made by {@link upload}. */
export const isUpload = (
  schema: ModuleSchema,
): schema is ModuleUploadSchema =>
  (schema as Partial<ModuleUploadSchema>).upload !== undefined;

/**
 * The {@link upload} input `field`, naming itself when it refuses.
 *
 * @throws {HostError} When the limits cannot work.
 */
export function uploadSchema(
  command: string,
  field: string,
  limits: ModuleUploadLimits,
): ModuleSchema {
  const { maxSize, types } = limits;
  if (!Number.isSafeInteger(maxSize) || maxSize < 1) {
    throw new HostError(
      `${command}: '${field}' cannot take at most ${maxSize} bytes`,
    );
  }
  const bad = types.find((type) => !MEDIA_TYPE.test(type));
  if (types.length === 0 || bad !== undefined) {
    throw new HostError(
      `${command}: '${field}' needs media types, and '${bad ?? ''}' is none`,
    );
  }
  return schemaFor(field, limits);
}
