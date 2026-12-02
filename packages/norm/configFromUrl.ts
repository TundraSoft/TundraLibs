/**
 * @fileoverview `configFromUrl` — turns `new Norm(name, url, options)` into
 * the {@link NormConfig} `new Norm(cfg)` takes. The URL scheme names a
 * dialect, which still goes through the engine registry, so no engine is
 * imported here. Errors name the offending field, never its value.
 *
 * @module
 */

import { NormError } from './errors/mod.ts';
import type { NormDialect } from './engines/mod.ts';
import type { NormConfig } from './Norm.ts';

/** URL scheme → dialect. */
const SCHEME_DIALECTS: Readonly<Record<string, NormDialect>> = {
  postgres: 'postgres',
  postgresql: 'postgres',
  mysql: 'maria',
  mariadb: 'maria',
  neon: 'neon',
  libsql: 'turso',
  mongodb: 'mongo',
  'mongodb+srv': 'mongo',
  d1: 'd1',
  sqlite: 'sqlite',
};

/** Fields the URL carries for every scheme; `options.database` may not
 * repeat them. */
const URL_FIELDS: readonly string[] = [
  'dialect',
  'host',
  'port',
  'username',
  'password',
  'database',
];

/** Each dialect's own identity fields, which the URL also replaces. */
const DIALECT_URL_FIELDS: Readonly<
  Partial<Record<NormDialect, readonly string[]>>
> = {
  mongo: ['uri', 'replicaSet', 'authSource'],
  neon: ['connectionString'],
  turso: ['url'],
  d1: ['accountId', 'databaseId'],
  sqlite: ['path'],
};

const SCHEME_PATTERN = /^([a-z][a-z0-9+.-]*):\/\//i;

type Fields = Record<string, unknown>;

/**
 * Build the `new Norm(cfg)` config for `new Norm(name, url, options)`.
 *
 * @param name - The instance name; required, and not allowed in `options`.
 * @param url - The connection URL; its scheme picks the dialect.
 * @param options - The rest of {@link NormConfig}; `options.database` holds
 *   only engine options the URL cannot carry.
 * @returns The equivalent config, `database.dialect` set from the scheme.
 * @throws {NormError} `INVALID_ENGINE_CONFIG` for a blank name, a missing,
 *   malformed or unknown-scheme URL, a URL part or query parameter the
 *   scheme does not use, or an option that repeats or contradicts the URL.
 *   `context.field` names the field; the message never holds a value.
 */
export function configFromUrl(
  name: string,
  url: string,
  options: Fields = {},
): NormConfig {
  if (typeof name !== 'string' || name.trim() === '') {
    throw configError(`the instance name is required`, 'name');
  }
  if (Object.hasOwn(options, 'name')) {
    throw configError(
      `'name' is the first argument; remove it from options`,
      'name',
    );
  }
  const extras = (options.database ?? {}) as Fields;
  return {
    ...options,
    name,
    database: { ...extras, ...parse(name.trim(), url, extras) },
  } as NormConfig;
}

/** The URL's `database` fields, `dialect` included. */
function parse(name: string, url: string, extras: Fields): Fields {
  if (typeof url !== 'string' || url === '') {
    throw configError(`a connection URL is required`, 'url');
  }
  const scheme = SCHEME_PATTERN.exec(url)?.[1]?.toLowerCase();
  if (scheme === undefined) {
    throw configError(`the connection URL has no '<scheme>://'`, 'url');
  }
  const dialect = SCHEME_DIALECTS[scheme];
  if (dialect === undefined) {
    throw configError(
      `unknown URL scheme '${scheme}://' — expected one of ` +
        Object.keys(SCHEME_DIALECTS).map((s) => `${s}://`).join(', '),
      'url',
    );
  }
  for (const field of [...URL_FIELDS, ...DIALECT_URL_FIELDS[dialect] ?? []]) {
    if (Object.hasOwn(extras, field)) {
      throw configError(
        `the URL carries '${field}'; remove it from options.database`,
        field,
      );
    }
  }
  const rest = url.slice(scheme.length + 3);
  if (dialect === 'sqlite') return { dialect, path: sqlitePath(name, rest) };
  if (dialect === 'mongo') {
    // The official driver parses multi-host and srv URIs, which WHATWG
    // `URL` rejects; norm only reads the database name off the path.
    const path = /^[^/?#]*\/([^?#]*)/.exec(rest)?.[1];
    return {
      dialect,
      uri: url,
      ...optional('database', decode(path, 'database')),
    };
  }
  return { dialect, ...urlFields(dialect, scheme, url, extras) };
}

/** `sqlite://<parent>/<name>` or `sqlite://:memory:`, read verbatim. */
function sqlitePath(name: string, rest: string): string {
  if (rest === ':memory:') return rest;
  const at = rest.lastIndexOf('/');
  if (at === -1) {
    throw configError(
      `a sqlite URL is 'sqlite://<parent folder>/<name>' or ` +
        `'sqlite://:memory:'`,
      'path',
    );
  }
  // The engine keeps main.db in `<parent>/<name lowercased>`, so the last
  // segment must BE that folder.
  if (rest.slice(at + 1).toLowerCase() !== name.toLowerCase()) {
    throw configError(
      `the sqlite URL must end in the instance name '${name}': the engine ` +
        `stores main.db in a folder named after it`,
      'path',
    );
  }
  return at === 0 ? '/' : rest.slice(0, at);
}

/** Fields of a WHATWG-parseable URL, rejecting every part the scheme
 * does not use. */
function urlFields(
  dialect: NormDialect,
  scheme: string,
  url: string,
  extras: Fields,
): Fields {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    // No `cause`: the parser's own message quotes the URL, password and all.
    throw configError(`the connection URL is not a valid URL`, 'url');
  }
  const unused = (part: string, field: string): NormError =>
    configError(`a '${scheme}://' URL cannot carry ${part}`, field);
  if (u.hash !== '') throw unused('a fragment', 'url');
  const allowed = dialect === 'postgres' ? ['sslmode'] : [];
  for (const key of new Set(u.searchParams.keys())) {
    if (!allowed.includes(key)) {
      throw unused(`the query parameter '${key}'`, key);
    }
    if (u.searchParams.getAll(key).length > 1) {
      throw configError(`the query parameter '${key}' is repeated`, key);
    }
  }
  const host = u.hostname.replace(/^\[(.*)\]$/, '$1');
  const segments = u.pathname.split('/').slice(1);
  if (segments.length > 1) throw unused('more than one path segment', 'path');
  const database = decode(segments[0], 'database');
  const credentials = u.username !== '' || u.password !== '';

  switch (dialect) {
    case 'turso':
      if (credentials) throw unused('credentials', 'username');
      if (database !== undefined) throw unused('a path', 'path');
      return { url };
    case 'd1':
      if (credentials) throw unused('credentials', 'username');
      if (u.port !== '') throw unused('a port', 'port');
      return {
        ...optional('accountId', host),
        ...optional('databaseId', database),
      };
    case 'neon':
      if (u.port !== '') throw unused('a port', 'port');
  }
  const fields: Fields = {
    ...optional('host', host.toLowerCase()),
    ...optional('port', u.port === '' ? undefined : Number(u.port)),
    ...optional('username', decode(u.username, 'username')),
    ...optional('password', decode(u.password, 'password')),
    ...optional('database', database),
  };
  const sslmode = u.searchParams.get('sslmode');
  if (sslmode !== null) {
    if (Object.hasOwn(extras, 'ssl')) {
      throw configError(
        `'ssl' in options.database contradicts the URL's sslmode; keep one`,
        'ssl',
      );
    }
    fields.ssl = sslmode !== 'disable';
  }
  return fields;
}

/** Percent-decode one URL part; `undefined` when empty. */
function decode(part: string | undefined, field: string): string | undefined {
  if (part === undefined || part === '') return undefined;
  try {
    return decodeURIComponent(part);
  } catch {
    throw configError(`the URL's ${field} has a malformed %-escape`, field);
  }
}

/** `{ [key]: value }`, or nothing when `value` is unset — so an absent URL
 * part leaves the engine's own default in force. */
function optional(key: string, value: unknown): Fields {
  return value === undefined || value === '' ? {} : { [key]: value };
}

function configError(message: string, field: string): NormError {
  return new NormError(`new Norm(name, url): ${message}.`, {
    code: 'INVALID_ENGINE_CONFIG',
    field,
  });
}
