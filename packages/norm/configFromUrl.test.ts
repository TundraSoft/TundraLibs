/**
 * @fileoverview Tests for {@link configFromUrl}: scheme → dialect and
 * fields, percent-decoding, the conflict rule, rejected URL parts, the
 * sqlite folder rule, and that no error ever carries a secret.
 * @module
 */

import { describe, it } from '@tundralibs/compat/test';
import * as asserts from '@std/asserts';
import { NormError } from './errors/mod.ts';
import { configFromUrl } from './configFromUrl.ts';

const SECRET = 'S3cr3t-pw';

/** The `database` config built for `url`. */
function db(url: string, extras?: Record<string, unknown>): unknown {
  return configFromUrl('app', url, extras ? { database: extras } : undefined)
    .database;
}

/** Assert `fn` throws `INVALID_ENGINE_CONFIG` naming `field`, with no
 * trace of {@link SECRET} anywhere on the error. */
function rejects(fn: () => unknown, field: string, text?: string): void {
  const err = asserts.assertThrows(fn, NormError) as NormError;
  asserts.assertEquals(err.code, 'INVALID_ENGINE_CONFIG');
  asserts.assertEquals((err.context as { field?: string }).field, field);
  if (text !== undefined) asserts.assertStringIncludes(err.message, text);
  const seen = `${err.message} ${err.stack} ${JSON.stringify(err.context)} ${
    String(err.cause)
  }`;
  asserts.assertEquals(seen.includes(SECRET), false, seen);
}

describe('norm.configFromUrl', () => {
  it('maps every scheme to its dialect and fields', () => {
    const cases: Array<[string, unknown]> = [
      [
        `postgres://u:${SECRET}@Db.Example:6432/main`,
        {
          dialect: 'postgres',
          host: 'db.example',
          port: 6432,
          username: 'u',
          password: SECRET,
          database: 'main',
        },
      ],
      [
        'postgresql://u@h/main',
        { dialect: 'postgres', host: 'h', username: 'u', database: 'main' },
      ],
      [
        'mysql://u:p@h:3307/main',
        {
          dialect: 'maria',
          host: 'h',
          port: 3307,
          username: 'u',
          password: 'p',
          database: 'main',
        },
      ],
      ['mariadb://h', { dialect: 'maria', host: 'h' }],
      [
        'neon://u:p@ep-x.neon.tech/main',
        {
          dialect: 'neon',
          host: 'ep-x.neon.tech',
          username: 'u',
          password: 'p',
          database: 'main',
        },
      ],
      [
        'libsql://db-org.turso.io',
        { dialect: 'turso', url: 'libsql://db-org.turso.io' },
      ],
      [
        'mongodb://u:p@h1:27017,h2:27017/main?replicaSet=rs',
        {
          dialect: 'mongo',
          uri: 'mongodb://u:p@h1:27017,h2:27017/main?replicaSet=rs',
          database: 'main',
        },
      ],
      [
        'mongodb+srv://u:p@cluster0.example.net/?retryWrites=true',
        {
          dialect: 'mongo',
          uri: 'mongodb+srv://u:p@cluster0.example.net/?retryWrites=true',
        },
      ],
      [
        'd1://AcCt/0000-db',
        { dialect: 'd1', accountId: 'AcCt', databaseId: '0000-db' },
      ],
      ['sqlite:///var/lib/store/app', {
        dialect: 'sqlite',
        path: '/var/lib/store',
      }],
      ['sqlite://./store/APP', { dialect: 'sqlite', path: './store' }],
      ['sqlite:///app', { dialect: 'sqlite', path: '/' }],
      ['sqlite://:memory:', { dialect: 'sqlite', path: ':memory:' }],
      ['POSTGRES://h/x', { dialect: 'postgres', host: 'h', database: 'x' }],
    ];
    for (const [url, expected] of cases) {
      asserts.assertEquals(db(url), expected, url);
    }
  });

  it('percent-decodes credentials and the database, and unbrackets IPv6', () => {
    asserts.assertEquals(
      db('postgres://us%40er:p%3Aw%2Fd%25@[::1]:5432/my%20db'),
      {
        dialect: 'postgres',
        host: '::1',
        port: 5432,
        username: 'us@er',
        password: 'p:w/d%',
        database: 'my db',
      },
    );
    asserts.assertEquals(db('mongodb://h/my%20db'), {
      dialect: 'mongo',
      uri: 'mongodb://h/my%20db',
      database: 'my db',
    });
    rejects(() => db(`postgres://u:${SECRET}%zz@h/x`), 'password');
  });

  it('postgres sslmode: disable turns TLS off, any other value on', () => {
    asserts.assertEquals(
      (db('postgres://h/x?sslmode=disable') as { ssl: boolean }).ssl,
      false,
    );
    asserts.assertEquals(
      (db('postgres://h/x?sslmode=verify-full') as { ssl: boolean }).ssl,
      true,
    );
    asserts.assertEquals('ssl' in (db('postgres://h/x') as object), false);
  });

  it('keeps options the URL cannot carry, and the rest of the config', () => {
    const cfg = configFromUrl('app', 'postgres://h/x', {
      secret: 'k',
      database: { pool: { max: 3 }, ssl: { enforce: true } },
    });
    asserts.assertEquals(cfg, {
      name: 'app',
      secret: 'k',
      database: {
        dialect: 'postgres',
        host: 'h',
        database: 'x',
        pool: { max: 3 },
        ssl: { enforce: true },
      },
    });
  });

  it('a bare d1:// carries nothing, so a Workers binding names the database', () => {
    const binding = { prepare: () => {} };
    asserts.assertEquals(db('d1://', { binding }), { dialect: 'd1', binding });
  });

  it('rejects every identity field, and dialect, in options.database', () => {
    const cases: Array<[string, string[]]> = [
      [
        `postgres://u:${SECRET}@h/x`,
        ['dialect', 'host', 'port', 'username', 'password', 'database'],
      ],
      ['mongodb://h/x', ['uri', 'replicaSet', 'authSource']],
      ['neon://h/x', ['connectionString']],
      ['libsql://h', ['url']],
      ['d1://a/b', ['accountId', 'databaseId']],
      ['sqlite://:memory:', ['path']],
    ];
    for (const [url, fields] of cases) {
      for (const field of fields) {
        rejects(() => db(url, { [field]: SECRET }), field, `'${field}'`);
      }
    }
  });

  it('rejects ssl alongside sslmode', () => {
    rejects(
      () => db(`postgres://u:${SECRET}@h/x?sslmode=require`, { ssl: false }),
      'ssl',
      'sslmode',
    );
    // Without sslmode, ssl is an addition, not a contradiction.
    asserts.assertEquals(
      (db('postgres://h/x', { ssl: true }) as { ssl: boolean }).ssl,
      true,
    );
  });

  it('rejects name in options and a blank name', () => {
    rejects(
      () => configFromUrl('app', 'postgres://h/x', { name: 'other' }),
      'name',
    );
    rejects(() => configFromUrl('  ', 'postgres://h/x'), 'name');
  });

  it('rejects unknown and repeated query parameters', () => {
    rejects(
      () => db(`postgres://u:${SECRET}@h/x?sslmode=require&connect_timeout=5`),
      'connect_timeout',
      "'connect_timeout'",
    );
    rejects(
      () => db(`postgres://u:${SECRET}@h/x?sslmode=disable&sslmode=require`),
      'sslmode',
      'repeated',
    );
    for (const url of ['mysql://h/x?ssl=true', 'neon://h/x?sslmode=require']) {
      rejects(() => db(url), url.slice(url.indexOf('?') + 1).split('=')[0]!);
    }
  });

  it('rejects URL parts the scheme does not use', () => {
    const cases: Array<[string, string]> = [
      [`postgres://u:${SECRET}@h/x/y`, 'path'],
      [`postgres://u:${SECRET}@h/x#frag`, 'url'],
      [`neon://u:${SECRET}@h:5432/x`, 'port'],
      [`libsql://u:${SECRET}@h`, 'username'],
      ['libsql://h/x', 'path'],
      [`d1://u:${SECRET}@a/b`, 'username'],
      ['d1://a:1/b', 'port'],
    ];
    for (const [url, field] of cases) rejects(() => db(url), field);
  });

  it('rejects a missing, malformed or unknown-scheme URL', () => {
    rejects(() => db(undefined as unknown as string), 'url', 'required');
    rejects(() => db(`u:${SECRET}@h/x`), 'url', '<scheme>://');
    rejects(() => db(`redis://u:${SECRET}@h`), 'url', "'redis://'");
    rejects(() => db(`postgres://u:${SECRET}@h:99999/x`), 'url', 'not a valid');
  });

  it('sqlite: the last segment must be the instance name', () => {
    rejects(() => db('sqlite:///var/lib/other'), 'path', "'app'");
    rejects(() => db('sqlite:///var/lib/app/'), 'path');
    rejects(() => db('sqlite://app'), 'path', 'sqlite://:memory:');
  });
});
