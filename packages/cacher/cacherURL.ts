/**
 * @fileoverview Reads a cache URL for `Cacher.create(name, url, options)`:
 * the scheme picks the engine, the rest becomes engine options. Internal;
 * not exported.
 *
 * Errors name the offending field or URL part, never its value: a URL
 * carries credentials, and the runtime's own URL parse error quotes it.
 *
 * @module
 */
import { CacherEngineError, CacherError } from './errors/mod.ts';

/** Engine each built-in scheme selects. */
const BUILTIN_SCHEMES: Readonly<Record<string, string>> = {
  redis: 'REDIS',
  rediss: 'REDIS',
  memcached: 'MEMCACHED',
  memory: 'MEMORY',
  kv: 'WORKERS_KV',
};

/** Fields the URL carries, so the options may not set them. */
const URL_FIELDS = ['host', 'port', 'username', 'password', 'db', 'database'];

/** Workers KV option keys the URL carries, or that belong to the other form. */
const KV_BINDING_FIELDS = [
  'http',
  'accountId',
  'namespaceId',
  'apiToken',
  'baseURL',
];
const KV_HTTP_FIELDS = ['http', 'accountId', 'namespaceId', 'binding'];

/**
 * Parses `url` and picks the engine its scheme names: a built-in scheme, or
 * a registered engine whose name is the scheme upper-cased.
 *
 * @param url - The cache URL.
 * @param isRegistered - Whether an engine name is registered.
 * @returns The engine name and the parsed URL.
 * @throws {@link CacherError} if `url` does not parse or no engine answers
 *   to its scheme.
 */
export function resolveCacherURL(
  url: string,
  isRegistered: (engine: string) => boolean,
): { engine: string; url: URL } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // Not chained as `cause`: the parser's message quotes the URL.
    throw new CacherError('Cache URL is not a valid URL', {
      operation: 'create',
      context: 'Manager',
    });
  }
  const scheme = parsed.protocol.slice(0, -1);
  const engine = BUILTIN_SCHEMES[scheme] ?? scheme.toUpperCase();
  if (BUILTIN_SCHEMES[scheme] === undefined && !isRegistered(engine)) {
    throw new CacherError(
      `No cache engine answers to the URL scheme "${scheme}"`,
      { operation: 'create', scheme, context: 'Manager' },
    );
  }
  return { engine, url: parsed };
}

/**
 * Builds the options `engine` is constructed with from the URL and the
 * caller's options, rejecting any option the URL carries or contradicts.
 *
 * @param name - The cacher name, for error context.
 * @param engine - The engine {@link resolveCacherURL} picked.
 * @param url - The parsed URL.
 * @param options - The caller's options.
 * @returns The engine options.
 * @throws {@link CacherEngineError} `CONFIG_INVALID` naming the option or URL
 *   part at fault, or `CONFIG_MISSING` when the URL lacks a host or a Workers
 *   KV HTTP URL comes without an `apiToken`.
 */
export function cacherURLOptions(
  name: string,
  engine: string,
  url: URL,
  options: Record<string, unknown>,
): Record<string, unknown> {
  const fail = (
    code: 'CONFIG_INVALID' | 'CONFIG_MISSING',
    configKey: string,
    reason: string,
  ) => new CacherEngineError(code, { name, engine, configKey, reason });
  const reject = (keys: string[]) => {
    for (const key of keys) {
      if (options[key] !== undefined) {
        throw fail(
          'CONFIG_INVALID',
          key,
          'the URL sets it; remove it from options',
        );
      }
    }
  };
  const scheme = url.protocol.slice(0, -1);
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const segments = url.pathname === '' || url.pathname === '/'
    ? []
    : url.pathname.slice(1).split('/');
  const decode = (raw: string, field: string): string => {
    try {
      return decodeURIComponent(raw);
    } catch {
      throw fail('CONFIG_INVALID', field, 'bad percent-encoding in the URL');
    }
  };
  const noCredentials = () => {
    if (url.username !== '' || url.password !== '') {
      throw fail('CONFIG_INVALID', 'url', `${scheme}:// takes no credentials`);
    }
  };
  const needHost = () => {
    if (host === '') throw fail('CONFIG_MISSING', 'host', 'the URL has none');
  };
  const server = (): Record<string, unknown> => ({
    host,
    ...(url.port === '' ? {} : { port: Number(url.port) }),
  });

  reject(URL_FIELDS);
  if (url.search !== '') {
    const param = [...url.searchParams.keys()][0] ?? '';
    throw fail('CONFIG_INVALID', 'url', `unknown query parameter "${param}"`);
  }
  if (url.hash !== '') {
    throw fail('CONFIG_INVALID', 'url', 'takes no #fragment');
  }

  switch (scheme) {
    case 'redis':
    case 'rediss': {
      needHost();
      const out = { ...options, ...server() };
      const username = decode(url.username, 'username');
      const password = decode(url.password, 'password');
      // An empty username with a password is password-only AUTH: the engine
      // takes `username: ''` as "none".
      if (username !== '' || password !== '') {
        out.username = username;
        if (password !== '') out.password = password;
      }
      if (segments.length > 0) {
        if (segments.length > 1 || !/^\d+$/.test(segments[0]!)) {
          throw fail(
            'CONFIG_INVALID',
            'db',
            'the URL path must be /N, a database number',
          );
        }
        out.db = Number(segments[0]);
      }
      const ssl = options.ssl;
      if (scheme === 'rediss') {
        if (ssl === false) {
          throw fail('CONFIG_INVALID', 'ssl', 'rediss:// turns TLS on');
        }
        out.ssl = ssl ?? true;
      } else if (ssl !== undefined && ssl !== false) {
        throw fail(
          'CONFIG_INVALID',
          'ssl',
          'redis:// is plaintext; use rediss:// for TLS',
        );
      }
      return out;
    }
    case 'memcached':
      needHost();
      noCredentials();
      if (segments.length > 0) {
        throw fail('CONFIG_INVALID', 'url', 'memcached:// takes no path');
      }
      return { ...options, ...server() };
    case 'memory':
      if (url.host !== '' || url.pathname !== '/') {
        throw fail(
          'CONFIG_INVALID',
          'url',
          'memory:// takes nothing after memory:///',
        );
      }
      return { ...options };
    case 'kv': {
      noCredentials();
      if (url.port !== '') {
        throw fail('CONFIG_INVALID', 'url', 'kv:// takes no port');
      }
      if (host === '') {
        if (segments.length > 0) {
          throw fail('CONFIG_INVALID', 'url', 'kv:/// takes no path');
        }
        reject(KV_BINDING_FIELDS);
        return { ...options };
      }
      if (segments.length !== 1) {
        throw fail(
          'CONFIG_INVALID',
          'url',
          'kv:// takes kv://<accountId>/<namespaceId>',
        );
      }
      reject(KV_HTTP_FIELDS);
      const { apiToken, baseURL, ...rest } = options;
      if (apiToken === undefined) {
        throw fail(
          'CONFIG_MISSING',
          'apiToken',
          'kv://<accountId>/<namespaceId> needs it',
        );
      }
      return {
        ...rest,
        http: {
          accountId: host,
          namespaceId: segments[0],
          apiToken,
          ...(baseURL === undefined ? {} : { baseURL }),
        },
      };
    }
    default: {
      // A registered engine: hand over what the URL has.
      if (segments.length > 1) {
        throw fail('CONFIG_INVALID', 'url', 'the URL path must be one segment');
      }
      const username = decode(url.username, 'username');
      const password = decode(url.password, 'password');
      return {
        ...options,
        ...(host === '' ? {} : { host }),
        ...(url.port === '' ? {} : { port: Number(url.port) }),
        ...(username === '' ? {} : { username }),
        ...(password === '' ? {} : { password }),
        ...(segments.length === 0
          ? {}
          : { database: decode(segments[0]!, 'database') }),
      };
    }
  }
}
