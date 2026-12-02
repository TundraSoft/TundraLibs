import {
  RedisEngine,
  type RedisEngineOptions,
} from '@tundralibs/drivers/redis';
import { EngineError } from '@tundralibs/drivers/errors';
import { AbstractEngine } from '../../AbstractEngine.ts';
import type { CacheValue } from '../../types/mod.ts';
import { CacherEngineError } from '../../errors/mod.ts';
import type { RedisCacherOptions } from './types/mod.ts';
import {
  acquireSharedClient,
  DEFAULT_SHARED_POOL,
  releaseSharedClient,
  SHARE_CLIENTS,
} from '../sharedClient.ts';

/** `SCAN` COUNT hint per `clear()` batch: keys examined (and deleted) per round trip. */
const CLEAR_SCAN_COUNT = 500;

/** Clients whose server rejected `GETEX` (older than Redis 6.2). */
const CLIENTS_WITHOUT_GETEX = new WeakSet<RedisEngine>();

/** Whether `e` is the server rejecting a command it does not know. */
function isUnknownCommand(e: unknown): boolean {
  return e instanceof EngineError &&
    /unknown command/i.test(String(e.context.reason));
}

/**
 * Compare-and-delete in one `EVAL`. ARGV[1] is how an entry holding the
 * expected value starts, as `_set` writes it: `{"data":<json string>,`.
 * The JSON string literal ends at its closing quote, so a prefix match is
 * an exact match on `data`. ARGV[2] is the expected value's JSON, matched
 * whole against a bare integer that `increment` left.
 */
const DELETE_IF_EQUALS_SCRIPT = `
local v = redis.call('GET', KEYS[1])
if v and (string.sub(v, 1, #ARGV[1]) == ARGV[1]
  or (v == ARGV[2] and string.match(v, '^%-?%d+$'))) then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

/**
 * Redis-based cacher implementation, backed by `RedisEngine` from
 * `@tundralibs/drivers`.
 *
 * @extends AbstractEngine<RedisCacherOptions>
 * @see {@link AbstractEngine} for details on the base implementation
 * @see {@link RedisCacherOptions} for configuration options
 *
 * @example
 * ```ts
 * const cache = new RedisCacher('user-cache', {
 *   host: 'localhost',
 *   port: 6379,
 *   username: 'default',
 *   password: 'secret',
 *   db: 0,
 * });
 *
 * await cache.init();
 * await cache.set('user:1', { name: 'John' }, { expiry: 300 });
 * const user = await cache.get('user:1');
 * ```
 */
export class RedisCacher extends AbstractEngine<RedisCacherOptions> {
  /**
   * The engine identifier for Redis cacher.
   */
  public override readonly Engine = 'REDIS';

  /**
   * Underlying Redis driver engine.
   * @protected
   */
  protected _client: RedisEngine | undefined = undefined;

  /** Registry key of the shared `_client`; `undefined` when it is not shared. */
  private __clientKey: string | undefined;

  /** The in-flight `init()`, so concurrent first operations open once. */
  private __opening: Promise<void> | undefined;

  /**
   * Creates a new Redis cacher instance.
   *
   * @param name - A unique name for this cacher instance
   * @param options - Configuration options for this cacher
   * @throws {@link CacherEngineError} if required options are missing or invalid
   */
  constructor(name: string, options: RedisCacherOptions) {
    super(name, options, {
      port: 6379,
    });
    if (this._hasOption('host') === false) {
      throw new CacherEngineError('CONFIG_MISSING', {
        name: this.name,
        engine: this.Engine,
        configKey: 'host',
      });
    }
    // Username + password must come together (either both or neither).
    const hasUser = this._hasOption('username');
    const hasPass = this._hasOption('password');
    if (hasUser !== hasPass) {
      throw new CacherEngineError('CONFIG_MISSING', {
        name: this.name,
        engine: this.Engine,
        configKey: hasUser ? 'password' : 'username',
      });
    }
  }

  /**
   * Initializes the underlying `RedisEngine` connection. Instances with
   * identical connection options share one engine (except on Cloudflare
   * Workers); it disconnects when the last of them is finalized.
   *
   * @throws {@link CacherEngineError} `CONNECTION_FAILED` on failure.
   * @override
   */
  public override async init(): Promise<void> {
    if (this._client !== undefined) return;
    this.__opening ??= this.__open().finally(() => {
      this.__opening = undefined;
    });
    await this.__opening;
  }

  /**
   * Finalizes the connection: releases this instance's share of the engine,
   * disconnecting it if no other instance uses it.
   *
   * @returns A promise that resolves when the connection has been released.
   * @override
   */
  public override async finalize(): Promise<void> {
    // Let an in-flight init() land first, or its reference would leak.
    await this.__opening?.catch(() => {});
    const client = this._client;
    const key = this.__clientKey;
    this._client = undefined;
    this.__clientKey = undefined;
    if (client === undefined) return;
    if (key === undefined) await client.disconnect();
    else await releaseSharedClient(this.constructor, key);
  }

  //#region Abstract method implementations

  /**
   * Retrieves a value from Redis.
   * Refreshes the TTL when window-mode is enabled.
   */
  protected async _get(key: string): Promise<CacheValue | undefined> {
    try {
      const res = await this._client!.get(key);
      if (res === null) return undefined;
      // A counter written by `increment` is a bare integer, not an entry.
      const data = this._parseStored(res);
      if (data.window && data.expiry > 0) {
        // Redis EXPIRE takes whole seconds; round a fractional TTL up so
        // it stays a positive lifetime (see _set for the rationale).
        await this._client!.expire(key, Math.ceil(data.expiry));
      }
      return data;
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'GET',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Reads a value and sets its TTL in one `GETEX` (Redis 6.2+ / Valkey).
   * A server that does not know `GETEX` is remembered per client and
   * served with `GET` then `EXPIRE` from then on.
   * @protected
   * @override
   */
  protected override async _getAndTouch(
    key: string,
    expiry: number,
  ): Promise<CacheValue | undefined> {
    const client = this._client!;
    // Whole seconds, rounded up as in _set.
    const ex = Math.ceil(expiry);
    try {
      let res: string | null | undefined;
      if (!CLIENTS_WITHOUT_GETEX.has(client)) {
        try {
          res = await client.getex(key, { ex });
        } catch (e) {
          if (!isUnknownCommand(e)) throw e;
          CLIENTS_WITHOUT_GETEX.add(client);
        }
      }
      if (res === undefined) {
        res = await client.get(key);
        if (res !== null) await client.expire(key, ex);
      }
      return res === null ? undefined : this._parseStored(res);
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'GET',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Stores a value in Redis. Uses `SET ... EX <ttl>` so the TTL is applied
   * atomically with the value (one round trip instead of two).
   */
  protected async _set(key: string, value: CacheValue): Promise<void> {
    try {
      // Redis SET EX only accepts whole seconds; a fractional expiry
      // (which MemoryCacher honours at millisecond precision) would make
      // Redis reject the command at runtime. Round up so a sub-second TTL
      // still maps to a real, positive lifetime rather than 0 (which Redis
      // reads as "no expiry"). expiry 0 keeps its "never expire" meaning.
      const ex = Math.ceil(value.expiry);
      await this._client!.set(
        key,
        JSON.stringify(value),
        ex > 0 ? { ex } : {},
      );
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'SET',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Atomic set-if-absent: `SET key value NX [EX ttl]`.
   * @protected
   * @override
   */
  protected override async _add(
    key: string,
    value: CacheValue,
  ): Promise<boolean> {
    try {
      const ex = Math.ceil(value.expiry);
      const reply = await this._client!.set(key, JSON.stringify(value), {
        nx: true,
        ...(ex > 0 ? { ex } : {}),
      });
      return reply !== null;
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'ADD',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Atomic increment: `INCRBY` and, when `expiry` is set, `EXPIRE ... NX`
   * (a TTL only on a counter that has none — i.e. the one just created) in
   * one MULTI/EXEC. `EXPIRE NX` needs Redis 7+ / Valkey.
   * @protected
   * @override
   */
  protected override async _increment(
    key: string,
    by: number,
    expiry: number,
  ): Promise<number> {
    try {
      const ex = Math.ceil(expiry);
      const replies = await this._client!.multi([
        ['INCRBY', key, by],
        ...(ex > 0 ? [['EXPIRE', key, ex, 'NX']] : []),
      ]);
      // EXEC answers each command in place; a command error (INCRBY on a
      // non-integer, EXPIRE NX before Redis 7) is an element, not a throw.
      for (const reply of replies) {
        if (reply.kind === 'error') throw new Error(reply.value.message);
      }
      const counter = replies[0];
      if (counter?.kind !== 'integer') {
        throw new Error(`INCRBY replied ${counter?.kind ?? 'nothing'}`);
      }
      return Number(counter.value);
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'INCREMENT',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Atomic compare-and-delete: one `EVAL` of a script that reads the key,
   * compares its `data` and `DEL`s it on a match.
   * @protected
   * @override
   */
  protected override async _deleteIfEquals(
    key: string,
    data: string,
  ): Promise<boolean> {
    try {
      const reply = await this._client!.eval(
        DELETE_IF_EQUALS_SCRIPT,
        [key],
        [JSON.stringify({ data }).slice(0, -1) + ',', data],
      );
      return reply.kind === 'integer' && Number(reply.value) === 1;
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'DELETE_IF_EQUALS',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Bulk read: one `MGET`, then one `MULTI` of `EXPIRE`s for any
   * window-mode entries found.
   * @protected
   * @override
   */
  protected override async _getMany(
    keys: string[],
  ): Promise<(CacheValue | undefined)[]> {
    try {
      const raw = await this._client!.mget(...keys);
      const values = raw.map((r) =>
        r === null ? undefined : this._parseStored(r)
      );
      const refresh = values.flatMap((v, i) =>
        v?.window && v.expiry > 0
          ? [['EXPIRE', keys[i]!, Math.ceil(v.expiry)]]
          : []
      );
      if (refresh.length > 0) await this._client!.multi(refresh);
      return values;
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'GET_MANY',
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Bulk write: one `MULTI` of `SET ... [EX ttl]` (plain `MSET` cannot set
   * a TTL).
   * @protected
   * @override
   */
  protected override async _setMany(
    entries: [string, CacheValue][],
  ): Promise<void> {
    try {
      const replies = await this._client!.multi(
        entries.map(([key, value]) => {
          const ex = Math.ceil(value.expiry);
          return ex > 0
            ? ['SET', key, JSON.stringify(value), 'EX', ex]
            : ['SET', key, JSON.stringify(value)];
        }),
      );
      const failed = replies.find((r) => r.kind === 'error');
      if (failed?.kind === 'error') throw new Error(failed.value.message);
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'SET_MANY',
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Bulk delete: one multi-key `DEL`.
   * @protected
   * @override
   */
  protected override async _deleteMany(keys: string[]): Promise<void> {
    try {
      await this._client!.del(...keys);
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'DELETE_MANY',
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Deletes a key from Redis.
   */
  protected async _delete(key: string): Promise<void> {
    try {
      await this._client!.del(key);
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'DELETE',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Clears all keys belonging to this cacher's namespace.
   *
   * Walks the namespace with `SCAN ... MATCH {name}:* COUNT 500` and `DEL`s
   * each batch as it arrives, so Redis is never blocked by a whole-keyspace
   * `KEYS`. A key written during the walk may survive it; SCAN only promises
   * keys present for the whole iteration.
   */
  protected async _clear(): Promise<void> {
    try {
      // Escape Redis glob metacharacters in the namespace before building the
      // MATCH pattern. Without this, a name containing `*?[]\` is interpreted
      // as a glob: e.g. a cacher named `user[1]` would match `user[1]:*`, whose
      // `[1]` is a character class — it matches a *different* namespace's
      // `user1:*` keys (deleting them) and never its own literal `user[1]:*`
      // keys (leaving them behind). Escaping makes the prefix match literally.
      const pattern = `${this.name.replace(/[\\*?[\]^]/g, '\\$&')}:*`;
      // SCAN may return a key twice (DEL of a gone key is a no-op) or an
      // empty batch with a non-zero cursor; only cursor '0' ends the walk.
      let cursor = '0';
      do {
        const page = await this._client!.scan(cursor, {
          match: pattern,
          count: CLEAR_SCAN_COUNT,
        });
        cursor = page.cursor;
        if (page.keys.length > 0) await this._client!.del(...page.keys);
      } while (cursor !== '0');
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'CLEAR',
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  /**
   * Checks whether a key exists in Redis.
   */
  protected async _has(key: string): Promise<boolean> {
    try {
      return (await this._client!.exists(key)) === 1;
    } catch (e) {
      throw new CacherEngineError('OPERATION_FAILED', {
        name: this.name,
        engine: this.Engine,
        operation: 'HAS',
        key: key.slice(this.name.length + 1),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  //#endregion Abstract method implementations

  //#region Protected methods

  /**
   * Constructs the underlying driver engine. Extracted so tests can replace
   * it without opening a socket.
   *
   * @returns An unconnected {@link RedisEngine}.
   * @protected
   */
  protected _createClient(): RedisEngine {
    return new RedisEngine(this.name, this.__engineOptions());
  }

  /**
   * Validates and normalises Redis-specific options.
   *
   * Defaults `port` to 6379, trims `username`/`password` (an all-whitespace
   * value becomes `undefined`), and requires `host`. Unhandled keys fall
   * through to {@link AbstractEngine._processOption}.
   *
   * @param key - The option key
   * @param value - The option value
   * @returns The processed option value
   *
   * @throws {@link CacherEngineError} `CONFIG_MISSING` if `host` is absent,
   *   `CONFIG_INVALID` if `port` is outside 1-65535, `db` is not a
   *   non-negative integer, a credential is not a string, or a timeout is
   *   not a non-negative number.
   * @protected
   * @override
   */
  protected override _processOption<K extends keyof RedisCacherOptions>( //NOSONAR
    key: K,
    value: RedisCacherOptions[K],
  ): RedisCacherOptions[K] {
    switch (key) {
      case 'host':
        if (value === undefined || value === null) {
          throw new CacherEngineError('CONFIG_MISSING', {
            name: this.name,
            engine: this.Engine,
            configKey: key,
            reason: 'Host is required',
          });
        }
        break;
      case 'port':
        value ??= 6379 as RedisCacherOptions[K];
        if (typeof value !== 'number' || value <= 0 || value > 65535) {
          throw new CacherEngineError('CONFIG_INVALID', {
            name: this.name,
            engine: this.Engine,
            configKey: key,
            reason: 'must be a positive number between 0 and 65535',
          });
        }
        break;
      case 'db':
        if (value !== undefined && value !== null) {
          if (
            typeof value !== 'number' ||
            !Number.isInteger(value) ||
            value < 0
          ) {
            throw new CacherEngineError('CONFIG_INVALID', {
              name: this.name,
              engine: this.Engine,
              configKey: key,
              reason: 'must be a non-negative integer',
            });
          }
        }
        break;
      case 'connectTimeout':
      case 'commandTimeout':
        if (
          value !== undefined &&
          (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
        ) {
          throw new CacherEngineError('CONFIG_INVALID', {
            name: this.name,
            engine: this.Engine,
            configKey: key,
            reason: 'must be a non-negative number of seconds (0 disables)',
          });
        }
        break;
      case 'username':
      case 'password':
        if (value !== undefined && value !== null) {
          if (typeof value !== 'string') {
            throw new CacherEngineError('CONFIG_INVALID', {
              name: this.name,
              engine: this.Engine,
              configKey: key,
              reason: 'must be a string',
            });
          }
          if (value.trim().length > 0) {
            value = value.trim() as RedisCacherOptions[K];
          } else {
            value = undefined as RedisCacherOptions[K];
          }
        }
        break;
    }
    // deno-lint-ignore no-explicit-any
    return super._processOption(key as any, value);
  }

  //#endregion Protected methods

  //#region Private methods

  /** Options forwarded to the driver engine; also the sharing identity. */
  private __engineOptions(): RedisEngineOptions {
    const ssl = this._getOption('ssl');
    const db = this._getOption('db');
    const pool = this._getOption('pool') ??
      (SHARE_CLIENTS ? DEFAULT_SHARED_POOL : undefined);
    const connectTimeout = this._getOption('connectTimeout');
    const commandTimeout = this._getOption('commandTimeout');
    return {
      host: this._getOption('host'),
      port: this._getOption('port'),
      username: this._getOption('username'),
      password: this._getOption('password'),
      // Omitted when unset: the driver defaults to database 0 but
      // rejects an explicit `undefined`.
      ...(db === undefined ? {} : { database: db }),
      ...(ssl === undefined ? {} : { ssl }),
      ...(pool === undefined ? {} : { pool }),
      ...(connectTimeout === undefined
        ? {}
        : { connectTimeoutMs: connectTimeout * 1000 }),
      ...(commandTimeout === undefined
        ? {}
        : { commandTimeoutMs: commandTimeout * 1000 }),
    };
  }

  /** Connects (or joins the shared engine), mapping failure to `CONNECTION_FAILED`. */
  private async __open(): Promise<void> {
    const connect = async () => {
      const client = this._createClient();
      await client.connect();
      return client;
    };
    try {
      if (SHARE_CLIENTS) {
        const key = JSON.stringify(this.__engineOptions());
        this._client = await acquireSharedClient(
          this.constructor,
          key,
          connect,
        );
        this.__clientKey = key;
      } else {
        this._client = await connect();
      }
    } catch (e) {
      throw new CacherEngineError('CONNECTION_FAILED', {
        name: this.name,
        engine: this.Engine,
        host: this._getOption('host'),
        port: this._getOption('port'),
        username: this._getOption('username'),
        db: this._getOption('db'),
        reason: (e as Error).message,
      }, e as Error);
    }
  }

  //#endregion Private methods
}
