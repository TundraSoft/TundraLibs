import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { cacherURLOptions, resolveCacherURL } from './cacherURL.ts';
import { CacherEngineError, CacherError } from './errors/mod.ts';

const SECRET = 's3cr3t-value';
const BINDING = { get() {}, put() {}, delete() {} };

/** Resolves `url` as `Cacher.create` does, with `CUSTOM` registered. */
function build(url: string, options: Record<string, unknown> = {}) {
  const resolved = resolveCacherURL(url, (e) => e === 'CUSTOM');
  return {
    engine: resolved.engine,
    options: cacherURLOptions('c', resolved.engine, resolved.url, options),
  };
}

/** The error `fn` throws, asserting it is a `CONFIG_*` naming `configKey`. */
function configError(
  fn: () => unknown,
  code: 'CONFIG_INVALID' | 'CONFIG_MISSING',
  configKey: string,
): CacherEngineError {
  const e = asserts.assertThrows(fn, CacherEngineError);
  asserts.assertEquals(e.code, code);
  asserts.assertEquals(e.context.configKey, configKey);
  return e;
}

describe('cacher.cacherURL', () => {
  it('maps every scheme to its engine and options', () => {
    const cases: [string, Record<string, unknown>, string, unknown][] = [
      ['redis://h', {}, 'REDIS', { host: 'h' }],
      ['redis://h:6380/', { defaultExpiry: 9 }, 'REDIS', {
        defaultExpiry: 9,
        host: 'h',
        port: 6380,
      }],
      ['rediss://u:p@Cache.Example:6380/2', {}, 'REDIS', {
        host: 'Cache.Example',
        port: 6380,
        username: 'u',
        password: 'p',
        db: 2,
        ssl: true,
      }],
      ['memcached://h:11211', {}, 'MEMCACHED', { host: 'h', port: 11211 }],
      ['memory:///', { defaultExpiry: 9 }, 'MEMORY', { defaultExpiry: 9 }],
      ['kv:///', { binding: BINDING }, 'WORKERS_KV', { binding: BINDING }],
      ['kv://acc/ns', { apiToken: 't', defaultExpiry: 60 }, 'WORKERS_KV', {
        defaultExpiry: 60,
        http: { accountId: 'acc', namespaceId: 'ns', apiToken: 't' },
      }],
      ['kv://acc/ns', { apiToken: 't', baseURL: 'https://x' }, 'WORKERS_KV', {
        http: {
          accountId: 'acc',
          namespaceId: 'ns',
          apiToken: 't',
          baseURL: 'https://x',
        },
      }],
      ['custom://u:p@h:1/d%20b', {}, 'CUSTOM', {
        host: 'h',
        port: 1,
        username: 'u',
        password: 'p',
        database: 'd b',
      }],
      ['custom:///', { defaultExpiry: 9 }, 'CUSTOM', { defaultExpiry: 9 }],
    ];
    for (const [url, options, engine, expected] of cases) {
      const got = build(url, options);
      asserts.assertEquals(got.engine, engine, url);
      asserts.assertEquals(got.options, expected, url);
    }
  });

  it('keeps TLS options under rediss:// and accepts ssl: false under redis://', () => {
    const ssl = { ca: 'pem' };
    asserts.assertEquals(build('rediss://h', { ssl }).options.ssl, ssl);
    asserts.assertEquals(build('redis://h', { ssl: false }).options.ssl, false);
  });

  it('decodes percent-encoded credentials and strips IPv6 brackets', () => {
    asserts.assertEquals(
      build('redis://us%3Aer:p%40ss%2F%23@[::1]:6379').options,
      { host: '::1', port: 6379, username: 'us:er', password: 'p@ss/#' },
    );
    asserts.assertEquals(
      build('memcached://[fe80::1]').options,
      { host: 'fe80::1' },
    );
  });

  it('passes an empty Redis username for password-only AUTH', () => {
    asserts.assertEquals(
      build('redis://:pw@h').options,
      { host: 'h', username: '', password: 'pw' },
    );
  });

  it('rejects a Redis path that is not one database number', () => {
    for (const path of ['/1.5', '/x', '/-1', '/1/2', '/0/']) {
      configError(() => build(`redis://h${path}`), 'CONFIG_INVALID', 'db');
    }
  });

  it('rejects anything after memory:///', () => {
    for (const url of ['memory://x', 'memory:///a', 'memory://']) {
      configError(() => build(url), 'CONFIG_INVALID', 'url');
    }
  });

  it('rejects an option the URL carries, naming it', () => {
    const urls = ['redis://h', 'memcached://h', 'memory:///', 'custom://h'];
    for (const url of urls) {
      for (
        const key of ['host', 'port', 'username', 'password', 'db', 'database']
      ) {
        configError(() => build(url, { [key]: 1 }), 'CONFIG_INVALID', key);
      }
    }
    // An explicit undefined is the same as leaving the key out.
    asserts.assertEquals(build('redis://h', { host: undefined }).options, {
      host: 'h',
    });
  });

  it('rejects options that contradict the URL', () => {
    const cases: [string, Record<string, unknown>, string][] = [
      ['rediss://h', { ssl: false }, 'ssl'],
      ['redis://h', { ssl: true }, 'ssl'],
      ['redis://h', { ssl: { ca: 'pem' } }, 'ssl'],
      ['kv:///', { binding: BINDING, http: {} }, 'http'],
      ['kv:///', { binding: BINDING, apiToken: 't' }, 'apiToken'],
      ['kv:///', { binding: BINDING, baseURL: 'https://x' }, 'baseURL'],
      ['kv:///', { binding: BINDING, accountId: 'a' }, 'accountId'],
      ['kv://a/n', { apiToken: 't', binding: BINDING }, 'binding'],
      ['kv://a/n', { apiToken: 't', http: {} }, 'http'],
      ['kv://a/n', { apiToken: 't', namespaceId: 'x' }, 'namespaceId'],
    ];
    for (const [url, options, key] of cases) {
      configError(() => build(url, options), 'CONFIG_INVALID', key);
    }
  });

  it('rejects URL parts the scheme does not use', () => {
    const cases: [string, string][] = [
      ['redis://h?timeout=1', 'url'],
      ['memory:///?x=1', 'url'],
      ['redis://h#frag', 'url'],
      ['memcached://u:p@h', 'url'],
      ['memcached://h/x', 'url'],
      ['kv://u:p@a/n', 'url'],
      ['kv://a:1/n', 'url'],
      ['kv:///x', 'url'],
      ['kv://a', 'url'],
      ['kv://a/', 'url'],
      ['kv://a/n/x', 'url'],
      ['custom://h/a/b', 'url'],
      ['redis://u:%E0%A4%A@h', 'password'],
      ['custom://h/%E0%A4%A', 'database'],
    ];
    for (const [url, key] of cases) {
      configError(() => build(url), 'CONFIG_INVALID', key);
    }
    const e = configError(
      () => build('redis://h?timeout=1&a=2'),
      'CONFIG_INVALID',
      'url',
    );
    asserts.assertStringIncludes(e.message, '"timeout"');
  });

  it('requires a host for Redis and Memcached and an apiToken for KV over HTTP', () => {
    configError(() => build('redis:///0'), 'CONFIG_MISSING', 'host');
    configError(() => build('memcached://'), 'CONFIG_MISSING', 'host');
    configError(() => build('kv://a/n'), 'CONFIG_MISSING', 'apiToken');
  });

  it('rejects an unknown scheme and a URL that does not parse', () => {
    asserts.assertThrows(
      () => build('mongodb://h'),
      CacherError,
      'No cache engine answers to the URL scheme "mongodb"',
    );
    // A registered name that is not a valid scheme cannot be reached by URL.
    asserts.assertThrows(
      () => resolveCacherURL('my_engine://h', () => true),
      CacherError,
      'Cache URL is not a valid URL',
    );
  });

  it('never puts a secret in an error message or its JSON', () => {
    const failures: (() => unknown)[] = [
      () => build(`redis://u:${SECRET}@h:99999`),
      () => build(`redis://u:${SECRET}@h/x`),
      () => build(`redis://u:${SECRET}@h?k=${SECRET}`),
      () => build(`rediss://u:${SECRET}@h`, { ssl: false }),
      () => build('redis://h', { password: SECRET }),
      () => build(`memcached://u:${SECRET}@h`),
      () => build(`kv://a/n`, { apiToken: SECRET, binding: BINDING }),
      () => build(`unknown://u:${SECRET}@h`),
    ];
    for (const fn of failures) {
      const e = asserts.assertThrows(fn, CacherError);
      asserts.assertFalse(e.message.includes(SECRET), e.message);
      asserts.assertFalse(JSON.stringify(e.toJSON()).includes(SECRET));
      asserts.assertEquals(e.cause, undefined);
    }
  });
});
