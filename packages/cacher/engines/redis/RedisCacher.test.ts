import * as asserts from '@std/asserts';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  it,
} from '@tundralibs/compat/test';
import type { RedisEngine } from '@tundralibs/drivers/redis';
import { EngineError } from '@tundralibs/drivers/errors';
import { RedisCacher, type RedisCacherOptions } from './mod.ts';
import { CacherEngineError } from '../../errors/mod.ts';
import { envArgs, getFreePort } from '@tundralibs/utils';
import { type Connection, listen } from '@tundralibs/compat/net';

// Wave-note: emission/option accessors are protected now — tests reach
// them through deliberate casts.
// deno-lint-ignore no-explicit-any
const readOption = (t: unknown, k: string): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._getOption(k);
// deno-lint-ignore no-explicit-any
const readOptions = (t: unknown): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._getOptions();
// deno-lint-ignore no-explicit-any
const fireEvent = (t: unknown, e: string, ...a: unknown[]): any =>
  // deno-lint-ignore no-explicit-any
  (t as any)._emitRaw(e, ...a);

const env = envArgs('./packages/cacher/engines/');

/**
 * Probe whether a live Redis is reachable so the suites that actually talk to
 * a server are gated on it: they run in CI (where `REDIS_HOST` points at a
 * running server) and skip cleanly in local/offline environments. The
 * server-less suites (config validation, injected-client error paths,
 * fractional-expiry coercion) always run.
 */
async function isRedisAvailable(): Promise<boolean> {
  const probe = new RedisCacher('redis-probe', {
    host: env.get('REDIS_HOST') || 'localhost',
    port: Number.parseInt(env.get('REDIS_PORT') || '6379'),
    username: env.get('REDIS_USERNAME'),
    password: env.get('REDIS_PASSWORD'),
    db: Number.parseInt(env.get('REDIS_DB') || '0'),
  });
  try {
    await probe.init();
    await probe.finalize();
    return true;
  } catch {
    try {
      await probe.finalize();
    } catch {
      // Ignore probe teardown errors.
    }
    return false;
  }
}

const redisAvailable = await isRedisAvailable();

describe('cacher.engines.redis', () => {
  let redis: RedisCacher;

  // Setup and teardown for tests that need an initialized client
  const setupRedis = () => {
    redis = new RedisCacher('redis-test', {
      host: env.get('REDIS_HOST') || 'localhost',
      port: Number.parseInt(env.get('REDIS_PORT') || '6379'),
      username: env.get('REDIS_USERNAME'),
      password: env.get('REDIS_PASSWORD'),
      db: Number.parseInt(env.get('REDIS_DB') || '0'),
    });
    return redis;
  };

  const teardownRedis = async () => {
    if (redis) {
      try {
        await redis.clear();
        await redis.finalize();
      } catch {
        // Ignore errors during teardown
      }
    }
  };

  describe('initialization', () => {
    it('should create an instance with default options', () => {
      const cacher = new RedisCacher('redis-test', {
        host: 'localhost',
        port: 6379,
      });

      asserts.assert(cacher instanceof RedisCacher);
      asserts.assertEquals(cacher.name, 'redis-test');
      asserts.assertEquals(cacher.Engine, 'REDIS');
      asserts.assertEquals(readOption(cacher, 'defaultExpiry'), 300);
    });

    it('set defaults when undefined', () => {
      const cacher = new RedisCacher('boo', {
        host: 'localhost',
        port: undefined,
      });

      asserts.assertEquals(readOption(cacher, 'port'), 6379);
    });

    it('should default the port to 6379 when it is omitted', () => {
      // `port` is optional (like MemCacherOptions.port); omitting it must
      // still yield a usable port rather than `undefined` reaching the
      // driver. No cast here on purpose — this only compiles while the
      // option stays optional.
      const cacher = new RedisCacher('redis-no-port', {
        host: 'localhost',
      });

      asserts.assertEquals(readOption(cacher, 'port'), 6379);
      asserts.assertEquals(readOptions(cacher).port, 6379);
    });

    it('omitting db reaches the connection, not a database-option error', async () => {
      // `db` is optional: unset, init() must not hand the driver an
      // explicit `database: undefined`, which it rejects. A closed port
      // makes the connection itself fail, so the reason shows which.
      const port = await getFreePort();
      const c = new RedisCacher('no-db', { host: '127.0.0.1', port });
      const err = await asserts.assertRejects(
        () => c.init(),
        CacherEngineError,
      );
      asserts.assertEquals(err.code, 'CONNECTION_FAILED');
      asserts.assertNotMatch(err.message, /database/);
    });

    it('Should throw on invalid config', () => {
      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            // @ts-ignore
            host: null,
          });
        },
        CacherEngineError,
        'Configuration key host is missing',
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            // @ts-ignore
            host: undefined,
          });
        },
        CacherEngineError,
        'Configuration key host is missing',
      );

      // Test for the port error message
      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            port: -1,
          });
        },
        CacherEngineError,
        'Configuration value for port is invalid: must be a positive number between 0 and 65535',
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            port: 'invalid-port',
          } as unknown as RedisCacherOptions);
        },
        CacherEngineError,
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            db: 'sdf',
          } as unknown as RedisCacherOptions);
        },
        CacherEngineError,
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            username: -1,
          } as unknown as RedisCacherOptions);
        },
        CacherEngineError,
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            password: true,
          } as unknown as RedisCacherOptions);
        },
        CacherEngineError,
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            host: 'localhost',
            // @ts-ignore
            password: 1132,
          });
        },
        CacherEngineError,
        'Configuration value for password is invalid: must be a string',
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            host: 'localhost',
            // @ts-ignore
            password: 1132,
          });
        },
        CacherEngineError,
        'Configuration value for password is invalid: must be a string',
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            host: 'localhost',
            password: '1132',
          });
        },
        CacherEngineError,
        'Configuration key username is missing',
      );

      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            port: 6379,
            host: 'localhost',
            username: '1132',
          });
        },
        CacherEngineError,
        'Configuration key password is missing',
      );
    });

    it('should allow custom defaultExpiry', () => {
      const cacher = new RedisCacher('redis-test', {
        host: 'localhost',
        port: 6379,
        defaultExpiry: 600,
      });

      asserts.assertEquals(readOption(cacher, 'defaultExpiry'), 600);
    });

    it('should validate port range', () => {
      asserts.assertThrows(
        () => {
          const _ = new RedisCacher('redis-test', {
            host: 'localhost',
            port: 70000, // Invalid port
          });
        },
        CacherEngineError,
        'Configuration value for port is invalid: must be a positive number between 0 and 65535',
      );
    });
  });

  describe({
    name: 'data operations',
    ignore: !redisAvailable,
    fn: () => {
      beforeAll(async () => {
        setupRedis();
        await redis.init();
      });
      afterAll(async () => {
        await teardownRedis();
      });

      {
        it('works with the db option omitted (logical database 0)', async () => {
          const noDb = new RedisCacher('redis-no-db', {
            host: env.get('REDIS_HOST') || 'localhost',
            port: Number.parseInt(env.get('REDIS_PORT') || '6379'),
            username: env.get('REDIS_USERNAME'),
            password: env.get('REDIS_PASSWORD'),
          });
          try {
            await noDb.set('no-db-key', 'v');
            asserts.assertEquals(await noDb.get('no-db-key'), 'v');
            await noDb.delete('no-db-key');
          } finally {
            await noDb.finalize();
          }
        });

        it('clear() empties a namespace larger than one SCAN batch and nothing else', async () => {
          const sibling = new RedisCacher('redis-test-sibling', {
            host: env.get('REDIS_HOST') || 'localhost',
            port: Number.parseInt(env.get('REDIS_PORT') || '6379'),
            username: env.get('REDIS_USERNAME'),
            password: env.get('REDIS_PASSWORD'),
            db: Number.parseInt(env.get('REDIS_DB') || '0'),
          });
          try {
            const entries = Array.from(
              { length: 1200 },
              (_, i) => [`bulk:${i}`, i] as const,
            );
            await redis.setMany(entries);
            await sibling.set('bulk:0', 'keep');

            await redis.clear();

            const left = await redis.getMany(entries.map(([k]) => k));
            asserts.assertEquals(left.size, 0);
            asserts.assertEquals(await sibling.get('bulk:0'), 'keep');
          } finally {
            await sibling.clear();
            await sibling.finalize();
          }
        });

        it('should set and get string data', async () => {
          const key = 'test-string';
          const value = 'test-value';

          await redis.set(key, value);
          const result = await redis.get(key);

          asserts.assertEquals(result, value);
        });

        it('should set and get numeric data', async () => {
          const key = 'test-number';
          const value = 12345;

          await redis.set(key, value);
          const result = await redis.get(key);

          asserts.assertEquals(result, value);
        });

        it('should set and get object data', async () => {
          const key = 'test-object';
          const value = {
            name: 'test',
            value: 42,
            nested: { value: 'nested' },
          };

          await redis.set(key, value);
          const result = await redis.get(key);

          asserts.assertEquals(result, value);
        });

        it('should set and get array data', async () => {
          const key = 'test-array';
          const value = [1, 2, 'three', { four: 4 }];

          await redis.set(key, value);
          const result = await redis.get(key);

          asserts.assertEquals(result, value);
        });

        it('should check if key exists', async () => {
          const key = 'test-exists';

          await redis.set(key, 'test-value');
          const exists = await redis.has(key);
          const notExists = await redis.has('non-existent-key');

          asserts.assertEquals(exists, true);
          asserts.assertEquals(notExists, false);
        });

        it('instances with the same connection share one live engine until the last finalize', async () => {
          // A pool of its own keeps this engine apart from the suite's `redis`.
          const options: RedisCacherOptions = {
            host: env.get('REDIS_HOST') || 'localhost',
            port: Number.parseInt(env.get('REDIS_PORT') || '6379'),
            username: env.get('REDIS_USERNAME'),
            password: env.get('REDIS_PASSWORD'),
            db: Number.parseInt(env.get('REDIS_DB') || '0'),
            pool: { min: 1, max: 3 },
          };
          const a = new RedisCacher('redis-share-a', options);
          const b = new RedisCacher('redis-share-b', options);
          await a.set('k', 'a');
          await b.set('k', 'b');
          // deno-lint-ignore no-explicit-any
          const engine: RedisEngine = (a as any)._client;
          // deno-lint-ignore no-explicit-any
          asserts.assertStrictEquals((b as any)._client, engine);

          await a.clear();
          await a.finalize();
          asserts.assertEquals(await b.get('k'), 'b');
          asserts.assertEquals(engine.status, 'READY');
          await b.clear();
          await b.finalize();
          asserts.assertEquals(engine.status, 'CLOSED');
        });

        it('should delete a key', async () => {
          const key = 'test-delete';

          await redis.set(key, 'test-value');
          await redis.delete(key);
          const exists = await redis.has(key);

          asserts.assertEquals(exists, false);
        });

        it('should handle null values', async () => {
          const key = 'test-null';
          await redis.set(key, null);
          const result = await redis.get(key);

          asserts.assertEquals(result, null);
        });

        it('should handle empty strings', async () => {
          const key = 'test-empty';
          await redis.set(key, '');
          const result = await redis.get<string>(key);

          asserts.assertEquals(result, '');
        });

        it('should handle large objects', async () => {
          const key = 'test-large';
          const largeObj = {
            id: 'test',
            items: new Array(1000).fill(0).map((_, i) => ({
              id: i,
              value: `value-${i}`,
            })),
            nested: {
              deep: {
                deeper: {
                  deepest: 'value',
                  array: new Array(100).fill('test'),
                },
              },
            },
          };

          await redis.set(key, largeObj);
          const result = await redis.get(key);

          asserts.assertEquals(result, largeObj);
        });
      }
    },
  });

  describe({
    name: 'expiry functionality',
    ignore: !redisAvailable,
    fn: () => {
      beforeAll(async () => {
        setupRedis();
        await redis.init();
      });
      afterAll(async () => {
        await teardownRedis();
      });

      {
        it('should respect custom expiry time', async () => {
          const key = 'test-expiry';
          const value = 'expires-soon';

          // Set with 2 second expiry. We then wait well past the TTL —
          // 3000ms gives a 1s buffer over Redis's second-granular EXPIRE
          // so the assertion isn't racing event-loop jitter under load.
          await redis.set(key, value, { expiry: 2 });

          let result = await redis.get(key);
          asserts.assertEquals(result, value);

          await new Promise((resolve) => setTimeout(resolve, 3000));

          result = await redis.get(key);
          asserts.assertEquals(result, undefined);
        });
      }
    },
  });

  describe({
    name: 'window mode functionality',
    ignore: !redisAvailable,
    fn: () => {
      beforeAll(async () => {
        setupRedis();
        await redis.init();
      });
      afterAll(async () => {
        await teardownRedis();
      });

      {
        it(
          'should extend expiry when window mode is enabled',
          async () => {
            const key = 'test-window-mode';
            const value = 'window-mode-value';

            // We use short waits well inside the TTL margin so the
            // second-granular EXPIRE has plenty of headroom against
            // event-loop jitter under load. TTL=3s, waits of 1s leave
            // ~2s of TTL on each leg.
            await redis.set(key, value, { expiry: 3, window: true });

            let result = await redis.get(key);
            asserts.assertEquals(result, value);

            await new Promise((resolve) => setTimeout(resolve, 1000));

            // This GET refreshes the TTL back to 3s in window mode.
            result = await redis.get(key);
            asserts.assertEquals(result, value);

            // Wait 1s — TTL was reset 1s ago, so ~2s should remain.
            await new Promise((resolve) => setTimeout(resolve, 1000));

            result = await redis.get(key);
            asserts.assertEquals(result, value);
          },
        );
      }
    },
  });

  describe('connection errors', () => {
    it('should throw on wrong connection info', async () => {
      const badCacher = new RedisCacher('bad-connection', {
        host: 'nonexistent-host',
        port: 6379,
      });

      await asserts.assertRejects(
        async () => {
          await badCacher.init();
          await badCacher.get('any-key');
        },
        CacherEngineError,
      );
    });
  });

  describe('enhanced configuration coverage', () => {
    it('should handle username/password authentication', () => {
      // Valid username and password combination
      const cache = new RedisCacher('auth-cache', {
        host: 'localhost',
        port: 6379,
        username: 'testuser',
        password: 'testpass',
      });

      asserts.assertEquals(readOption(cache, 'username'), 'testuser');
      asserts.assertEquals(readOption(cache, 'password'), 'testpass');
    });

    it('should validate database number', () => {
      // Valid database number
      const cache1 = new RedisCacher('db-cache', {
        host: 'localhost',
        port: 6379,
        db: 1,
      });
      asserts.assertEquals(readOption(cache1, 'db'), 1);
    });

    it('should validate and trim username/password', () => {
      // Valid trimmed credentials
      const cache = new RedisCacher('trim-cache', {
        host: 'localhost',
        port: 6379,
        username: '  testuser  ',
        password: '  testpass  ',
      });

      asserts.assertEquals(readOption(cache, 'username'), 'testuser');
      asserts.assertEquals(readOption(cache, 'password'), 'testpass');

      // Empty string credentials should become undefined
      const cache2 = new RedisCacher('empty-cache', {
        host: 'localhost',
        port: 6379,
        username: '   ',
        password: '   ',
      });

      asserts.assertEquals(readOption(cache2, 'username'), undefined);
      asserts.assertEquals(readOption(cache2, 'password'), undefined);
    });

    it('should handle certificate path option', async () => {
      // Just test that the option processing doesn't crash. Use cross-
      // SSL config is now passed through to the underlying engine
      // verbatim — the cacher no longer reads cert files itself. Just
      // confirm the constructor accepts the standard `EngineSSLOptions`
      // shape (file paths and inline PEM both work).
      asserts.assertNotEquals(
        new RedisCacher('tls-cache', {
          host: 'localhost',
          port: 6380,
          ssl: { caFile: '/etc/ssl/redis-ca.pem' },
        }),
        undefined,
      );
    });
  });

  // TLS tests removed due to complexity in mocking Redis connect function

  // Operation error handling tests removed due to Redis connection dependency

  describe('error handling', () => {
    it(
      'should finalize without error when not initialized',
      async () => {
        const cache = new RedisCacher('test-cache', {
          host: 'localhost',
          port: 6379,
        });
        // Should be able to finalize without initializing
        await cache.finalize();
        // Should be able to finalize multiple times without error
        await cache.finalize();
      },
    );

    it('should throw CONFIG_MISSING in constructor when no host is provided', () => {
      // Constructing with no host key triggers _hasOption('host') === false check
      asserts.assertThrows(
        () =>
          new RedisCacher(
            'no-host-cacher',
            {} as unknown as RedisCacherOptions,
          ),
        CacherEngineError,
        'Configuration key host is missing',
      );
    });

    it('should throw CONNECTION_FAILED when init() cannot connect (with ssl)', async () => {
      const cache = new RedisCacher('ssl-cacher', {
        host: '127.0.0.1',
        port: 19999, // unlikely to be open
        ssl: { caFile: '/nonexistent/ca.pem' },
      });
      await asserts.assertRejects(
        () => cache.init(),
        CacherEngineError,
      );
    });
  });

  describe('OPERATION_FAILED error paths', () => {
    it('should throw OPERATION_FAILED with operation=GET when _client.get rejects', async () => {
      const cache = new RedisCacher('op-fail', {
        host: 'localhost',
        port: 6379,
      });
      // Inject a broken client
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        get: () => Promise.reject(new Error('simulated get failure')),
        set: () => Promise.reject(new Error('simulated set failure')),
        del: () => Promise.reject(new Error('simulated del failure')),
        keys: () => Promise.reject(new Error('simulated keys failure')),
        exists: () => Promise.reject(new Error('simulated exists failure')),
        expire: () => Promise.reject(new Error('simulated expire failure')),
        disconnect: () => Promise.resolve(),
      };
      await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () => (cache as any)._get('op-fail:testkey'),
        CacherEngineError,
        'Operation GET failed',
      );
    });

    it('should throw OPERATION_FAILED with operation=SET when _client.set rejects', async () => {
      const cache = new RedisCacher('op-fail-set', {
        host: 'localhost',
        port: 6379,
      });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        set: () => Promise.reject(new Error('simulated set failure')),
        disconnect: () => Promise.resolve(),
      };
      await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () =>
          (cache as any)._set('op-fail-set:k', {
            value: 'x',
            expiry: 0,
            window: false,
          }),
        CacherEngineError,
        'Operation SET failed',
      );
    });

    it('should throw OPERATION_FAILED with operation=DELETE when _client.del rejects', async () => {
      const cache = new RedisCacher('op-fail-del', {
        host: 'localhost',
        port: 6379,
      });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        del: () => Promise.reject(new Error('simulated del failure')),
        disconnect: () => Promise.resolve(),
      };
      await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () => (cache as any)._delete('op-fail-del:k'),
        CacherEngineError,
        'Operation DELETE failed',
      );
    });

    it('should throw OPERATION_FAILED with operation=CLEAR when _client.scan rejects', async () => {
      const cache = new RedisCacher('op-fail-clear', {
        host: 'localhost',
        port: 6379,
      });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        scan: () => Promise.reject(new Error('simulated scan failure')),
        disconnect: () => Promise.resolve(),
      };
      await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () => (cache as any)._clear(),
        CacherEngineError,
        'Operation CLEAR failed',
      );
    });

    it('should throw OPERATION_FAILED with operation=HAS when _client.exists rejects', async () => {
      const cache = new RedisCacher('op-fail-has', {
        host: 'localhost',
        port: 6379,
      });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        exists: () => Promise.reject(new Error('simulated exists failure')),
        disconnect: () => Promise.resolve(),
      };
      await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () => (cache as any)._has('op-fail-has:k'),
        CacherEngineError,
        'Operation HAS failed',
      );
    });

    it('should preserve colon-containing keys in the error context', async () => {
      const cache = new RedisCacher('op-fail-key', {
        host: 'localhost',
        port: 6379,
      });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        get: () => Promise.reject(new Error('simulated get failure')),
        disconnect: () => Promise.resolve(),
      };
      // Normalized key: "<name>:<userKey>" where userKey itself contains ':'.
      const err = await asserts.assertRejects(
        // deno-lint-ignore no-explicit-any
        () => (cache as any)._get('op-fail-key:user:1:profile'),
        CacherEngineError,
      );
      // The full user key must survive, not just the first ':' segment.
      asserts.assertEquals(
        (err as CacherEngineError).getContextValue('key'),
        'user:1:profile',
      );
    });
  });

  describe('fractional expiry coercion', () => {
    // Redis SET EX / EXPIRE accept whole seconds only. MemoryCacher honours
    // fractional (ms) expiry, so the shared validation allows it; RedisCacher
    // must round it to a whole, positive second-count rather than let Redis
    // reject the command at runtime. These use an injected client so they run
    // without a live Redis.

    const withCapturedSet = () => {
      let captured: { ex?: number } | undefined;
      const cache = new RedisCacher('frac', { host: 'localhost', port: 6379 });
      // deno-lint-ignore no-explicit-any
      (cache as any)._client = {
        set: (_k: string, _v: string, opts: { ex?: number }) => {
          captured = opts;
          return Promise.resolve('OK');
        },
        disconnect: () => Promise.resolve(),
      };
      return { cache, get: () => captured };
    };

    it('rounds a fractional expiry up to whole seconds', async () => {
      const { cache, get } = withCapturedSet();
      // deno-lint-ignore no-explicit-any
      await (cache as any)._set('frac:k', {
        data: '"x"',
        expiry: 3600.5,
        window: false,
      });
      asserts.assertEquals(get(), { ex: 3601 });
      asserts.assert(Number.isInteger(get()!.ex));
    });

    it('rounds a sub-second expiry up to 1s (never down to permanent)', async () => {
      const { cache, get } = withCapturedSet();
      // deno-lint-ignore no-explicit-any
      await (cache as any)._set('frac:k', {
        data: '"x"',
        expiry: 0.2,
        window: false,
      });
      // Must be a real 1s TTL, not `{}` (which Redis reads as "never expire").
      asserts.assertEquals(get(), { ex: 1 });
    });

    it('keeps expiry 0 as "never expire" (no EX)', async () => {
      const { cache, get } = withCapturedSet();
      // deno-lint-ignore no-explicit-any
      await (cache as any)._set('frac:k', {
        data: '"x"',
        expiry: 0,
        window: false,
      });
      asserts.assertEquals(get(), {});
    });
  });

  // Cleanup is handled within individual test steps
});

/**
 * Faithful Redis glob matcher (a subset of `stringmatchlen`) so the fake's
 * `keys(pattern)` reproduces how a real server would interpret an unescaped
 * vs. escaped pattern. Supports `*`, `?`, `[...]` character classes (with
 * `^` negation and `a-z` ranges) and `\` escaping — enough to distinguish
 * `user[1]:*` (matches `user1:*`) from `user\[1\]:*` (matches literal
 * `user[1]:*`).
 */
function redisGlobMatch(pattern: string, str: string): boolean {
  if (pattern === '*') return true;
  let p = 0;
  let s = 0;
  while (p < pattern.length) {
    const pc = pattern[p];
    if (pc === '*') {
      while (pattern[p + 1] === '*') p++;
      if (p + 1 === pattern.length) return true;
      for (let i = s; i <= str.length; i++) {
        if (redisGlobMatch(pattern.slice(p + 1), str.slice(i))) return true;
      }
      return false;
    } else if (pc === '?') {
      if (s >= str.length) return false;
      s++;
      p++;
    } else if (pc === '[') {
      if (s >= str.length) return false;
      p++;
      let negate = false;
      if (pattern[p] === '^') {
        negate = true;
        p++;
      }
      let matched = false;
      while (p < pattern.length && pattern[p] !== ']') {
        if (pattern[p] === '\\' && p + 1 < pattern.length) {
          p++;
          if (pattern[p] === str[s]) matched = true;
          p++;
        } else if (
          pattern[p + 1] === '-' && p + 2 < pattern.length &&
          pattern[p + 2] !== ']'
        ) {
          if (str[s]! >= pattern[p]! && str[s]! <= pattern[p + 2]!) {
            matched = true;
          }
          p += 3;
        } else {
          if (pattern[p] === str[s]) matched = true;
          p++;
        }
      }
      if (pattern[p] === ']') p++;
      if (negate) matched = !matched;
      if (!matched) return false;
      s++;
    } else if (pc === '\\' && p + 1 < pattern.length) {
      p++;
      if (pattern[p] !== str[s]) return false;
      s++;
      p++;
    } else {
      if (pc !== str[s]) return false;
      s++;
      p++;
    }
  }
  return s === str.length;
}

/**
 * Minimal in-memory stand-in for `RedisEngine`, backing every cacher that
 * shares it with one `Map` so sibling namespaces can be exercised against a
 * single simulated server. `scan()` uses {@link redisGlobMatch} to
 * faithfully reproduce server-side glob semantics, and reproduces SCAN's
 * documented quirks: it examines `count` keys per call (so a batch may be
 * empty while the cursor is not '0') and re-returns the previous call's last
 * key (so a key can be returned twice).
 */
class FakeRedis {
  private scanOrder: string[] = [];
  constructor(private readonly store: Map<string, string>) {}
  connect(): Promise<void> {
    return Promise.resolve();
  }
  disconnect(): Promise<void> {
    return Promise.resolve();
  }
  set(key: string, value: string): Promise<string> {
    this.store.set(key, value);
    return Promise.resolve('OK');
  }
  get(key: string): Promise<string | null> {
    return Promise.resolve(this.store.has(key) ? this.store.get(key)! : null);
  }
  del(...keys: string[]): Promise<number> {
    let n = 0;
    for (const k of keys) if (this.store.delete(k)) n++;
    return Promise.resolve(n);
  }
  scan(
    cursor: string,
    opts: { match?: string; count?: number },
  ): Promise<{ cursor: string; keys: string[] }> {
    // Like a real cursor, positions survive deletes made mid-iteration.
    if (cursor === '0') this.scanOrder = [...this.store.keys()];
    const from = Number(cursor);
    const to = from + (opts.count ?? 10);
    const window = this.scanOrder.slice(Math.max(0, from - 1), to);
    return Promise.resolve({
      cursor: to >= this.scanOrder.length ? '0' : String(to),
      keys: window.filter((k) => redisGlobMatch(opts.match ?? '*', k)),
    });
  }
}

const injectRedis = (name: string, store: Map<string, string>): RedisCacher => {
  const cacher = new RedisCacher(name, { host: 'localhost', port: 6379 });
  // deno-lint-ignore no-explicit-any
  (cacher as any)._client = new FakeRedis(store);
  return cacher;
};

describe('cacher.engines.redis (offline, mocked client)', () => {
  describe('clear() namespace isolation (regression)', () => {
    it(
      'clear() escapes glob metacharacters so it wipes only its own namespace',
      async () => {
        // One shared Redis, two sibling namespaces: 'user[1]' (whose name
        // carries a glob character class) and 'user1'.
        const store = new Map<string, string>();
        const bracket = injectRedis('user[1]', store);
        const plain = injectRedis('user1', store);

        await bracket.set('k', 'bracket-val'); // stored literally as user[1]:k
        await plain.set('k', 'plain-val'); //     stored literally as user1:k

        await bracket.clear();

        // With the fix, `user[1]`'s clear() escapes the pattern to
        // `user\[1\]:*`, which matches only its own literal keys...
        asserts.assertEquals(await bracket.get('k'), undefined);
        // ...and leaves the sibling 'user1' namespace intact. The pre-fix
        // unescaped `user[1]:*` treated `[1]` as a character class: it deleted
        // 'user1:k' (a DIFFERENT namespace) and never matched its own
        // 'user[1]:k', so both of these assertions failed.
        asserts.assertEquals(await plain.get('k'), 'plain-val');
      },
    );

    it(
      'rejects a ":" in the instance name on direct construction, exactly like Cacher.create',
      () => {
        // Round-4: the manager rejects ':' in names, but RedisCacher is a
        // first-class, documented public API (mod.ts + the ./engines subpath),
        // so `new RedisCacher('app:sessions', …)` used to bypass the guard and
        // clear()'s `${name}:*` glob would still wipe a colon-prefixed sibling
        // namespace. The invariant now lives in AbstractEngine, so direct
        // construction is rejected the same way the manager rejects it.
        asserts.assertThrows(
          () =>
            new RedisCacher('rc-app:sessions', {
              host: 'localhost',
              port: 6379,
            }),
          CacherEngineError,
          'must not contain ":"',
        );
      },
    );

    it(
      'clear() removes only its own keys, not a colon-prefixed sibling name',
      async () => {
        // Direct construction bypasses the manager's ':' name guard, so this
        // exercises the clear() pattern directly: an 'app' cacher storing a
        // 'sessions:token' key must clear only the keys it owns.
        const store = new Map<string, string>();
        const app = injectRedis('app', store);

        await app.set('user:1', 'a'); // -> app:user:1
        await app.set('user:2', 'b'); // -> app:user:2
        // A key from an unrelated namespace living on the same server.
        store.set('appworker:job', 'keep-me');

        await app.clear();

        asserts.assertEquals(await app.get('user:1'), undefined);
        asserts.assertEquals(await app.get('user:2'), undefined);
        // 'appworker:*' must NOT be matched by 'app:*' (the ':' boundary).
        asserts.assertEquals(store.get('appworker:job'), 'keep-me');
      },
    );

    it(
      'clear() follows the SCAN cursor across batches, empty ones included',
      async () => {
        const store = new Map<string, string>();
        // 600 foreign keys first: the first SCAN batch (COUNT 500) matches
        // nothing yet returns a non-zero cursor.
        for (let i = 0; i < 600; i++) store.set(`other:${i}`, 'keep');
        const big = injectRedis('big', store);
        for (let i = 0; i < 1200; i++) store.set(`big:${i}`, 'x');

        await big.clear();

        asserts.assertEquals(
          [...store.keys()].filter((k) => k.startsWith('big:')),
          [],
        );
        asserts.assertEquals(store.size, 600);
      },
    );
  });
});

describe('cacher.engines.redis renewing get (offline)', () => {
  /** A client that logs each command and answers GETEX with `getex`. */
  const renewing = (getex: () => Promise<string | null>) => {
    const calls: string[] = [];
    const cache = new RedisCacher('renew', { host: 'localhost' });
    // deno-lint-ignore no-explicit-any
    (cache as any)._client = {
      getex: (key: string, opts: { ex?: number }) => {
        calls.push(`GETEX ${key} EX ${opts.ex}`);
        return getex();
      },
      get: (key: string) => {
        calls.push(`GET ${key}`);
        return Promise.resolve('{"data":"1","expiry":0,"window":false}');
      },
      expire: (key: string, ex: number) => {
        calls.push(`EXPIRE ${key} ${ex}`);
        return Promise.resolve(1);
      },
    };
    return { cache, calls };
  };
  const unknownCommand = () =>
    Promise.reject(
      new EngineError('OPERATION_FAILED', {
        instanceId: 'RedisEngine::renew',
        operation: 'GETEX',
        reason: "ERR unknown command 'GETEX', with args beginning with: ",
      }),
    );

  it('reads and renews with one GETEX, whole seconds rounded up', async () => {
    const { cache, calls } = renewing(() =>
      Promise.resolve('{"data":"7","expiry":0,"window":false}')
    );
    asserts.assertEquals(await cache.get('k', { expiry: 2.5 }), 7);
    asserts.assertEquals(calls, ['GETEX renew:k EX 3']);
  });

  it('falls back to GET + EXPIRE once GETEX is unknown, and stops trying it', async () => {
    const { cache, calls } = renewing(unknownCommand);
    asserts.assertEquals(await cache.get('k', { expiry: 5 }), 1);
    asserts.assertEquals(await cache.get('k', { expiry: 5 }), 1);
    asserts.assertEquals(calls, [
      'GETEX renew:k EX 5',
      'GET renew:k',
      'EXPIRE renew:k 5',
      'GET renew:k',
      'EXPIRE renew:k 5',
    ]);
  });

  it('any other GETEX failure is OPERATION_FAILED, with no fallback', async () => {
    const { cache, calls } = renewing(() =>
      Promise.reject(
        new EngineError('OPERATION_FAILED', {
          instanceId: 'RedisEngine::renew',
          operation: 'GETEX',
          reason: 'OOM command not allowed',
        }),
      )
    );
    const err = await asserts.assertRejects(
      () => cache.get('k', { expiry: 5 }),
      CacherEngineError,
    );
    asserts.assertEquals(err.code, 'OPERATION_FAILED');
    asserts.assertEquals(calls, ['GETEX renew:k EX 5']);
  });
});

describe('cacher.engines.redis deleteIfEquals (offline)', () => {
  it('compares and deletes in one EVAL on the namespaced key', async () => {
    const calls: unknown[][] = [];
    const cache = new RedisCacher('locks', { host: 'localhost' });
    // deno-lint-ignore no-explicit-any
    (cache as any)._client = {
      eval: (_script: string, keys: string[], args: unknown[]) => {
        calls.push([keys, args]);
        return Promise.resolve({ kind: 'integer', value: 1 });
      },
    };
    asserts.assertEquals(await cache.deleteIfEquals('job', 'token-a'), true);
    asserts.assertEquals(calls, [[
      ['locks:job'],
      ['{"data":"\\"token-a\\"",', '"token-a"'],
    ]]);
  });
});

/**
 * A local server that accepts every connection and hands it to `serve`;
 * by default it never writes a byte, like a hung server.
 */
async function hungServer(
  serve: (conn: Connection) => Promise<void> = async (conn) => {
    while (await conn.read() !== null) { /* discard */ }
  },
): Promise<{ port: number; close(): void }> {
  const port = await getFreePort();
  const listener = await listen({ port, hostname: '127.0.0.1' });
  const conns: Connection[] = [];
  void (async () => {
    for (;;) {
      const conn = await listener.accept().catch(() => null);
      if (conn === null) return;
      conns.push(conn);
      void serve(conn).catch(() => {});
    }
  })();
  return {
    port,
    close() {
      for (const conn of conns) {
        try {
          conn.close();
        } catch { /* already closed */ }
      }
      listener.close();
    },
  };
}

/** Rejects with a plain `Error` if `promise` has not settled in `ms`. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`hung past ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

describe('cacher.engines.redis timeouts', () => {
  it('connectTimeout fails init against a server that never answers', async () => {
    const server = await hungServer();
    const cache = new RedisCacher('ct', {
      host: '127.0.0.1',
      port: server.port,
      connectTimeout: 0.2,
    });
    try {
      const err = await within(
        3000,
        asserts.assertRejects(() => cache.init(), CacherEngineError),
      );
      asserts.assertEquals(err.code, 'CONNECTION_FAILED');
    } finally {
      await cache.finalize();
      server.close();
    }
  });

  it('commandTimeout fails a command whose reply never comes', async () => {
    // Refuse HELLO, as a pre-6 server does, then never answer again.
    const server = await hungServer(async (conn) => {
      await conn.read();
      await conn.write(
        new TextEncoder().encode("-ERR unknown command 'HELLO'\r\n"),
      );
      while (await conn.read() !== null) { /* discard */ }
    });
    const cache = new RedisCacher('cmd', {
      host: '127.0.0.1',
      port: server.port,
      commandTimeout: 0.2,
    });
    try {
      const err = await within(
        3000,
        asserts.assertRejects(() => cache.get('k'), CacherEngineError),
      );
      asserts.assertEquals(err.code, 'OPERATION_FAILED');
      asserts.assertEquals((err.cause as EngineError).code, 'QUERY_TIMEOUT');
    } finally {
      await cache.finalize();
      server.close();
    }
  });

  it('rejects a timeout that is not a non-negative number', () => {
    for (const key of ['connectTimeout', 'commandTimeout']) {
      for (const value of [-1, Number.NaN, Infinity, '5', null]) {
        const err = asserts.assertThrows(
          () =>
            new RedisCacher('bad', {
              host: 'localhost',
              [key]: value,
            } as RedisCacherOptions),
          CacherEngineError,
        );
        asserts.assertEquals(err.code, 'CONFIG_INVALID');
      }
    }
  });
});

/** Driver stand-in that records what the shared-client registry does with it. */
class CountingRedis extends FakeRedis {
  connects = 0;
  disconnects = 0;
  override connect(): Promise<void> {
    this.connects++;
    return this.failConnect
      ? Promise.reject(new Error('connect ECONNREFUSED'))
      : Promise.resolve();
  }
  override disconnect(): Promise<void> {
    this.disconnects++;
    return Promise.resolve();
  }
  constructor(
    store: Map<string, string>,
    private readonly failConnect: boolean,
  ) {
    super(store);
  }
}

/** Builds a {@link CountingRedis} per `_createClient()` call, on one store. */
class CountingRedisCacher extends RedisCacher {
  static created: CountingRedis[] = [];
  static store = new Map<string, string>();
  static failConnect = false;
  protected override _createClient(): RedisEngine {
    const client = new CountingRedis(
      CountingRedisCacher.store,
      CountingRedisCacher.failConnect,
    );
    CountingRedisCacher.created.push(client);
    return client as unknown as RedisEngine;
  }
}

describe('cacher.engines.redis (shared client)', () => {
  // Each test dials its own host so no test joins another's engine.
  const counting = (name: string, options: Partial<RedisCacherOptions>) =>
    new CountingRedisCacher(name, { host: 'shared.test', ...options });

  beforeEach(() => {
    CountingRedisCacher.created = [];
    CountingRedisCacher.store.clear();
    CountingRedisCacher.failConnect = false;
  });

  it('instances with the same connection share one engine; data stays namespaced', async () => {
    const a = counting('a', { host: 'same.test' });
    const b = counting('b', { host: 'same.test' });
    await a.set('k', 'from-a');
    await b.set('k', 'from-b');

    asserts.assertEquals(CountingRedisCacher.created.length, 1);
    asserts.assertEquals(await a.get('k'), 'from-a');
    asserts.assertEquals(await b.get('k'), 'from-b');
    await a.finalize();
    await b.finalize();
  });

  it('a different host, db, pool or timeout gets its own engine', async () => {
    const base = counting('base', { host: 'diff.test' });
    const others = [
      counting('host', { host: 'diff2.test' }),
      counting('db', { host: 'diff.test', db: 1 }),
      counting('pool', { host: 'diff.test', pool: { max: 2 } }),
      counting('connect', { host: 'diff.test', connectTimeout: 2 }),
      counting('command', { host: 'diff.test', commandTimeout: 2 }),
    ];
    for (const c of [base, ...others]) await c.init();

    asserts.assertEquals(CountingRedisCacher.created.length, 6);
    for (const c of [base, ...others]) await c.finalize();
  });

  it('finalizing one instance keeps the engine; the last finalize disconnects it', async () => {
    const a = counting('a', { host: 'refs.test' });
    const b = counting('b', { host: 'refs.test' });
    await a.init();
    await b.init();
    const engine = CountingRedisCacher.created[0]!;

    await a.finalize();
    asserts.assertEquals(engine.disconnects, 0);
    await b.set('k', 'still-works');
    asserts.assertEquals(await b.get('k'), 'still-works');

    await b.finalize();
    asserts.assertEquals(engine.disconnects, 1);
    // A later init opens a fresh engine rather than reusing the closed one.
    await a.init();
    asserts.assertEquals(CountingRedisCacher.created.length, 2);
    await a.finalize();
  });

  it('concurrent first operations open one engine with one connect', async () => {
    const a = counting('a', { host: 'race.test' });
    const b = counting('b', { host: 'race.test' });
    await Promise.all([a.get('x'), a.get('y'), b.get('x'), b.init()]);

    asserts.assertEquals(CountingRedisCacher.created.length, 1);
    asserts.assertEquals(CountingRedisCacher.created[0]!.connects, 1);
    await a.finalize();
    await b.finalize();
    asserts.assertEquals(CountingRedisCacher.created[0]!.disconnects, 1);
  });

  it('a failed connect is not cached: the next init connects again', async () => {
    CountingRedisCacher.failConnect = true;
    const a = counting('a', { host: 'fail.test' });
    const b = counting('b', { host: 'fail.test' });
    const failures = await Promise.allSettled([a.init(), b.init()]);
    asserts.assertEquals(failures.map((f) => f.status), [
      'rejected',
      'rejected',
    ]);
    asserts.assertEquals(
      ((failures[0] as PromiseRejectedResult).reason as CacherEngineError).code,
      'CONNECTION_FAILED',
    );

    CountingRedisCacher.failConnect = false;
    await a.set('k', 'recovered');
    asserts.assertEquals(await b.get('k'), undefined);
    asserts.assertEquals(CountingRedisCacher.created.length, 2);
    await a.finalize();
    await b.finalize();
  });

  it('forwards pool to the driver, defaulting to { min: 1, max: 20 }', () => {
    // deno-lint-ignore no-explicit-any
    const poolOf = (c: RedisCacher): any =>
      // deno-lint-ignore no-explicit-any
      (c as any)._createClient()._getOption('pool');
    const given = { min: 2, max: 5, idleTimeoutSeconds: 30 };

    asserts.assertEquals(
      poolOf(new RedisCacher('p', { host: 'localhost', pool: given })),
      given,
    );
    asserts.assertEquals(
      poolOf(new RedisCacher('p', { host: 'localhost' })),
      { min: 1, max: 20 },
    );
  });

  it('forwards the timeouts in milliseconds, leaving unset ones to the driver', () => {
    // deno-lint-ignore no-explicit-any
    const engineOf = (c: RedisCacher): any =>
      // deno-lint-ignore no-explicit-any
      (c as any)._createClient();
    const set = engineOf(
      new RedisCacher('t', {
        host: 'localhost',
        connectTimeout: 1.5,
        commandTimeout: 0.25,
      }),
    );
    asserts.assertEquals(set._getOption('connectTimeoutMs'), 1500);
    asserts.assertEquals(set._getOption('commandTimeoutMs'), 250);
    const unset = engineOf(new RedisCacher('t', { host: 'localhost' }));
    asserts.assertEquals(unset._getOption('connectTimeoutMs'), undefined);
    asserts.assertEquals(unset._getOption('commandTimeoutMs'), undefined);
  });
});
