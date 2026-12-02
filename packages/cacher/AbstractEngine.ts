import { Options } from '@tundralibs/utils';
import type {
  CacherOptions,
  CacheValue,
  CacheValueOptions,
} from './types/mod.ts';

import { CacherEngineError } from './errors/mod.ts';

/**
 * Hard upper bound on `expiry` (seconds). Memcached treats any expiry greater
 * than 30 days as an *absolute* Unix timestamp, which silently stores the
 * value already-expired — so we reject anything above this across every engine
 * rather than let large values become a silent cache miss / data loss.
 */
const MAX_EXPIRY_SECONDS = 2592000; // 30 days

/**
 * Base class for all cacher engine implementations.
 *
 * This class provides the foundation for different caching engines by implementing
 * common functionality and defining the interface that all cachers must implement.
 *
 * @template O - The options type for the specific cacher implementation, extending {@link CacherOptions}
 * @see {@link CacherOptions} for common options available to all cachers
 * @example
 * ```ts ignore
 * // Custom implementation example
 * class MyCacher extends AbstractCacher<MyOptions> {
 *   // Implementation details
 * }
 * ```
 */
export abstract class AbstractEngine<
  O extends CacherOptions = CacherOptions,
> extends Options<O> {
  /**
   * Uppercase engine discriminator (`'MEMORY'`, `'REDIS'`, `'MEMCACHED'`),
   * used in error context and matching the key the engine registers under
   * with {@link Cacher}.
   */
  public abstract readonly Engine: string;

  /**
   * Namespace for this instance. Every key is stored as `${name}:${key}`, so
   * two engines with different names never see each other's entries. Trimmed
   * on construction and may not contain `':'`.
   */
  public readonly name: string;

  /**
   * Creates an engine bound to the `name` namespace.
   *
   * `defaults` lets a subclass supply its own option defaults; `defaultExpiry`
   * falls back to 300 seconds when neither the caller nor the subclass sets it.
   *
   * @param name - Namespace prefix for every key. Trimmed; must not contain `':'`.
   * @param options - Engine options, validated through `_processOption`.
   * @param defaults - Subclass-supplied defaults, merged under `options`.
   *
   * @throws {@link CacherEngineError} `CONFIG_INVALID` if `name` contains `':'`,
   *   or if an option fails the subclass's validation.
   */
  constructor(name: string, options: O, defaults?: Partial<O>) {
    super();
    this.name = name.trim();
    // The ':' is the reserved namespace separator: every engine stores keys as
    // `${name}:${key}` (see {@link _normalizeKey}). Allowing ':' inside an
    // instance name lets one namespace become a colon-prefix of another (e.g.
    // 'app' and 'app:sessions'), which makes RedisCacher.clear()'s `${name}:*`
    // glob delete the sibling namespace's keys — silent cross-namespace data
    // loss. Enforce the invariant here, in the base class every engine inherits,
    // so it can't be bypassed by constructing an engine directly (e.g.
    // `new RedisCacher('app:sessions', …)`), not only via the Cacher manager.
    if (this.name.includes(':')) {
      throw new CacherEngineError('CONFIG_INVALID', {
        name: this.name,
        // `this.Engine` is abstract and not yet initialised during super()
        // construction (subclass field initialisers run after this), so it reads
        // as undefined here; the structural cast just satisfies the compiler
        // (TS forbids abstract-member access in a constructor). The error's
        // message template does not interpolate `engine`, so this is cosmetic.
        engine: (this as { Engine: string }).Engine,
        configKey: 'name',
        reason: 'must not contain ":" (reserved namespace separator)',
      });
    }
    // Set the options using the protected method
    super._setOptions(options, {
      defaultExpiry: 300,
      ...defaults,
    } as Partial<O>);
  }

  //#region Public methods
  /**
   * Initializes the cacher.
   * Should be called before any cache operations.
   *
   * Subclasses should override this method to perform engine-specific initialization.
   *
   * @returns A promise that resolves when initialization is complete, or void
   */
  public init(): void | Promise<void> {
    // No-op
  }

  /**
   * Finalizes the cacher, releasing any resources.
   * Should be called when the cacher is no longer needed.
   *
   * Subclasses should override this method to perform engine-specific cleanup.
   *
   * @returns A promise that resolves when finalization is complete, or void
   */
  public finalize(): void | Promise<void> {
    // No-op
  }

  /**
   * Sets a value in the cache.
   *
   * @template T - The type of the value being cached
   * @param key - The key under which to store the value
   * @param value - The value to store
   * @param opt - Optional configuration for this specific cache entry
   * @param [opt.expiry] - Custom expiry time in seconds (defaults to the cacher's defaultExpiry)
   * @param [opt.window] - Whether to use window mode, which extends expiry on each access
   * @returns A promise that resolves when the value has been cached
   * @throws {@link CacherEngineError} if the expiry value is invalid
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cacher = new MemoryCacher('demo', {});
   * const user = { name: 'Alice' };
   * const session = { userId: 42 };
   * const activity = { lastSeen: Date.now() };
   *
   * // Set a value with default options
   * await cacher.set('user:1', user);
   *
   * // Set a value with custom expiry (5 minutes)
   * await cacher.set('session:123', session, { expiry: 300 });
   *
   * // Set a value with window mode (extends expiry on each access)
   * await cacher.set('user:activity:1', activity, { window: true });
   * ```
   */
  public async set<T>(
    key: string,
    value: T,
    opt: CacheValueOptions = {},
  ): Promise<void> {
    await this.init();
    await this._set(
      this._normalizeKey(key),
      this.__entry('SET', key, value, opt.expiry, opt.window ?? false),
    );
  }

  /**
   * Stores `value` only if `key` is absent (or expired), atomically: of any
   * number of concurrent `add`s on one key, exactly one sets it. The
   * building block for single-use tokens, nonces and locks. Read it back
   * with {@link get}.
   *
   * @param key - The key to claim
   * @param value - The value to store (JSON-serialisable, as for `set`)
   * @param opt - `expiry` in seconds (defaults to the cacher's `defaultExpiry`)
   * @returns `true` when this call stored the value, `false` when the key
   *   was already there
   * @throws {@link CacherEngineError} `OPERATION_INVALID_PARAMS` for a bad
   *   expiry or value; `OPERATION_NOT_SUPPORTED` on an engine that cannot
   *   do it atomically (Workers KV); `OPERATION_FAILED` if the engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const nonces = new MemoryCacher('nonces', {});
   * const fresh = await nonces.add('k1:n-42', true, { expiry: 600 });
   * if (!fresh) throw new Error('nonce already used');
   * ```
   */
  public async add<T>(
    key: string,
    value: T,
    opt: { expiry?: number } = {},
  ): Promise<boolean> {
    await this.init();
    return await this._add(
      this._normalizeKey(key),
      this.__entry('ADD', key, value, opt.expiry, false),
    );
  }

  /**
   * Adds `by` to the integer at `key`, atomically, creating it at `by`
   * (with `expiry`) when absent or expired. Concurrent increments never
   * lose an update. {@link get} reads the counter back as a number.
   *
   * @param key - The counter's key
   * @param by - A positive integer (default 1)
   * @param opt - `expiry` in seconds, applied when the counter is created
   *   (defaults to the cacher's `defaultExpiry`; `0` = never expires)
   * @returns The counter's value after this increment
   * @throws {@link CacherEngineError} `OPERATION_INVALID_PARAMS` for a bad
   *   `by` or expiry; `OPERATION_NOT_SUPPORTED` on an engine that cannot do
   *   it atomically (Workers KV); `OPERATION_FAILED` if the engine fails,
   *   including when `key` holds a non-integer value
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const hits = new MemoryCacher('rate', {});
   * const n = await hits.increment('ip:203.0.113.7', 1, { expiry: 60 });
   * if (n > 100) throw new Error('rate limited');
   * ```
   */
  public async increment(
    key: string,
    by = 1,
    opt: { expiry?: number } = {},
  ): Promise<number> {
    await this.init();
    if (!Number.isSafeInteger(by) || by < 1) {
      throw new CacherEngineError('OPERATION_INVALID_PARAMS', {
        name: this.name,
        engine: this.Engine,
        operation: 'INCREMENT',
        key: key,
        reason: 'by must be a positive integer',
      });
    }
    const expiry = this.__expiry('INCREMENT', key, opt.expiry);
    return await this._increment(this._normalizeKey(key), by, expiry);
  }

  /**
   * Deletes `key` only if its value equals `expected`, atomically: the
   * compare and the delete cannot be split by another writer. Use it to
   * release a lock taken with {@link add} without removing a lock that has
   * since expired and been taken by someone else.
   *
   * Equal means the same serialized form: the stored value's
   * `JSON.stringify` encoding, as {@link set} wrote it, is identical to
   * that of `expected`. So `{ a: 1, b: 2 }` does not equal `{ b: 2, a: 1 }`,
   * and a counter left by {@link increment} equals its number.
   *
   * @param key - The key to delete
   * @param expected - The value it must hold (JSON-serialisable, as for `set`)
   * @returns `true` when this call deleted the key; `false` when it was
   *   absent, expired or held another value
   * @throws {@link CacherEngineError} `OPERATION_INVALID_PARAMS` if
   *   `expected` is not JSON-serialisable; `OPERATION_NOT_SUPPORTED` on an
   *   engine that cannot do it atomically (Workers KV); `OPERATION_FAILED`
   *   if the engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const locks = new MemoryCacher('locks', {});
   * const token = crypto.randomUUID();
   * if (await locks.add('job:7', token, { expiry: 30 })) {
   *   try {
   *     // ... the work the lock guards
   *   } finally {
   *     await locks.deleteIfEquals('job:7', token);
   *   }
   * }
   * ```
   */
  public async deleteIfEquals<T>(key: string, expected: T): Promise<boolean> {
    await this.init();
    return await this._deleteIfEquals(
      this._normalizeKey(key),
      this.__serialize('DELETE_IF_EQUALS', key, expected),
    );
  }

  /**
   * Retrieves many values in one call — one round trip on engines with a
   * native bulk read (Redis `MGET`, Workers KV over `http`), parallel
   * single reads elsewhere.
   *
   * @template T - The expected type of the cached values
   * @param keys - The keys to read (duplicates are read once)
   * @returns A `Map` of each key found to its value; missing and expired
   *   keys are absent from it
   * @throws {@link CacherEngineError} `OPERATION_FAILED` if the engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cache = new MemoryCacher('demo', {});
   * const found = await cache.getMany<{ name: string }>(['user:1', 'user:2']);
   * found.get('user:1'); // the value, or undefined when not cached
   * ```
   */
  public async getMany<T>(keys: readonly string[]): Promise<Map<string, T>> {
    await this.init();
    const unique = [...new Set(keys)];
    const out = new Map<string, T>();
    if (unique.length === 0) return out;
    const values = await this._getMany(
      unique.map((k) => this._normalizeKey(k)),
    );
    unique.forEach((k, i) => {
      const v = values[i];
      if (v !== undefined) out.set(k, JSON.parse(v.data) as T);
    });
    return out;
  }

  /**
   * Stores many values with the same options in one call — one round trip
   * on engines with a native bulk write. Not atomic: a failure can leave
   * some entries written. Every entry is validated before any is written.
   *
   * @template T - The type of the values being cached
   * @param entries - `{ key: value }`, or `[key, value]` pairs
   * @param opt - `expiry` / `window` for every entry, as for {@link set}
   * @throws {@link CacherEngineError} `OPERATION_INVALID_PARAMS` for a bad
   *   expiry or value (nothing is written); `OPERATION_FAILED` if the
   *   engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cache = new MemoryCacher('demo', {});
   * await cache.setMany({ 'user:1': { name: 'A' }, 'user:2': { name: 'B' } }, {
   *   expiry: 600,
   * });
   * ```
   */
  public async setMany<T>(
    entries: Readonly<Record<string, T>> | ReadonlyArray<readonly [string, T]>,
    opt: CacheValueOptions = {},
  ): Promise<void> {
    await this.init();
    const pairs: ReadonlyArray<readonly [string, T]> = Array.isArray(entries)
      ? entries
      : Object.entries(entries as Record<string, T>);
    const prepared = pairs.map(([key, value]): [string, CacheValue] => [
      this._normalizeKey(key),
      this.__entry('SET', key, value, opt.expiry, opt.window ?? false),
    ]);
    if (prepared.length > 0) await this._setMany(prepared);
  }

  /**
   * Deletes many keys in one call — one round trip on engines with a
   * native bulk delete. Missing keys are ignored.
   *
   * @param keys - The keys to delete
   * @throws {@link CacherEngineError} `OPERATION_FAILED` if the engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cache = new MemoryCacher('demo', {});
   * await cache.deleteMany(['user:1', 'user:2']);
   * ```
   */
  public async deleteMany(keys: readonly string[]): Promise<void> {
    await this.init();
    const unique = [...new Set(keys)];
    if (unique.length > 0) {
      await this._deleteMany(unique.map((k) => this._normalizeKey(k)));
    }
  }

  /** `expiry` (or the default), validated for `operation`. */
  private __expiry(
    operation: string,
    key: string,
    expiry: number | undefined,
  ): number {
    const value = expiry ?? this._getOption('defaultExpiry')!;
    if (this._validateExpiry(value) === false) {
      throw new CacherEngineError('OPERATION_INVALID_PARAMS', {
        name: this.name,
        engine: this.Engine,
        operation,
        key: key,
        reason: 'expiry must be a number between 0 and 2592000 (30 days)',
      });
    }
    return value;
  }

  /** The stored entry for `value`, validated for `operation`. */
  private __entry<T>(
    operation: string,
    key: string,
    value: T,
    expiryOpt: number | undefined,
    window: boolean,
  ): CacheValue {
    const expiry = this.__expiry(operation, key, expiryOpt);
    return { data: this.__serialize(operation, key, value), expiry, window };
  }

  /** The stored `data` for `value`, validated for `operation`. */
  private __serialize<T>(operation: string, key: string, value: T): string {
    // `JSON.stringify` returns the value `undefined` (not a string) for values
    // that have no JSON representation — top-level `undefined`, a function, or a
    // symbol. Storing that would set `CacheValue.data` (typed `string`) to
    // `undefined`, producing a poisoned entry: `has()` reports it present while
    // every `get()` runs `JSON.parse(undefined)` and throws a raw
    // `SyntaxError`. Reject it up front with the engine's own error contract so
    // the failure surfaces at the offending `set()` call and no entry is
    // written.
    const data = JSON.stringify(value);
    if (data === undefined) {
      throw new CacherEngineError('OPERATION_INVALID_PARAMS', {
        name: this.name,
        engine: this.Engine,
        operation,
        key: key,
        reason:
          'value must be JSON-serialisable (received undefined, a function, or a symbol)',
      });
    }
    return data;
  }

  /**
   * Retrieves a value from the cache.
   *
   * With `opt.expiry`, the read also sets the key's remaining lifetime to
   * that many seconds, in the same round trip where the engine can (Redis
   * `GETEX`, Memcached `gat`). This replaces the entry's own `window`
   * renewal, which costs a second round trip on Redis and Memcached.
   *
   * @template T - The expected type of the cached value
   * @param key - The key of the value to retrieve
   * @param opt - `expiry`: seconds to renew a found key for, above 0 and at
   *   most 2592000 (30 days)
   * @returns A promise that resolves to the cached value, or undefined if not found or expired
   * @throws {@link CacherEngineError} `OPERATION_INVALID_PARAMS` for a bad
   *   `expiry`; `OPERATION_NOT_SUPPORTED` for `expiry` on an engine that
   *   cannot renew a TTL (Workers KV); `OPERATION_FAILED` if the engine fails
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * type User = { name: string };
   *
   * const cacher = new MemoryCacher('demo', {});
   *
   * // Get a string value
   * const username = await cacher.get<string>('user:1:username');
   *
   * // Get a complex object
   * const user = await cacher.get<User>('user:1');
   * if (user) {
   *   // Use the user object
   * }
   *
   * // Read and keep the key for another 10 minutes
   * const session = await cacher.get<User>('session:1', { expiry: 600 });
   * ```
   */
  public async get<T>(
    key: string,
    opt: { expiry?: number } = {},
  ): Promise<T | undefined> {
    await this.init();
    let res: CacheValue | undefined;
    if (opt.expiry === undefined) {
      res = await this._get(this._normalizeKey(key));
    } else {
      if (opt.expiry === 0 || !this._validateExpiry(opt.expiry)) {
        throw new CacherEngineError('OPERATION_INVALID_PARAMS', {
          name: this.name,
          engine: this.Engine,
          operation: 'GET',
          key: key,
          reason:
            'expiry must be a number above 0 and at most 2592000 (30 days)',
        });
      }
      res = await this._getAndTouch(this._normalizeKey(key), opt.expiry);
    }
    if (res === undefined) {
      return undefined;
    } else {
      return JSON.parse(res.data) as T;
    }
  }

  /**
   * Checks if a key exists in the cache.
   *
   * @param key - The key to check
   * @returns A promise that resolves to true if the key exists, false otherwise
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cacher = new MemoryCacher('demo', {});
   *
   * if (await cacher.has('user:1')) {
   *   // Key exists in cache
   * }
   * ```
   */
  public async has(key: string): Promise<boolean> {
    await this.init();
    return this._has(this._normalizeKey(key));
  }

  /**
   * Deletes a value from the cache.
   *
   * @param key - The key to delete
   * @returns A promise that resolves when the key has been deleted
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const cacher = new MemoryCacher('demo', {});
   *
   * // Remove user from cache
   * await cacher.delete('user:1');
   * ```
   */
  public async delete(key: string): Promise<void> {
    await this.init();
    return this._delete(this._normalizeKey(key));
  }

  /**
   * Clears all values from this cacher's namespace.
   *
   * @returns A promise that resolves when the cache has been cleared
   * @example
   * ```ts
   * import { MemoryCacher } from '@tundralibs/cacher/engines';
   *
   * const userCacher = new MemoryCacher('users', {});
   *
   * // Clear all cache entries for this cacher
   * await userCacher.clear();
   * ```
   */
  public async clear(): Promise<void> {
    await this.init();
    return this._clear();
  }
  //#endregion Public methods

  //#region Protected methods
  /**
   * Normalizes a key by adding the cacher's namespace prefix.
   *
   * Keys are case-sensitive: only surrounding whitespace is trimmed. Lowercasing
   * is intentionally avoided so that distinct keys such as `User:1` and `user:1`
   * do not silently collide on the same cache entry.
   *
   * @param key - The key to normalize
   * @returns The normalized key
   * @protected
   */
  protected _normalizeKey(key: string): string {
    return `${this.name}:${key.trim()}`;
  }

  /**
   * Processes and validates options before they are set.
   *
   * @param key - The option key
   * @param value - The option value
   * @returns The processed option value
   * @throws {@link CacherEngineError} if the option value is invalid
   * @protected
   * @override
   */
  protected override _processOption<K extends keyof CacherOptions>(
    key: K,
    value: O[K],
  ): O[K] {
    if (key === 'defaultExpiry') {
      value ??= 300 as O[K];
      if (this._validateExpiry(value) === false) {
        throw new CacherEngineError('CONFIG_INVALID', {
          name: this.name,
          engine: this.Engine,
          configKey: 'defaultExpiry',
          reason: 'must be a number between 0 and 2592000 (30 days)',
        });
      }
    }
    return super._processOption(key, value) as O[K];
  }

  /**
   * Narrows `expiry` to a usable TTL in seconds.
   *
   * Accepts `0` (no expiry) through 2592000 (30 days). The upper bound exists
   * because Memcached reinterprets anything above 30 days as an absolute Unix
   * timestamp, silently storing the entry already-expired; the limit is applied
   * across every engine so the behaviour stays uniform.
   *
   * @param expiry - Candidate value, typically straight from caller options.
   * @returns `true` if `expiry` is a number within the accepted range.
   * @protected
   */
  protected _validateExpiry(expiry: unknown): expiry is number {
    if (
      typeof expiry !== 'number' || Number.isNaN(expiry) || expiry < 0 ||
      expiry > MAX_EXPIRY_SECONDS
    ) {
      return false;
    }
    return true;
  }
  //#endregion Protected methods

  //#region Abstract methods
  /**
   * Implementation-specific method to store a value in the cache.
   * Must be implemented by subclasses.
   *
   * @param key - The normalized key
   * @param value - The value to store
   * @returns A promise that resolves when the operation is complete, or void
   * @protected
   */
  protected abstract _set(
    key: string,
    value: CacheValue,
  ): void | Promise<void>;

  /**
   * Implementation-specific method to retrieve a value from the cache.
   * Must be implemented by subclasses.
   *
   * @param key - The normalized key
   * @returns The cached value, or undefined if not found
   * @protected
   */
  protected abstract _get(
    key: string,
  ): Promise<CacheValue | undefined> | (CacheValue | undefined);

  /**
   * Implementation-specific method to check if a key exists in the cache.
   * Must be implemented by subclasses.
   *
   * @param key - The normalized key
   * @returns True if the key exists, false otherwise
   * @protected
   */
  protected abstract _has(key: string): boolean | Promise<boolean>;

  /**
   * Implementation-specific method to delete a value from the cache.
   * Must be implemented by subclasses.
   *
   * @param key - The normalized key
   * @returns A promise that resolves when the operation is complete, or void
   * @protected
   */
  protected abstract _delete(key: string): void | Promise<void>;

  /**
   * Implementation-specific method to clear all values from this cacher's namespace.
   * Must be implemented by subclasses.
   *
   * @returns A promise that resolves when the operation is complete, or void
   * @protected
   */
  protected abstract _clear(): void | Promise<void>;
  //#endregion Abstract methods

  //#region Optional engine methods
  /**
   * Store `value` under `key` only if it is absent, atomically. Engines
   * that cannot do this atomically keep this default, which throws — it
   * must never be emulated with a read then a write.
   *
   * @param key - The normalized key
   * @param _value - The entry to store
   * @returns `true` if stored, `false` if the key was already present
   * @throws {@link CacherEngineError} `OPERATION_NOT_SUPPORTED`
   * @protected
   */
  protected _add(
    key: string,
    _value: CacheValue,
  ): boolean | Promise<boolean> {
    throw this._unsupported('ADD', key);
  }

  /**
   * Add `by` to the integer at `key` atomically, creating it at `by` with
   * `expiry` when absent. Engines that cannot do this atomically keep this
   * default, which throws.
   *
   * @param key - The normalized key
   * @param _by - A positive integer
   * @param _expiry - Seconds, applied on creation (`0` = never)
   * @returns The new value
   * @throws {@link CacherEngineError} `OPERATION_NOT_SUPPORTED`
   * @protected
   */
  protected _increment(
    key: string,
    _by: number,
    _expiry: number,
  ): number | Promise<number> {
    throw this._unsupported('INCREMENT', key);
  }

  /**
   * Read the entry at `key` and set its remaining lifetime to `expiry`
   * seconds, in place of its own `window` renewal. Engines that cannot set
   * a TTL without rewriting the value keep this default, which throws.
   *
   * @param key - The normalized key
   * @param _expiry - Seconds, above 0
   * @returns The entry, or `undefined` if not found
   * @throws {@link CacherEngineError} `OPERATION_NOT_SUPPORTED`
   * @protected
   */
  protected _getAndTouch(
    key: string,
    _expiry: number,
  ): Promise<CacheValue | undefined> | (CacheValue | undefined) {
    throw this._unsupported('GET', key);
  }

  /**
   * Delete `key` only if its entry's `data` equals `data`, atomically.
   * Engines that cannot do this atomically keep this default, which throws
   * — it must never be emulated with a read then a delete.
   *
   * @param key - The normalized key
   * @param _data - The serialized value the entry must hold
   * @returns `true` if deleted, `false` if absent or holding another value
   * @throws {@link CacherEngineError} `OPERATION_NOT_SUPPORTED`
   * @protected
   */
  protected _deleteIfEquals(
    key: string,
    _data: string,
  ): boolean | Promise<boolean> {
    throw this._unsupported('DELETE_IF_EQUALS', key);
  }

  /**
   * Read many entries. Defaults to parallel {@link _get}s; engines with a
   * native bulk read override it.
   *
   * @param keys - Normalized keys, without duplicates
   * @returns One entry (or `undefined`) per key, in order
   * @protected
   */
  protected _getMany(
    keys: string[],
  ): Promise<(CacheValue | undefined)[]> {
    return Promise.all(keys.map((k) => this._get(k)));
  }

  /**
   * Write many entries. Defaults to parallel {@link _set}s; engines with a
   * native bulk write override it.
   *
   * @param entries - `[normalizedKey, entry]` pairs
   * @protected
   */
  protected async _setMany(entries: [string, CacheValue][]): Promise<void> {
    await Promise.all(entries.map(([k, v]) => this._set(k, v)));
  }

  /**
   * Delete many keys. Defaults to parallel {@link _delete}s; engines with a
   * native bulk delete override it.
   *
   * @param keys - Normalized keys, without duplicates
   * @protected
   */
  protected async _deleteMany(keys: string[]): Promise<void> {
    await Promise.all(keys.map((k) => this._delete(k)));
  }

  /**
   * The `OPERATION_NOT_SUPPORTED` error for `operation` on this engine.
   *
   * @param operation - The operation name
   * @param key - The normalized key
   * @returns The error to throw
   * @protected
   */
  protected _unsupported(operation: string, key: string): CacherEngineError {
    return new CacherEngineError('OPERATION_NOT_SUPPORTED', {
      name: this.name,
      engine: this.Engine,
      operation,
      key: key.slice(this.name.length + 1),
    });
  }

  /**
   * Read a stored entry that may be a bare integer — the form `increment`
   * leaves on engines with a native counter — as a {@link CacheValue}.
   *
   * @param raw - The stored string
   * @returns The entry, its `data` the JSON of the stored value
   * @protected
   */
  protected _parseStored(raw: string): CacheValue {
    const parsed = JSON.parse(raw) as CacheValue | number;
    return typeof parsed === 'number'
      ? { data: String(parsed), expiry: 0, window: false }
      : parsed;
  }
  //#endregion Optional engine methods
}
