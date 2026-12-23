/**
 * @fileoverview {@link planRows} — check a route table against a host and
 * derive where each operation's inputs come from.
 *
 * @module
 */

import {
  isUpload,
  type ModuleHost,
  type ModuleOperation,
  type ModuleSchema,
} from '@tundralibs/modulator';
import { RapidError } from '../errors/mod.ts';
import type {
  RapidBinder,
  RapidContextQuery,
  RapidContextQueryFilter,
} from '../types/mod.ts';
import { askedPage } from './askedPage.ts';
import {
  documented,
  fieldOf,
  jsonOf,
  type RowInput,
  uploadFrom,
} from './rowBody.ts';
import type { PageRow, RouteRow } from './rows.ts';

/** A row that passed every check. */
export type PlannedRow = {
  row: RouteRow;
  operation: ModuleOperation;
  /** Where each input comes from, by its name. */
  inputs: ReadonlyMap<string, RowInput>;
  /** The body's fields that inputs take; missing when the rest is nobody's concern. */
  taken?: ReadonlySet<string>;
  /** The most bytes of files the operation takes in one request. */
  uploadBytes?: number;
};

/** What the app has set that a row may depend on. */
export type AppFacts = {
  /** Whether rapid accepts uploaded files at all. */
  uploads: boolean;
};

const isPageRow = (row: RouteRow | PageRow): row is PageRow => 'page' in row;

/** `GET /products/:id: (Products.view)`, the start of every refusal. */
const labelOf = (row: RouteRow | PageRow): string =>
  `${row.verb} ${row.path} (${
    isPageRow(row) ? 'page' : `${row.module.name}.${row.operation}`
  })`;

/** Every refusal says what is wrong and what to change. */
export const refuse = (row: RouteRow | PageRow, message: string): never => {
  throw new RapidError('RAPID_CONFIG', {
    message: `${labelOf(row)}: ${message}`,
    details: { verb: row.verb, path: row.path },
  });
};

const list = (names: readonly string[]): string =>
  names.length === 0 ? 'none' : names.join(', ');

/** Query names rapid keeps for paging and sorting; they reach no input. */
const RESERVED = /^(page|limit|pagelimit|sortby|sort\d+)$/i;

/** The text of a query value. Another operator is left for the schema to refuse. */
const plain = (filter: RapidContextQueryFilter | undefined): unknown =>
  filter === undefined
    ? undefined
    : '$eq' in filter
    ? filter.$eq
    : '$in' in filter
    ? filter.$in
    : filter;

/** The property names of an object schema, `undefined` for any other. */
const propertiesOf = (schema: ModuleSchema): string[] | undefined => {
  const { type, properties } = jsonOf(schema);
  return [type].flat().includes('object')
    ? Object.keys(properties ?? {})
    : undefined;
};

/**
 * rapid parses `sort=updatedAt:desc` apart and lowercases it. An input called
 * `sort` gets it back as text, `updatedAt:desc`, spelt as the schema's enum
 * spells it; `updatedAt` alone and `updatedAt:asc` are the same to it.
 */
const sortText = (
  { sorting }: RapidContextQuery,
  allowed: readonly unknown[] = [],
): string | undefined => {
  if (sorting.length === 0) return undefined;
  const asked = sorting.map(({ field, direction }) =>
    `${field}:${direction.toLowerCase()}`
  ).join(',');
  const bare = asked.replace(/:asc$/, '');
  return allowed.find((name): name is string =>
    typeof name === 'string' &&
    [asked, bare].includes(name.toLowerCase())
  ) ?? bare;
};

/** The query parameter `name`. Names arrive lowercased and are looked up so. */
const queried = (
  query: RapidContextQuery,
  name: string,
  allowed: readonly unknown[] | undefined,
): unknown =>
  name === 'sort'
    ? sortText(query, allowed)
    : plain(query.filters[name.toLowerCase()]);

const fromQuery = (name: string, schema: ModuleSchema): RapidBinder => {
  const allowed = jsonOf(schema).enum;
  return {
    source: 'query',
    schema: documented([[name, schema]]),
    validate: (query) => queried(query as RapidContextQuery, name, allowed),
  };
};

const wholeQuery = (
  schema: ModuleSchema,
  properties: string[],
): RapidBinder => {
  const described = jsonOf(schema).properties;
  return {
    source: 'query',
    schema,
    validate: (query) =>
      Object.fromEntries(
        properties.map((name) =>
          [
            name,
            queried(query as RapidContextQuery, name, described?.[name]?.enum),
          ] as const
        ).filter(([, value]) => value !== undefined),
      ),
  };
};

/** rapid binds an absent header or cookie as `null`; an optional schema wants `undefined`. */
const overridden = (binder: RowInput): RowInput =>
  binder.source !== 'header' && binder.source !== 'cookie' ? binder : {
    ...binder,
    validate: async (value) =>
      (binder.validate === undefined ? value : await binder.validate(value)) ??
        undefined,
  };

/** `from` names inputs the operation has and path parameters the path has. */
function checkSources(
  row: RouteRow,
  names: readonly string[],
  inPath: readonly string[],
): void {
  const from = row.options.from ?? {};
  const inputs = `The operation's inputs: ${list(names)}`;
  for (const [name, binder] of Object.entries(from)) {
    if (!names.includes(name)) {
      refuse(row, `\`from\` sets '${name}', which is no input. ${inputs}`);
    }
    if (binder.source === 'param' && !inPath.includes(binder.name!)) {
      refuse(
        row,
        `\`from\` takes '${name}' from the path parameter :${binder.name}:, which the path does not have. Add it to the path, or take '${name}' from somewhere else`,
      );
    }
    if (binder.source === 'payload' && row.verb === 'GET') {
      refuse(
        row,
        `\`from\` takes '${name}' from the body, which a GET does not have. Use POST, PUT or PATCH`,
      );
    }
  }
  const consumed = new Set([
    ...names.filter((name) => !Object.hasOwn(from, name)),
    ...Object.values(from).filter(({ source }) => source === 'param')
      .map(({ name }) => name),
  ]);
  const loose = inPath.find((name) => !consumed.has(name));
  if (loose !== undefined) {
    refuse(
      row,
      `nothing takes the path parameter :${loose}:. ${inputs}. Name the parameter after one, or map it: from: { input: param('${loose}') }`,
    );
  }
}

const hasBody = ({ verb }: RouteRow): boolean =>
  verb !== 'GET' && verb !== 'DELETE';

/** Where each input comes from: `from`, the path, paging, then query or body. */
function inputsOf(
  row: RouteRow,
  operation: ModuleOperation,
  app: AppFacts,
): Omit<PlannedRow, 'row' | 'operation'> {
  const from = row.options.from ?? {};
  const names = Object.keys(operation.input);
  const inPath = [...row.path.matchAll(/:([^:/]+):/g)].map((m) => m[1]!);
  checkSources(row, names, inPath);

  const rest = names.filter((name) =>
    !Object.hasOwn(from, name) && !inPath.includes(name) &&
    name !== operation.pagingInput
  );
  const inBody = rest.map((name) => [name, operation.input[name]!] as const);
  // One object left over is the whole query or the whole body.
  const whole = inBody.length === 1 && !isUpload(inBody[0]![1])
    ? propertiesOf(inBody[0]![1])
    : undefined;

  const files = inBody.flatMap(([, schema]) =>
    isUpload(schema) ? [schema.upload.maxSize] : []
  );
  const body = {
    schema: documented(inBody),
    ...(files.length === 0 ? {} : { mediaType: 'multipart/form-data' }),
  };

  const bodyInput = (name: string, schema: ModuleSchema): RowInput => {
    if (whole !== undefined) return { source: 'payload', schema };
    if (!isUpload(schema)) {
      return {
        source: 'payload',
        ...body,
        validate: (sent) => fieldOf(sent, name),
      };
    }
    if (!app.uploads) {
      refuse(
        row,
        `'${name}' takes a file, and this app accepts none. Set the app option uploads.allowedExtensions, for example ['.png']`,
      );
    }
    return { ...uploadFrom(name), ...body };
  };
  const queryInput = (name: string, schema: ModuleSchema): RowInput => {
    if (isUpload(schema)) {
      refuse(
        row,
        `'${name}' takes a file, and a ${row.verb} has no body. Use POST, PUT or PATCH`,
      );
    }
    const properties = propertiesOf(schema);
    const reserved = (properties ?? [name]).find((key) => RESERVED.test(key));
    if (reserved !== undefined) {
      refuse(
        row,
        `rapid keeps the query name '${reserved}' for paging and sorting, so the input would never get it. Rename the input, or give it another source with \`from\``,
      );
    }
    if (properties === undefined) return fromQuery(name, schema);
    return whole === undefined
      ? refuse(
        row,
        `'${name}' is an object, and ${
          list(rest.filter((other) => other !== name))
        } share the query with it, so its fields have no place. Put them in one object, or give one another source with \`from\``,
      )
      : wholeQuery(schema, properties);
  };

  const sourceOf = (name: string): RowInput => {
    if (Object.hasOwn(from, name)) return overridden(from[name]!);
    if (inPath.includes(name)) return { source: 'param', name };
    if (name === operation.pagingInput) return askedPage();
    const schema = operation.input[name]!;
    return hasBody(row) ? bodyInput(name, schema) : queryInput(name, schema);
  };
  const inputs = new Map(names.map((name) => [name, sourceOf(name)]));
  // An input that is the whole body, or a binder that took it, leaves nothing.
  const all = whole !== undefined ||
    Object.values(from).some(({ source }) => source === 'payload');
  return {
    inputs,
    ...(hasBody(row) && !all ? { taken: new Set(rest) } : {}),
    ...(hasBody(row) && files.length > 0
      ? { uploadBytes: files.reduce((sum, size) => sum + size) }
      : {}),
  };
}

/** Two rows that could both answer one request. */
const collide = (a: RouteRow | PageRow, b: RouteRow | PageRow): boolean =>
  a.verb === b.verb &&
  // The router tells no two parameter names apart.
  a.path.replace(/:[^:/]+:/g, '::') === b.path.replace(/:[^:/]+:/g, '::') &&
  a.options.version === b.options.version;

function planOperation(
  host: ModuleHost,
  row: RouteRow,
  app: AppFacts,
): PlannedRow {
  const { module, operation: method, verb, options } = row;
  let operation: ModuleOperation | undefined;
  try {
    operation = host.operation(module, method);
  } catch {
    refuse(
      row,
      `${module.name} is not mounted in the host. Add it to createHost({ modules })`,
    );
  }
  if (operation === undefined) {
    return refuse(
      row,
      `'${method}' is not an access point. Put @AccessPoint on it, or name a method that has it`,
    );
  }
  if (verb === 'GET' && operation.effect !== 'read') {
    refuse(
      row,
      `the operation's effect is '${operation.effect}', and a GET may only read. Use ${
        operation.effect === 'remove' ? 'DELETE or POST' : 'POST, PUT or PATCH'
      }`,
    );
  }
  if (options.show !== undefined && operation.output.kind !== 'file') {
    refuse(
      row,
      `\`show\` is for an operation that returns a file, and this one returns '${operation.output.kind}'. Remove it`,
    );
  }
  return { row, operation, ...inputsOf(row, operation, app) };
}

/**
 * Check every row and derive its inputs.
 *
 * @throws {RapidError} RAPID_CONFIG naming the first row that cannot work.
 */
export function planRows(
  host: ModuleHost,
  rows: readonly (RouteRow | PageRow)[],
  app: AppFacts,
): (PlannedRow | PageRow)[] {
  return rows.map((row, index) => {
    const planned = isPageRow(row) ? row : planOperation(host, row, app);
    const twin = rows.slice(0, index).find((other) => collide(other, row));
    if (twin !== undefined) {
      refuse(
        row,
        `${
          labelOf(twin)
        } already answers this verb and path. Change one path, or give one a \`version\``,
      );
    }
    return planned;
  });
}
